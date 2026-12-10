import type { Mock, MockInstance } from "vitest";
import { Test, TestingModule } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { mockClient } from "aws-sdk-client-mock";
import {
  S3Client,
  GetObjectCommand,
  DeleteObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  PutObjectTaggingCommand,
} from "@aws-sdk/client-s3";
import {
  BadRequestException,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import type { ServiceContract, v2 } from "@govtech-bb/form-types";
import { createHash } from "node:crypto";
import { CONFIRM_TOKEN_META, FilesService } from "./files.service";
import {
  buildSubmissionKey,
  questionKeyPrefix,
  SUBMISSION_KEY_PATTERN,
} from "./submission-key";
import {
  INFECTED_FILE_MESSAGE,
  UNSCANNABLE_FILE_MESSAGE,
} from "./malware-scan-status";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";

const s3Mock = mockClient(S3Client);

/** The tag GuardDuty writes on a scanned object. */
const scanTag = (value: string) => ({
  TagSet: [{ Key: "GuardDutyMalwareScanStatus", Value: value }],
});

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");
/** The token a test confirms with, and the metadata its object carries (#194). */
const CONFIRM_TOKEN = "test-confirm-token";
const TOKEN_META = { [CONFIRM_TOKEN_META]: sha256(CONFIRM_TOKEN) };

function makeContract(): ServiceContract {
  return {
    formId: "passport-renewal",
    title: "Passport Renewal",
    version: "1.0.0",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    steps: [
      {
        stepId: "documents",
        title: "Documents",
        elements: [
          {
            fieldId: "policeCertificate",
            label: "Police Certificate",
            htmlType: "file",
            multiple: false,
            validations: {
              fileTypes: { value: [".pdf", "application/pdf"] },
              itemMaxSize: { value: 2 * 1024 * 1024 },
            },
          },
          {
            fieldId: "fullName",
            label: "Full Name",
            htmlType: "text",
          },
        ],
      },
    ],
  } as unknown as ServiceContract;
}

describe("FilesService", () => {
  let service: FilesService;
  let formDefs: { findByFormId: Mock; findV2ByFormId: Mock };
  // Per-test overrides go here before the module compiles (beforeEach).
  let cfg: Record<string, unknown>;

  beforeAll(() => {
    process.env.AWS_ACCESS_KEY_ID = "test-access-key";
    process.env.AWS_SECRET_ACCESS_KEY = "test-secret-key";
  });

  beforeEach(async () => {
    s3Mock.reset();
    formDefs = {
      findByFormId: vi.fn().mockResolvedValue(makeContract()),
      findV2ByFormId: vi.fn().mockResolvedValue(null),
    };

    cfg = {
      "upload.bucket": "test-bucket",
      "upload.region": "us-east-1",
      "upload.endpoint": "http://localhost:4566",
      "upload.forcePathStyle": true,
      "upload.maxSizeBytes": 10 * 1024 * 1024,
      "upload.presignTtlSeconds": 900,
      "upload.readUrlTtlSeconds": 604800,
      RECIPE_PREVIEW_TOKEN: "secret-preview-token",
    };

    service = await makeService();
  });

  // FilesService reads config in its constructor, so a test that changes
  // `cfg` rebuilds the service with this.
  async function makeService(): Promise<FilesService> {
    const mod: TestingModule = await Test.createTestingModule({
      providers: [
        FilesService,
        {
          provide: ConfigService,
          useValue: { get: (k: string) => cfg[k] },
        },
        { provide: FormDefinitionsService, useValue: formDefs },
      ],
    }).compile();
    return mod.get(FilesService);
  }

  describe("presignUpload", () => {
    const dto = {
      formId: "passport-renewal",
      formVersion: "1.0.0",
      stepId: "documents",
      fieldId: "policeCertificate",
      fileName: "My Cert.pdf",
      contentType: "application/pdf",
      size: 1024,
    };

    it("returns a presigned URL + scoped key", async () => {
      const r = await service.presignUpload(dto);
      expect(r.uploadUrl).toMatch(/^https?:\/\//);
      // Key embeds the (formId/stepId/fieldId) tuple so confirm can bind to it (#284).
      expect(r.key).toMatch(
        /^uploads\/passport-renewal\/documents\/policeCertificate\/\d{4}\/\d{2}\/[0-9a-f-]+-my_cert\.pdf$/,
      );
      expect(r.expiresIn).toBe(900);
      expect(r.maxSize).toBe(2 * 1024 * 1024);
    });

    it("signs If-None-Match so a second PUT to the key is refused (#3332)", async () => {
      const r = await service.presignUpload(dto);
      const signed = new URL(r.uploadUrl).searchParams.get(
        "X-Amz-SignedHeaders",
      );
      expect(signed?.split(";")).toContain("if-none-match");
    });

    it("rejects unknown form", async () => {
      formDefs.findByFormId.mockRejectedValue(new Error("nope"));
      await expect(service.presignUpload(dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("signs the hash of a fresh confirm token into the URL, never the token (#194)", async () => {
      const a = await service.presignUpload(dto);
      const b = await service.presignUpload(dto);
      expect(a.confirmToken).not.toBe(b.confirmToken);
      const url = new URL(a.uploadUrl);
      const param = `x-amz-meta-${CONFIRM_TOKEN_META}`;
      expect(url.searchParams.get(param)).toBe(sha256(a.confirmToken));
      expect(url.searchParams.get("X-Amz-SignedHeaders")).not.toContain(param);
      expect(a.uploadUrl).not.toContain(a.confirmToken);
    });

    it("rejects unknown step", async () => {
      await expect(
        service.presignUpload({ ...dto, stepId: "nope" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects non-file field", async () => {
      await expect(
        service.presignUpload({ ...dto, fieldId: "fullName" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("rejects disallowed content type", async () => {
      await expect(
        service.presignUpload({
          ...dto,
          contentType: "image/png",
          fileName: "x.png",
        }),
      ).rejects.toThrow(BadRequestException);
    });

    // `application/octet-stream` is what the client sends when the browser
    // could not type the file at all. It is never evidence that a file is
    // allowed, so it has to earn acceptance on its extension instead.
    it("accepts an unverifiable type whose extension is allowlisted", async () => {
      const r = await service.presignUpload({
        ...dto,
        contentType: "application/octet-stream",
        fileName: "certificate.pdf",
      });
      expect(r.uploadUrl).toBeTruthy();
    });

    it("rejects an unverifiable type whose extension is not allowlisted", async () => {
      await expect(
        service.presignUpload({
          ...dto,
          contentType: "application/octet-stream",
          fileName: "certificate-scan",
        }),
      ).rejects.toThrow(BadRequestException);
    });

    // Fail closed: with no allowlist there is nothing to check an unverifiable
    // file against, so it is refused rather than stored unidentified. A typed
    // file against the same field still goes through.
    it("rejects an unverifiable type when the field declares no fileTypes", async () => {
      const contract = makeContract();
      const field = (
        contract.steps[0] as unknown as {
          elements: Array<{ validations?: unknown }>;
        }
      ).elements[0]!;
      delete field.validations;
      formDefs.findByFormId.mockResolvedValue(contract);

      await expect(
        service.presignUpload({
          ...dto,
          contentType: "application/octet-stream",
          fileName: "certificate-scan",
        }),
      ).rejects.toThrow(BadRequestException);

      const r = await service.presignUpload({
        ...dto,
        contentType: "application/pdf",
        fileName: "certificate.pdf",
      });
      expect(r.uploadUrl).toBeTruthy();
    });

    it("rejects oversize", async () => {
      await expect(
        service.presignUpload({ ...dto, size: 5 * 1024 * 1024 }),
      ).rejects.toThrow(BadRequestException);
    });

    describe("recipe tokens", () => {
      it("resolves with bypassVisibility:true when the preview token is valid", async () => {
        await service.presignUpload(dto, "secret-preview-token");
        expect(formDefs.findByFormId).toHaveBeenCalledWith(
          expect.objectContaining({ bypassVisibility: true }),
        );
      });

      it("resolves with no bypass when no token is supplied", async () => {
        await service.presignUpload(dto);
        expect(formDefs.findByFormId).toHaveBeenCalledWith(
          expect.objectContaining({ bypassVisibility: false }),
        );
      });

      it("resolves with no bypass when the token is invalid", async () => {
        await service.presignUpload(dto, "wrong-token");
        expect(formDefs.findByFormId).toHaveBeenCalledWith(
          expect.objectContaining({ bypassVisibility: false }),
        );
      });

      it("resolves with bypassVisibility:true from the preview-cookie grant alone (#2116)", async () => {
        // No header token — the cookie bypass carries the grant.
        await service.presignUpload(dto, undefined, true);
        expect(formDefs.findByFormId).toHaveBeenCalledWith(
          expect.objectContaining({ bypassVisibility: true }),
        );
      });
    });
  });

  describe("confirmUpload", () => {
    const confirmDto = {
      key: "uploads/passport-renewal/2026/05/abcdef01-2345-6789-abcd-ef0123456789-x.pdf",
      formId: "passport-renewal",
      formVersion: "1.0.0",
      stepId: "documents",
      fieldId: "policeCertificate",
      confirmToken: CONFIRM_TOKEN,
    };

    describe("a key this caller did not presign (#194)", () => {
      const presignDto = {
        formId: "passport-renewal",
        stepId: "documents",
        fieldId: "policeCertificate",
        fileName: "cert.pdf",
        contentType: "application/pdf",
        size: 1024,
      };
      // What S3 stores from the presigned PUT: the metadata in its query.
      const storedHead = (uploadUrl: string) => ({
        Metadata: {
          [CONFIRM_TOKEN_META]: new URL(uploadUrl).searchParams.get(
            `x-amz-meta-${CONFIRM_TOKEN_META}`,
          )!,
        },
        ContentLength: 1024,
        ContentType: "application/pdf",
      });

      it("gives the presigning caller a read URL", async () => {
        const { key, uploadUrl, confirmToken } =
          await service.presignUpload(presignDto);
        s3Mock.on(HeadObjectCommand).resolves(storedHead(uploadUrl));

        const r = await service.confirmUpload({
          ...confirmDto,
          key,
          confirmToken,
        });
        expect(r.url).toMatch(/^https?:\/\//);
      });

      it("refuses another caller who knows only the key, as a miss, before any scan", async () => {
        const { key, uploadUrl } = await service.presignUpload(presignDto);
        s3Mock.on(HeadObjectCommand).resolves(storedHead(uploadUrl));
        // The other caller's own presign gives it a token, but for its key.
        const { confirmToken: theirs } =
          await service.presignUpload(presignDto);

        await expect(
          service.confirmUpload({ ...confirmDto, key, confirmToken: theirs }),
        ).rejects.toThrow(new NotFoundException("Upload not found"));
        expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
        expect(s3Mock.commandCalls(PutObjectTaggingCommand)).toHaveLength(0);
      });

      it("refuses an object stored without a token hash (presigned before #194)", async () => {
        s3Mock.on(HeadObjectCommand).resolves({
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
        await expect(service.confirmUpload(confirmDto)).rejects.toThrow(
          new NotFoundException("Upload not found"),
        );
      });
    });

    it("returns FileAttachmentDto on hit", async () => {
      s3Mock.on(HeadObjectCommand).resolves({
        Metadata: TOKEN_META,
        ContentLength: 1234,
        ContentType: "application/pdf",
      });
      const r = await service.confirmUpload(confirmDto);
      expect(r.size).toBe(1234);
      expect(r.type).toBe("application/pdf");
      expect(r.name).toBe("x.pdf");
      expect(r.url).toMatch(/^https?:\/\//);
    });

    it("404s on miss", async () => {
      s3Mock.on(HeadObjectCommand).rejects({ name: "NotFound" });
      await expect(service.confirmUpload(confirmDto)).rejects.toThrow(
        NotFoundException,
      );
    });

    describe("scan verdict (#2938)", () => {
      const keyFor = (fileName: string) =>
        `uploads/passport-renewal/documents/policeCertificate/2026/10/abcdef01-2345-6789-abcd-ef0123456789-${fileName}`;
      const dtoFor = (fileName: string) => ({
        ...confirmDto,
        key: keyFor(fileName),
      });
      const writtenTag = () =>
        s3Mock.commandCalls(PutObjectTaggingCommand)[0]?.args[0].input.Tagging
          ?.TagSet;
      let stdout: MockInstance<typeof process.stdout.write>;
      const logLines = () =>
        stdout.mock.calls.map((c) => JSON.parse(String(c[0])));

      beforeEach(() => {
        stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        s3Mock.on(HeadObjectCommand).resolves({
          Metadata: TOKEN_META,
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
      });
      afterEach(() => {
        stdout.mockRestore();
        vi.useRealTimers();
      });

      it("switch off, deployed: returns clean with a url and never touches tags", async () => {
        cfg["upload.endpoint"] = undefined;
        service = await makeService();
        const r = await service.confirmUpload(dtoFor("x.pdf"));
        expect(r.scanStatus).toBe("clean");
        expect(r.url).toMatch(/^https?:\/\//);
        expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
        expect(s3Mock.commandCalls(PutObjectTaggingCommand)).toHaveLength(0);
      });

      it("switch off, local: still writes the stand-in tag so the submit check can pass", async () => {
        const r = await service.confirmUpload(dtoFor("x.pdf"));
        expect(r.scanStatus).toBe("clean");
        expect(writtenTag()).toEqual([
          { Key: "GuardDutyMalwareScanStatus", Value: "NO_THREATS_FOUND" },
        ]);
        expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
      });

      it("never writes the stand-in tag in production, even with S3_ENDPOINT set", async () => {
        cfg.NODE_ENV = "production";
        service = await makeService();
        await service.confirmUpload(dtoFor("x.pdf"));
        expect(s3Mock.commandCalls(PutObjectTaggingCommand)).toHaveLength(0);
      });

      describe("switch on", () => {
        beforeEach(async () => {
          cfg["upload.malwareScanEnabled"] = true;
          service = await makeService();
        });

        it("deployed: reads GuardDuty's tag, writes none, and returns clean with a url", async () => {
          cfg["upload.endpoint"] = undefined;
          service = await makeService();
          s3Mock
            .on(GetObjectTaggingCommand)
            .resolves(scanTag("NO_THREATS_FOUND"));
          const r = await service.confirmUpload(dtoFor("x.pdf"));
          expect(r.scanStatus).toBe("clean");
          expect(r.url).toMatch(/^https?:\/\//);
          expect(s3Mock.commandCalls(PutObjectTaggingCommand)).toHaveLength(0);
        });

        it("infected: no url, no delete, and logs the verdict without the key", async () => {
          s3Mock.on(GetObjectTaggingCommand).resolves(scanTag("THREATS_FOUND"));
          const r = await service.confirmUpload(dtoFor("eicar-test.pdf"));
          expect(writtenTag()).toEqual([
            { Key: "GuardDutyMalwareScanStatus", Value: "THREATS_FOUND" },
          ]);
          expect(r.scanStatus).toBe("infected");
          expect(r.url).toBeUndefined();
          expect(s3Mock.commandCalls(DeleteObjectCommand)).toHaveLength(0);
          // The exact shape infra's metric filter matches (alpha-infra#698).
          expect(logLines()).toEqual([
            expect.objectContaining({
              level: "info",
              event: "upload.scan_verdict",
              verdict: "infected",
              scan_tag: "THREATS_FOUND",
            }),
          ]);
          expect(stdout.mock.calls.join("")).not.toContain("eicar-test");
        });

        it("unsupported: unscannable, no url, no delete", async () => {
          s3Mock.on(GetObjectTaggingCommand).resolves(scanTag("UNSUPPORTED"));
          const r = await service.confirmUpload(
            dtoFor("unsupported-sample.pdf"),
          );
          expect(writtenTag()).toEqual([
            { Key: "GuardDutyMalwareScanStatus", Value: "UNSUPPORTED" },
          ]);
          expect(r.scanStatus).toBe("unscannable");
          expect(r.url).toBeUndefined();
          expect(s3Mock.commandCalls(DeleteObjectCommand)).toHaveLength(0);
        });

        it("pending after ~4s: no url, logged with scan_tag ABSENT", async () => {
          vi.useFakeTimers();
          cfg["upload.endpoint"] = undefined;
          service = await makeService();
          s3Mock.on(GetObjectTaggingCommand).resolves({ TagSet: [] });
          const result = service.confirmUpload(dtoFor("x.pdf"));
          await vi.advanceTimersByTimeAsync(5000);
          const r = await result;
          expect(r.scanStatus).toBe("pending");
          expect(r.url).toBeUndefined();
          expect(logLines()).toEqual([
            expect.objectContaining({
              event: "upload.scan_verdict",
              verdict: "pending",
              scan_tag: "ABSENT",
            }),
          ]);
        });
      });
    });

    it("rejects when uploaded blob exceeds field maxSize", async () => {
      s3Mock.on(HeadObjectCommand).resolves({
        Metadata: TOKEN_META,
        ContentLength: 5 * 1024 * 1024,
        ContentType: "application/pdf",
      });
      await expect(service.confirmUpload(confirmDto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it("rejects when neither extension nor MIME matches the allowlist", async () => {
      s3Mock.on(HeadObjectCommand).resolves({
        Metadata: TOKEN_META,
        ContentLength: 100,
        ContentType: "image/png",
      });
      await expect(
        service.confirmUpload({
          ...confirmDto,
          key: "uploads/passport-renewal/2026/05/abcdef01-2345-6789-abcd-ef0123456789-evil.exe",
        }),
      ).rejects.toThrow(BadRequestException);
    });

    describe("presign↔confirm binding (#284)", () => {
      const boundKey =
        "uploads/passport-renewal/documents/policeCertificate/2026/05/abcdef01-2345-6789-abcd-ef0123456789-x.pdf";

      it("confirms a new-format key whose embedded tuple matches the field", async () => {
        s3Mock.on(HeadObjectCommand).resolves({
          Metadata: TOKEN_META,
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
        const r = await service.confirmUpload({ ...confirmDto, key: boundKey });
        expect(r.size).toBe(1234);
        expect(r.name).toBe("x.pdf");
      });

      it("rejects when the confirmed field differs from the key's embedded tuple", async () => {
        s3Mock.on(HeadObjectCommand).resolves({
          Metadata: TOKEN_META,
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
        // Key was presigned under documents/policeCertificate; confirming under
        // a different step must be rejected before any policy check — this is
        // the escape the binding closes.
        await expect(
          service.confirmUpload({
            ...confirmDto,
            key: boundKey,
            stepId: "other-step",
          }),
        ).rejects.toThrow("Upload key does not match the confirmed field");
      });

      it("falls back to the client tuple for a legacy (tuple-less) key", async () => {
        s3Mock.on(HeadObjectCommand).resolves({
          Metadata: TOKEN_META,
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
        // The default confirmDto.key is the old format — still accepted during
        // rollout, no binding check.
        const r = await service.confirmUpload(confirmDto);
        expect(r.size).toBe(1234);
      });
    });

    describe("recipe tokens", () => {
      beforeEach(() => {
        s3Mock.on(HeadObjectCommand).resolves({
          Metadata: TOKEN_META,
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
      });

      it("resolves with bypassVisibility:true when the preview token is valid", async () => {
        await service.confirmUpload(confirmDto, "secret-preview-token");
        expect(formDefs.findByFormId).toHaveBeenCalledWith(
          expect.objectContaining({ bypassVisibility: true }),
        );
      });

      it("resolves with no bypass when no token is supplied", async () => {
        await service.confirmUpload(confirmDto);
        expect(formDefs.findByFormId).toHaveBeenCalledWith(
          expect.objectContaining({ bypassVisibility: false }),
        );
      });
    });
  });

  describe("v2 forms (#63)", () => {
    const MB = 1_048_576;
    const question = (id: string, fields: object) => ({
      type: "question",
      id,
      label: id,
      ...fields,
    });
    // Its page's and file question's keys aren't their ids: presign and
    // confirm name a question by its keys, as the answers do (#7, B7).
    const definition = {
      schemaVersion: 2,
      id: "small-form",
      steps: [
        {
          id: "about",
          key: "applicant",
          role: "questions",
          title: "About you",
          elements: [
            question("full-name", { key: "name", kind: "text" }),
            question("documents", {
              key: "proof",
              kind: "file",
              validation: [
                {
                  id: "fileTypes",
                  type: "fileTypes",
                  value: [".pdf"],
                  message: "Upload a PDF",
                },
                {
                  id: "itemMaxSize",
                  type: "maxFileSize",
                  value: 2,
                  unit: "MB",
                  message: "The file must be 2MB or less",
                },
              ],
            }),
          ],
        },
        {
          id: "people",
          key: "persons",
          role: "questions",
          title: "People",
          repeat: { min: 1 },
          elements: [question("photo", { kind: "file" })],
        },
      ],
    } as unknown as v2.FormDefinition;
    const dto = {
      formId: "small-form",
      stepId: "applicant",
      fieldId: "proof",
      fileName: "ID.pdf",
      contentType: "application/pdf",
      size: 1024,
    };
    const confirmFor = (key: string) => ({
      key,
      formId: "small-form",
      stepId: "applicant",
      fieldId: "proof",
      confirmToken: CONFIRM_TOKEN,
    });

    beforeEach(() => {
      formDefs.findV2ByFormId.mockResolvedValue({ definition, served: {} });
    });

    it("presigns a file question by its page and question keys, in today's key layout", async () => {
      const r = await service.presignUpload(dto);

      expect(r.key).toMatch(
        /^uploads\/small-form\/applicant\/proof\/\d{4}\/\d{2}\/[0-9a-f-]+-id\.pdf$/,
      );
      expect(r.key).toMatch(SUBMISSION_KEY_PATTERN);
      expect(r.maxSize).toBe(2 * MB);
      expect(formDefs.findByFormId).not.toHaveBeenCalled();
    });

    it("presigns a repeating page's file question the same way", async () => {
      const r = await service.presignUpload({
        ...dto,
        stepId: "persons",
        fieldId: "photo",
        fileName: "me.jpg",
        contentType: "image/jpeg",
      });

      expect(r.key).toMatch(/^uploads\/small-form\/persons\/photo\//);
      // No maxFileSize rule: the global limit.
      expect(r.maxSize).toBe(10 * 1024 * 1024);
    });

    it.each([
      ["its page's id", { stepId: "about" }, "Unknown step: about"],
      [
        "its own id",
        { fieldId: "documents" },
        "Unknown file field: applicant.documents",
      ],
    ])(
      "refuses a question named by %s, not the key, as unknown",
      async (_, ids, message) => {
        await expect(service.presignUpload({ ...dto, ...ids })).rejects.toThrow(
          new BadRequestException(message),
        );
      },
    );

    it("refuses a question that isn't a file question", async () => {
      await expect(
        service.presignUpload({ ...dto, fieldId: "name" }),
      ).rejects.toThrow(
        new BadRequestException("Field is not a file field: applicant.name"),
      );
    });

    it("allows only the fileTypes rule's types", async () => {
      await expect(
        service.presignUpload({
          ...dto,
          fileName: "id.png",
          contentType: "image/png",
        }),
      ).rejects.toThrow(new BadRequestException("Upload a PDF"));
    });

    it("limits each file to the maxFileSize rule's MB", async () => {
      await expect(
        service.presignUpload({ ...dto, size: 2 * MB }),
      ).resolves.toBeTruthy();
      await expect(
        service.presignUpload({ ...dto, size: 2 * MB + 1 }),
      ).rejects.toThrow(`File exceeds max size (${2 * MB} bytes)`);
    });

    describe("as v2 validation runs them, every rule (#63 review)", () => {
      // The file question with these rules alone.
      const withRules = (...validation: object[]) =>
        formDefs.findV2ByFormId.mockResolvedValue({
          definition: {
            ...definition,
            steps: [
              {
                id: "about",
                key: "applicant",
                role: "questions",
                title: "About you",
                elements: [
                  question("documents", {
                    key: "proof",
                    kind: "file",
                    validation,
                  }),
                ],
              },
            ],
          },
          served: {},
        });
      const types = (id: string, value: string[], message: unknown) => ({
        id,
        type: "fileTypes",
        value,
        message,
      });
      const size = (id: string, value: number) => ({
        id,
        type: "maxFileSize",
        value,
        unit: "MB",
        message: "Too big",
      });

      it.each([
        [2, 5],
        [5, 2],
      ])(
        "limits a file to the smallest maxFileSize (%i MB, then %i MB)",
        async (first, second) => {
          withRules(size("max-a", first), size("max-b", second));

          await expect(
            service.presignUpload({ ...dto, size: 3 * MB }),
          ).rejects.toThrow(`File exceeds max size (${2 * MB} bytes)`);
          const { key, maxSize } = await service.presignUpload(dto);
          expect(maxSize).toBe(2 * MB);

          s3Mock.on(HeadObjectCommand).resolves({
            Metadata: TOKEN_META,
            ContentLength: 3 * MB,
            ContentType: "application/pdf",
          });
          await expect(service.confirmUpload(confirmFor(key))).rejects.toThrow(
            `Uploaded file exceeds max size (${2 * MB} bytes)`,
          );
        },
      );

      it("requires a file to pass every fileTypes rule", async () => {
        withRules(
          types("types-a", [".pdf"], "Upload a PDF"),
          types("types-b", [".png"], "Upload a PNG"),
        );

        await expect(
          service.presignUpload({
            ...dto,
            fileName: "a.png",
            contentType: "image/png",
          }),
        ).rejects.toThrow(new BadRequestException("Upload a PDF"));
        await expect(
          service.presignUpload({ ...dto, fileName: "a.pdf" }),
        ).rejects.toThrow(new BadRequestException("Upload a PNG"));
      });

      it("refuses with the runner's own message when the rule's is rich text", async () => {
        withRules(types("types-a", [".pdf"], [{ text: "Upload a PDF" }]));

        await expect(
          service.presignUpload({
            ...dto,
            fileName: "a.png",
            contentType: "image/png",
          }),
        ).rejects.toThrow(new BadRequestException("Allowed file types: .pdf"));
      });
    });

    describe("recipe tokens", () => {
      beforeEach(() => {
        s3Mock.on(HeadObjectCommand).resolves({
          Metadata: TOKEN_META,
          ContentLength: 1234,
          ContentType: "application/pdf",
        });
      });

      it.each([
        ["a valid preview token", "secret-preview-token", false],
        ["the preview-cookie grant (#2116)", undefined, true],
      ])(
        "presigns and confirms past the visibility gate with %s",
        async (_, token, cookie) => {
          const { key } = await service.presignUpload(dto, token, cookie);
          await service.confirmUpload(confirmFor(key), token, cookie);

          expect(formDefs.findV2ByFormId).toHaveBeenCalledTimes(2);
          for (const [args] of formDefs.findV2ByFormId.mock.calls)
            expect(args).toEqual({
              formId: "small-form",
              bypassVisibility: true,
            });
        },
      );
    });

    it("confirms a key under the question it was presigned for, against the v2 rules", async () => {
      const { key } = await service.presignUpload(dto);
      s3Mock.on(HeadObjectCommand).resolves({
        Metadata: TOKEN_META,
        ContentLength: 1234,
        ContentType: "application/pdf",
      });

      await expect(
        service.confirmUpload(confirmFor(key)),
      ).resolves.toMatchObject({ key, name: "id.pdf", size: 1234 });

      s3Mock.on(HeadObjectCommand).resolves({
        Metadata: TOKEN_META,
        ContentLength: 2 * MB + 1,
        ContentType: "application/pdf",
      });
      await expect(service.confirmUpload(confirmFor(key))).rejects.toThrow(
        `Uploaded file exceeds max size (${2 * MB} bytes)`,
      );
    });

    it("refuses a key confirmed under another question", async () => {
      const { key } = await service.presignUpload(dto);

      await expect(
        service.confirmUpload({
          ...confirmFor(key),
          stepId: "persons",
          fieldId: "photo",
        }),
      ).rejects.toThrow("Upload key does not match the confirmed field");
    });

    it("issues keys the submit check accepts for this form (#183)", async () => {
      const presign = async (stepId: string, fieldId: string) => {
        const { key, confirmToken } = await service.presignUpload({
          ...dto,
          stepId,
          fieldId,
        });
        expect(
          key.startsWith(questionKeyPrefix(dto.formId, stepId, fieldId)),
        ).toBe(true);
        s3Mock.on(HeadObjectCommand, { Key: key }).resolves({
          Metadata: { [CONFIRM_TOKEN_META]: sha256(confirmToken) },
        });
        const file = {
          key,
          name: "id.pdf",
          size: 1024,
          type: "application/pdf",
        };
        return { ...file, confirmToken };
      };
      const values = {
        applicant: { proof: [await presign("applicant", "proof")] },
        persons: [
          { photo: [await presign("persons", "photo")] },
          { photo: [await presign("persons", "photo")] },
        ],
      };
      s3Mock.on(GetObjectTaggingCommand).resolves(scanTag("NO_THREATS_FOUND"));

      // As runV2 calls it: file question keys by page key (#179).
      await expect(
        service.verifySubmissionFiles(
          dto.formId,
          new Map([
            ["applicant", new Set(["proof"])],
            ["persons", new Set(["photo"])],
          ]),
          values,
        ),
      ).resolves.toEqual({});
      expect(s3Mock.commandCalls(HeadObjectCommand)).toHaveLength(3);
    });
  });

  describe("getScanVerdict", () => {
    const KEY = "uploads/passport-renewal/documents/policeCertificate/x.pdf";
    let stdout: MockInstance<typeof process.stdout.write>;
    // The JSON lines the infra alarm (alpha-infra#698) matches on.
    const logLines = () =>
      stdout.mock.calls.map((c) => JSON.parse(String(c[0])));

    beforeEach(() => {
      stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    });
    afterEach(() => {
      stdout.mockRestore();
      vi.useRealTimers();
    });

    it("returns the verdict and raw tag once GuardDuty has tagged the object", async () => {
      s3Mock.on(GetObjectTaggingCommand).resolves(scanTag("THREATS_FOUND"));
      await expect(
        service.getScanVerdict(KEY, { waitMs: 4000 }),
      ).resolves.toEqual({ verdict: "infected", tag: "THREATS_FOUND" });
      expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(1);
    });

    it("keeps polling until the tag arrives", async () => {
      vi.useFakeTimers();
      s3Mock
        .on(GetObjectTaggingCommand)
        .resolvesOnce({ TagSet: [] })
        .resolvesOnce({ TagSet: [] })
        .resolves(scanTag("NO_THREATS_FOUND"));
      const result = service.getScanVerdict(KEY, { waitMs: 4000 });
      await vi.advanceTimersByTimeAsync(800);
      await expect(result).resolves.toEqual({
        verdict: "clean",
        tag: "NO_THREATS_FOUND",
      });
      expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(3);
    });

    it("returns pending when the window runs out with no tag", async () => {
      vi.useFakeTimers();
      s3Mock.on(GetObjectTaggingCommand).resolves({ TagSet: [] });
      const result = service.getScanVerdict(KEY, { waitMs: 4000 });
      await vi.advanceTimersByTimeAsync(5000);
      await expect(result).resolves.toEqual({
        verdict: "pending",
        tag: undefined,
      });
      // Every 400ms from 0s, the last read landing on the 4s deadline.
      expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(11);
    });

    it("reads exactly once when waitMs is 0", async () => {
      s3Mock.on(GetObjectTaggingCommand).resolves({ TagSet: [] });
      await expect(service.getScanVerdict(KEY, { waitMs: 0 })).resolves.toEqual(
        {
          verdict: "pending",
          tag: undefined,
        },
      );
      expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(1);
    });

    it("fails closed on a thrown AccessDenied and logs the alarm line without the key", async () => {
      s3Mock.on(GetObjectTaggingCommand).rejects({ name: "AccessDenied" });
      await expect(
        service.getScanVerdict(KEY, { waitMs: 4000 }),
      ).resolves.toEqual({ verdict: "unscannable", tag: undefined });
      expect(logLines()).toEqual([
        expect.objectContaining({
          level: "error",
          event: "upload.scan_tag_read_denied",
        }),
      ]);
      expect(stdout.mock.calls.join("")).not.toContain(KEY);
    });

    it("re-raises throttling so the caller backs off", async () => {
      s3Mock.on(GetObjectTaggingCommand).rejects({ name: "SlowDown" });
      await expect(
        service.getScanVerdict(KEY, { waitMs: 4000 }),
      ).rejects.toMatchObject({ name: "SlowDown" });
    });

    it("fails the request on any other S3 error, without leaking the key", async () => {
      const logged = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => {});
      s3Mock.on(GetObjectTaggingCommand).rejects({ name: "InternalError" });
      await expect(
        service.getScanVerdict(KEY, { waitMs: 4000 }),
      ).rejects.toThrow(InternalServerErrorException);
      expect(logged.mock.calls.join("")).toContain("InternalError");
      expect(logged.mock.calls.join("")).not.toContain(KEY);
      logged.mockRestore();
    });
  });

  describe("findUnusableFiles", () => {
    const file = (key: string) => ({ key, confirmToken: CONFIRM_TOKEN });

    it("returns the files that do NOT exist", async () => {
      const ok = file("ok");
      const missing = file("missing");
      s3Mock.on(HeadObjectCommand, { Key: "ok" }).resolves({
        Metadata: TOKEN_META,
      });
      s3Mock
        .on(HeadObjectCommand, { Key: "missing" })
        .rejects({ name: "NotFound" });
      const r = await service.findUnusableFiles([ok, missing]);
      expect(r).toEqual(new Set([missing]));
    });

    it("returns a file whose token is not the one presign gave for it (#205)", async () => {
      const mine = file("mine");
      const theirs = { key: "theirs", confirmToken: "their-token" };
      const unhashed = file("pre-194");
      s3Mock.on(HeadObjectCommand).resolves({ Metadata: TOKEN_META });
      s3Mock.on(HeadObjectCommand, { Key: "pre-194" }).resolves({});
      const r = await service.findUnusableFiles([mine, theirs, unhashed]);
      expect(r).toEqual(new Set([theirs, unhashed]));
    });

    it("still classifies NoSuchKey as missing", async () => {
      const gone = file("gone");
      s3Mock
        .on(HeadObjectCommand, { Key: "gone" })
        .rejects({ name: "NoSuchKey" });
      const r = await service.findUnusableFiles([gone]);
      expect(r).toEqual(new Set([gone]));
    });

    it("treats a transient S3 error as a server error, not a missing file (#1989)", async () => {
      // AccessDenied is NOT a genuine miss — the object may exist. It must not
      // land in the "missing" set (which would show "Uploaded file not found").
      s3Mock
        .on(HeadObjectCommand, { Key: "present-but-errored" })
        .rejects({ name: "AccessDenied" });
      await expect(
        service.findUnusableFiles([file("present-but-errored")]),
      ).rejects.toThrow(InternalServerErrorException);
    });

    it("treats a 5xx S3 error as a server error (#1989)", async () => {
      s3Mock.on(HeadObjectCommand, { Key: "boom" }).rejects(
        Object.assign(new Error("Internal Error"), {
          name: "InternalError",
          $metadata: { httpStatusCode: 500 },
        }),
      );
      await expect(service.findUnusableFiles([file("boom")])).rejects.toThrow(
        InternalServerErrorException,
      );
    });

    it("re-raises throttle errors unchanged", async () => {
      s3Mock
        .on(HeadObjectCommand, { Key: "slow" })
        .rejects({ name: "ThrottlingException" });
      await expect(
        service.findUnusableFiles([file("slow")]),
      ).rejects.toMatchObject({
        name: "ThrottlingException",
      });
    });
  });

  describe("verifySubmissionFiles", () => {
    // Where presign puts each question's files (#183), named as presign
    // names them (#194).
    const uuid = "abcdef01-2345-6789-abcd-ef0123456789";
    const docKey = (name: string) =>
      `uploads/passport-renewal/documents/policeCertificate/2026/12/${uuid}-${name}`;
    const jobKey = (name: string) =>
      `uploads/passport-renewal/jobs/proof/2026/12/${uuid}-${name}`;

    it("flags non-existing keys per step.field, supporting repeatable instances", async () => {
      const contract = makeContract();
      (contract.steps as Array<unknown>).push({
        stepId: "jobs",
        title: "Jobs",
        elements: [
          {
            fieldId: "proof",
            htmlType: "file",
            label: "Proof",
            multiple: true,
            validations: { fileTypes: { value: ["application/pdf"] } },
          },
        ],
      });

      s3Mock.on(HeadObjectCommand).resolves({ Metadata: TOKEN_META });
      s3Mock
        .on(HeadObjectCommand, { Key: jobKey("bad-key") })
        .rejects({ name: "NotFound" });
      s3Mock.on(GetObjectTaggingCommand).resolves(scanTag("NO_THREATS_FOUND"));

      const errors = await service.verifySubmissionFiles(
        "passport-renewal",
        FilesService.collectFileFieldsByStep(contract),
        {
          documents: {
            policeCertificate: [
              {
                key: docKey("ok-key"),
                confirmToken: CONFIRM_TOKEN,
                url: "u",
                name: "ok.pdf",
                size: 1,
                type: "application/pdf",
              },
            ],
          },
          jobs: [
            {
              proof: [
                {
                  key: jobKey("bad-key"),
                  confirmToken: CONFIRM_TOKEN,
                  url: "u",
                  name: "bad.pdf",
                  size: 1,
                  type: "application/pdf",
                },
              ],
            },
            {
              proof: [
                {
                  key: jobKey("ok-key"),
                  confirmToken: CONFIRM_TOKEN,
                  url: "u",
                  name: "ok2.pdf",
                  size: 1,
                  type: "application/pdf",
                },
              ],
            },
          ],
        },
      );

      expect(errors).toEqual({
        jobs: {
          instances: [{ proof: ["Uploaded file not found"] }, {}],
        },
      });
    });

    it("returns {} when no file fields have keys", async () => {
      const contract = makeContract();
      const errors = await service.verifySubmissionFiles(
        "passport-renewal",
        FilesService.collectFileFieldsByStep(contract),
        {
          documents: { fullName: "Jane" },
        },
      );
      expect(errors).toEqual({});
    });

    it("rejects file entries that have no `key` (client skipped confirm-upload)", async () => {
      const contract = makeContract();
      const errors = await service.verifySubmissionFiles(
        "passport-renewal",
        FilesService.collectFileFieldsByStep(contract),
        {
          documents: {
            policeCertificate: [
              { name: "x.pdf", size: 1, type: "application/pdf" },
            ],
          },
        },
      );
      expect(errors).toEqual({
        documents: {
          policeCertificate: ["Uploaded file not found"],
        },
      });
    });

    // A file field on a hidden step reaches this check without being
    // validated, so a crafted `[null]` must be refused here, not throw.
    it("rejects a null file entry instead of throwing", async () => {
      const contract = makeContract();
      const errors = await service.verifySubmissionFiles(
        "passport-renewal",
        FilesService.collectFileFieldsByStep(contract),
        { documents: { policeCertificate: [null] } },
      );
      expect(errors).toEqual({
        documents: {
          policeCertificate: ["Uploaded file not found"],
        },
      });
    });

    describe("GuardDuty scan check (#2939)", () => {
      const file = (key: string) => ({
        key,
        name: `${key}.pdf`,
        size: 1,
        type: "application/pdf",
        confirmToken: CONFIRM_TOKEN,
      });
      // `documents.policeCertificate` (single step) plus a repeatable `jobs`
      // step with one file per instance.
      const fileFields = () => {
        const contract = makeContract();
        (contract.steps as Array<unknown>).push({
          stepId: "jobs",
          title: "Jobs",
          elements: [{ fieldId: "proof", htmlType: "file", label: "Proof" }],
        });
        return FilesService.collectFileFieldsByStep(contract);
      };
      const submit = (single: string, ...perInstance: string[]) =>
        service.verifySubmissionFiles("passport-renewal", fileFields(), {
          documents: { policeCertificate: [file(docKey(single))] },
          jobs: perInstance.map((k) => ({ proof: [file(jobKey(k))] })),
        });

      let stdout: MockInstance<typeof process.stdout.write>;
      const logLines = () =>
        stdout.mock.calls.map((c) => JSON.parse(String(c[0])));

      beforeEach(() => {
        stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
        s3Mock.on(HeadObjectCommand).resolves({ Metadata: TOKEN_META });
        s3Mock
          .on(GetObjectTaggingCommand)
          .resolves(scanTag("NO_THREATS_FOUND"));
      });
      afterEach(() => {
        stdout.mockRestore();
        vi.useRealTimers();
      });

      it("accepts files GuardDuty tagged clean", async () => {
        await expect(submit("a", "b")).resolves.toEqual({});
      });

      it("refuses an infected or unscannable file at its own location, with the upload switch off", async () => {
        expect(cfg["upload.malwareScanEnabled"]).toBeFalsy();
        s3Mock
          .on(GetObjectTaggingCommand, { Key: jobKey("evil") })
          .resolves(scanTag("THREATS_FOUND"));
        s3Mock
          .on(GetObjectTaggingCommand, { Key: jobKey("locked") })
          .resolves(scanTag("UNSUPPORTED"));
        s3Mock
          .on(GetObjectTaggingCommand, { Key: docKey("odd") })
          .resolves(scanTag("no_threats_found"));
        await expect(submit("odd", "evil", "fine", "locked")).resolves.toEqual({
          documents: { policeCertificate: [UNSCANNABLE_FILE_MESSAGE] },
          jobs: {
            instances: [
              { proof: [INFECTED_FILE_MESSAGE] },
              {},
              { proof: [UNSCANNABLE_FILE_MESSAGE] },
            ],
          },
        });
      });

      it("waits for a scan still in progress, then accepts it", async () => {
        vi.useFakeTimers();
        s3Mock
          .on(GetObjectTaggingCommand, { Key: docKey("fresh") })
          .resolvesOnce({ TagSet: [] })
          .resolves(scanTag("NO_THREATS_FOUND"));
        const result = submit("fresh");
        await vi.advanceTimersByTimeAsync(400);
        await expect(result).resolves.toEqual({});
      });

      it("refuses a file still unscanned after the wait (fails closed)", async () => {
        vi.useFakeTimers();
        s3Mock
          .on(GetObjectTaggingCommand, { Key: docKey("never") })
          .resolves({ TagSet: [] });
        const result = submit("never");
        await vi.advanceTimersByTimeAsync(5000);
        await expect(result).resolves.toEqual({
          documents: { policeCertificate: [UNSCANNABLE_FILE_MESSAGE] },
        });
      });

      it("refuses when S3 denies reading the tag, and raises the alarm line", async () => {
        s3Mock.on(GetObjectTaggingCommand).rejects({ name: "AccessDenied" });
        await expect(submit("a")).resolves.toEqual({
          documents: { policeCertificate: [UNSCANNABLE_FILE_MESSAGE] },
        });
        expect(logLines()).toContainEqual(
          expect.objectContaining({
            level: "error",
            event: "upload.scan_tag_read_denied",
          }),
        );
      });

      it("logs each refused file without its key", async () => {
        s3Mock
          .on(GetObjectTaggingCommand, { Key: docKey("evil") })
          .resolves(scanTag("THREATS_FOUND"));
        await submit("evil", "fine");
        expect(logLines()).toEqual([
          expect.objectContaining({
            level: "warn",
            event: "submit.scan_refused",
            verdict: "infected",
          }),
        ]);
        expect(stdout.mock.calls.join("")).not.toContain("evil");
      });

      // A key sits under one question (#183), so it can repeat only across
      // that question's repeat instances.
      it("reads a key used in two places once, and refuses it in both", async () => {
        s3Mock
          .on(GetObjectTaggingCommand, { Key: jobKey("evil") })
          .resolves(scanTag("THREATS_FOUND"));
        await expect(submit("a", "evil", "evil")).resolves.toEqual({
          jobs: {
            instances: [
              { proof: [INFECTED_FILE_MESSAGE] },
              { proof: [INFECTED_FILE_MESSAGE] },
            ],
          },
        });
        expect(
          s3Mock.commandCalls(GetObjectTaggingCommand, { Key: jobKey("evil") }),
        ).toHaveLength(1);
      });

      it("waits one shared 4s window for many unscanned files, not one per batch", async () => {
        vi.useFakeTimers();
        s3Mock.on(GetObjectTaggingCommand).resolves({ TagSet: [] });
        // 1 + 24 = 25 distinct keys: three batches of at most 10.
        const keys = Array.from({ length: 24 }, (_, i) => `k${i}`);
        const result = submit("k-single", ...keys);
        await vi.advanceTimersByTimeAsync(4000);
        const errors = await result;
        expect(errors.documents).toEqual({
          policeCertificate: [UNSCANNABLE_FILE_MESSAGE],
        });
        // 11 reads per key (0s, 0.4s … 4s), all finished inside 4s.
        expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(
          25 * 11,
        );
      });

      it("reports a missing file as not found without reading its tag", async () => {
        s3Mock
          .on(HeadObjectCommand, { Key: docKey("gone") })
          .rejects({ name: "NotFound" });
        await expect(submit("gone")).resolves.toEqual({
          documents: { policeCertificate: ["Uploaded file not found"] },
        });
        expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
      });

      it("re-raises S3 throttling on the tag read", async () => {
        s3Mock.on(GetObjectTaggingCommand).rejects({ name: "SlowDown" });
        await expect(submit("a")).rejects.toMatchObject({ name: "SlowDown" });
      });
    });

    describe("only a key under its own form and question (#183)", () => {
      // Every object exists and is clean: only where a key sits can refuse it.
      beforeEach(() => {
        s3Mock.on(HeadObjectCommand).resolves({ Metadata: TOKEN_META });
        s3Mock
          .on(GetObjectTaggingCommand)
          .resolves(scanTag("NO_THREATS_FOUND"));
      });
      const fileFields = () => {
        const contract = makeContract();
        (contract.steps as Array<unknown>).push({
          stepId: "jobs",
          title: "Jobs",
          elements: [{ fieldId: "proof", htmlType: "file", label: "Proof" }],
        });
        return FilesService.collectFileFieldsByStep(contract);
      };
      const file = (key: string) => ({
        key,
        name: "x.pdf",
        size: 1,
        type: "application/pdf",
        confirmToken: CONFIRM_TOKEN,
      });
      const name = "abcdef01-2345-6789-abcd-ef0123456789-x.pdf";

      it.each([
        [
          "another form",
          `uploads/other-form/documents/policeCertificate/2026/12/${name}`,
        ],
        [
          "a form whose id only starts the same",
          `uploads/passport-renewal-2/documents/policeCertificate/2026/12/${name}`,
        ],
        ["another question on the same form", jobKey(name)],
        [
          "a question whose id only starts the same",
          `uploads/passport-renewal/documents/policeCertificateCopy/2026/12/${name}`,
        ],
        [
          "no question (the pre-#284 layout)",
          `uploads/passport-renewal/2026/05/${name}`,
        ],
        // Under the right prefix, but not a key presign makes (#194).
        [
          "a dot segment",
          `uploads/passport-renewal/documents/policeCertificate/../../other-form/x/2026/12/${name}`,
        ],
        [
          "an encoded dot segment",
          `uploads/passport-renewal/documents/policeCertificate/%2e%2e/2026/12/${name}`,
        ],
        [
          "an empty segment",
          `uploads/passport-renewal/documents/policeCertificate//2026/12/${name}`,
        ],
        [
          "the bare prefix",
          "uploads/passport-renewal/documents/policeCertificate/",
        ],
      ])(
        "refuses a key from %s as not found, without asking S3",
        async (_, key) => {
          await expect(
            service.verifySubmissionFiles("passport-renewal", fileFields(), {
              documents: { policeCertificate: [file(key)] },
            }),
          ).resolves.toEqual({
            documents: { policeCertificate: ["Uploaded file not found"] },
          });
          expect(s3Mock.commandCalls(HeadObjectCommand)).toHaveLength(0);
          expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
        },
      );

      it("accepts the keys presign issues, in every instance of a repeating step", async () => {
        const issued = (stepId: string, fieldId: string) =>
          file(
            buildSubmissionKey("passport-renewal", stepId, fieldId, "a.pdf"),
          );
        await expect(
          service.verifySubmissionFiles("passport-renewal", fileFields(), {
            documents: {
              policeCertificate: [issued("documents", "policeCertificate")],
            },
            jobs: [
              { proof: [issued("jobs", "proof")] },
              { proof: [issued("jobs", "proof")] },
            ],
          }),
        ).resolves.toEqual({});
        expect(s3Mock.commandCalls(HeadObjectCommand)).toHaveLength(3);
      });
    });

    describe("a key the submitter did not presign (#205)", () => {
      // Another applicant uploaded `theirs`: its object holds the hash of
      // their token. Every object is clean, so only the token can refuse it.
      const theirs = docKey("theirs");
      beforeEach(() => {
        s3Mock.on(HeadObjectCommand).resolves({ Metadata: TOKEN_META });
        s3Mock.on(HeadObjectCommand, { Key: theirs }).resolves({
          Metadata: { [CONFIRM_TOKEN_META]: sha256("their-token") },
        });
        s3Mock
          .on(HeadObjectCommand, { Key: docKey("gone") })
          .rejects({ name: "NotFound" });
        s3Mock
          .on(GetObjectTaggingCommand)
          .resolves(scanTag("NO_THREATS_FOUND"));
      });
      const submit = (item: Record<string, unknown>) =>
        service.verifySubmissionFiles(
          "passport-renewal",
          FilesService.collectFileFieldsByStep(makeContract()),
          {
            documents: {
              policeCertificate: [
                { name: "x.pdf", size: 1, type: "application/pdf", ...item },
              ],
            },
          },
        );
      const NOT_FOUND = {
        documents: { policeCertificate: ["Uploaded file not found"] },
      };

      it("refuses another applicant's key sent with the submitter's own token, without reading its scan tag", async () => {
        await expect(
          submit({ key: theirs, confirmToken: CONFIRM_TOKEN }),
        ).resolves.toEqual(NOT_FOUND);
        expect(s3Mock.commandCalls(GetObjectTaggingCommand)).toHaveLength(0);
      });

      it("answers a missing key and another applicant's key the same way", async () => {
        const missing = await submit({
          key: docKey("gone"),
          confirmToken: CONFIRM_TOKEN,
        });
        const notMine = await submit({
          key: theirs,
          confirmToken: CONFIRM_TOKEN,
        });
        expect(notMine).toEqual(missing);
      });

      it("refuses a key sent without a token, without asking S3", async () => {
        await expect(submit({ key: theirs })).resolves.toEqual(NOT_FOUND);
        expect(s3Mock.commandCalls(HeadObjectCommand)).toHaveLength(0);
      });

      it("refuses an object with no token hash (confirmed before #194)", async () => {
        s3Mock.on(HeadObjectCommand, { Key: docKey("old") }).resolves({});
        await expect(
          submit({ key: docKey("old"), confirmToken: CONFIRM_TOKEN }),
        ).resolves.toEqual(NOT_FOUND);
      });

      it("accepts the key with the token presign gave for it", async () => {
        await expect(
          submit({ key: theirs, confirmToken: "their-token" }),
        ).resolves.toEqual({});
      });
    });
  });

  describe("collectFileEntries", () => {
    const fileFields = () =>
      FilesService.collectFileFieldsByStep(makeContract());

    it("collects file entries with their stored metadata", () => {
      const entries = FilesService.collectFileEntries(fileFields(), {
        documents: {
          policeCertificate: [
            {
              key: "uploads/passport-renewal/2026/06/u-cert.pdf",
              name: "cert.pdf",
              size: 1024,
              type: "application/pdf",
            },
          ],
          fullName: "Jane",
        },
      });

      expect(entries).toEqual([
        {
          key: "uploads/passport-renewal/2026/06/u-cert.pdf",
          name: "cert.pdf",
          size: 1024,
          type: "application/pdf",
        },
      ]);
    });

    it("walks repeatable-step instances", () => {
      const entries = FilesService.collectFileEntries(fileFields(), {
        documents: [
          {
            policeCertificate: [
              { key: "k1", name: "a.pdf", size: 1, type: "application/pdf" },
            ],
          },
          {
            policeCertificate: [
              { key: "k2", name: "b.pdf", size: 2, type: "application/pdf" },
            ],
          },
        ],
      });

      expect(entries.map((e) => e.key)).toEqual(["k1", "k2"]);
    });

    it("skips keyless entries and defaults missing metadata", () => {
      const entries = FilesService.collectFileEntries(fileFields(), {
        documents: {
          policeCertificate: [
            { name: "no-key.pdf", size: 1, type: "application/pdf" },
            { key: "uploads/f/2026/06/u-bare.pdf" },
          ],
        },
      });

      expect(entries).toEqual([
        {
          key: "uploads/f/2026/06/u-bare.pdf",
          name: "u-bare.pdf",
          size: 0,
          type: "application/octet-stream",
        },
      ]);
    });

    it("returns [] when the step has no submitted values", () => {
      expect(FilesService.collectFileEntries(fileFields(), {})).toEqual([]);
    });
  });

  describe("getObjectBytes", () => {
    it("returns the object's bytes as a Buffer", async () => {
      s3Mock.on(GetObjectCommand).resolves({
        Body: {
          transformToByteArray: async () =>
            new Uint8Array(Buffer.from("pdf-bytes")),
        },
      } as never);

      const buf = await service.getObjectBytes("uploads/f/2026/06/u-x.pdf");

      expect(Buffer.isBuffer(buf)).toBe(true);
      expect(buf.toString("utf8")).toBe("pdf-bytes");
    });

    it("throws NotFoundException when the object has no body", async () => {
      s3Mock.on(GetObjectCommand).resolves({} as never);

      await expect(service.getObjectBytes("uploads/missing")).rejects.toThrow(
        NotFoundException,
      );
    });
  });
});
