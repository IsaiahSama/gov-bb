import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { Test, type TestingModule } from "@nestjs/testing";
import { ConfigService } from "@nestjs/config";
import { DataSource, MoreThanOrEqual } from "typeorm";
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { FormSubmissionEntity } from "@/database/entities/form-submission.entity";
import { buildSubmissionKey } from "../files/submission-key";
import {
  collectReferencedUploadKeys,
  UploadCleanupService,
} from "./upload-cleanup.service";

const s3Mock = mockClient(S3Client);

// A well-formed submission upload key (matches SUBMISSION_KEY_PATTERN).
const uploadKey = (name: string) =>
  `uploads/passport-renewal/details/police-cert/2026/01/00000000-0000-4000-8000-000000000000-${name}`;

// Comfortably past the ~8-day cutoff; "now" is always newer than the cutoff.
const OLD = new Date("2026-01-01T00:00:00.000Z");
const now = () => new Date();

/** A file field's committed item, as stored in a jsonb `values` blob. */
const fileItem = (key: string) => ({
  key,
  name: "police-cert.pdf",
  size: 1234,
  type: "application/pdf",
});

/** Values blob referencing `key` on a single (non-repeatable) step. */
const valuesWith = (key: string) => ({
  details: { "police-cert": [fileItem(key)] },
});

describe("UploadCleanupService", () => {
  let cfg: Record<string, unknown>;
  let submissionRepo: { find: ReturnType<typeof vi.fn> };
  let draftRepo: { find: ReturnType<typeof vi.fn> };

  beforeAll(() => {
    // Static creds keep the S3 client off the real credential chain (as in
    // files.service.spec); the mock intercepts every call anyway.
    process.env.AWS_ACCESS_KEY_ID = "test-access-key";
    process.env.AWS_SECRET_ACCESS_KEY = "test-secret-key";
  });

  afterAll(() => {
    delete process.env.UPLOAD_CLEANUP_DRY_RUN;
  });

  beforeEach(() => {
    s3Mock.reset();
    delete process.env.UPLOAD_CLEANUP_DRY_RUN;
    cfg = {
      "upload.bucket": "test-bucket",
      "upload.region": "us-east-1",
      "upload.endpoint": "http://localhost:4566",
      "upload.forcePathStyle": true,
    };
    submissionRepo = { find: vi.fn().mockResolvedValue([]) };
    draftRepo = { find: vi.fn().mockResolvedValue([]) };
  });

  // The service reads config + the dry-run env var in its constructor, so a
  // test that changes either rebuilds the service with this.
  async function makeService(): Promise<UploadCleanupService> {
    const dataSource = {
      getRepository: (entity: unknown) =>
        entity === FormSubmissionEntity ? submissionRepo : draftRepo,
    };
    const mod: TestingModule = await Test.createTestingModule({
      providers: [
        UploadCleanupService,
        { provide: ConfigService, useValue: { get: (k: string) => cfg[k] } },
        { provide: DataSource, useValue: dataSource },
      ],
    }).compile();
    return mod.get(UploadCleanupService);
  }

  function listReturns(objs: Array<{ Key: string; LastModified: Date }>): void {
    s3Mock
      .on(ListObjectsV2Command)
      .resolves({ Contents: objs, IsTruncated: false });
  }

  const deletedKeys = (): string[] =>
    s3Mock
      .commandCalls(DeleteObjectsCommand)
      .flatMap(
        (c) => c.args[0].input.Delete?.Objects?.map((o) => o.Key!) ?? [],
      );

  it("deletes an old upload that no submission or draft references", async () => {
    const key = uploadKey("orphan.pdf");
    listReturns([{ Key: key, LastModified: OLD }]);
    s3Mock.on(DeleteObjectsCommand).resolves({ Deleted: [{ Key: key }] });

    const service = await makeService();
    const counts = await service.run();

    expect(counts).toEqual({
      listed: 1,
      kept: 0,
      skipped: 0,
      deleted: 1,
      failed: 0,
    });
    expect(deletedKeys()).toEqual([key]);
  });

  it("keeps an upload a submission references (any status)", async () => {
    const key = uploadKey("in-a-submission.pdf");
    listReturns([{ Key: key, LastModified: OLD }]);
    // The query filters by age only, not status — a pending_payment/error row
    // still references its files, so every status counts as a reference.
    submissionRepo.find.mockResolvedValue([{ values: valuesWith(key) }]);

    const service = await makeService();
    const counts = await service.run();

    expect(counts.kept).toBe(1);
    expect(counts.deleted).toBe(0);
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it("keeps an upload a draft references", async () => {
    const key = uploadKey("in-a-draft.pdf");
    listReturns([{ Key: key, LastModified: OLD }]);
    draftRepo.find.mockResolvedValue([{ values: valuesWith(key) }]);

    const service = await makeService();
    const counts = await service.run();

    expect(counts.kept).toBe(1);
    expect(counts.deleted).toBe(0);
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it("never lists an upload newer than the cutoff for deletion", async () => {
    listReturns([{ Key: uploadKey("fresh.pdf"), LastModified: now() }]);

    const service = await makeService();
    const counts = await service.run();

    expect(counts).toEqual({
      listed: 1,
      kept: 0,
      skipped: 0,
      deleted: 0,
      failed: 0,
    });
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
    // No DB lookup when nothing is a candidate.
    expect(submissionRepo.find).not.toHaveBeenCalled();
  });

  it("skips (never deletes) a key that is not a submission upload key", async () => {
    listReturns([{ Key: "uploads/not-ours/random.txt", LastModified: OLD }]);

    const service = await makeService();
    const counts = await service.run();

    expect(counts).toEqual({
      listed: 1,
      kept: 0,
      skipped: 1,
      deleted: 0,
      failed: 0,
    });
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it("deletes nothing on a dry run", async () => {
    process.env.UPLOAD_CLEANUP_DRY_RUN = "true";
    listReturns([{ Key: uploadKey("orphan.pdf"), LastModified: OLD }]);

    const service = await makeService();
    const counts = await service.run();

    expect(counts.deleted).toBe(0);
    expect(s3Mock.commandCalls(DeleteObjectsCommand)).toHaveLength(0);
  });

  it("reports failed when a delete errors (so the ECS run fails)", async () => {
    const key = uploadKey("wont-delete.pdf");
    listReturns([{ Key: key, LastModified: OLD }]);
    s3Mock
      .on(DeleteObjectsCommand)
      .resolves({ Errors: [{ Key: key, Code: "AccessDenied" }] });

    const service = await makeService();
    const counts = await service.run();

    expect(counts.failed).toBe(1);
    expect(counts.deleted).toBe(0);
  });

  it("paginates the listing across continuation tokens", async () => {
    const a = uploadKey("page1.pdf");
    const b = uploadKey("page2.pdf");
    s3Mock
      .on(ListObjectsV2Command)
      .resolvesOnce({
        Contents: [{ Key: a, LastModified: OLD }],
        IsTruncated: true,
        NextContinuationToken: "t1",
      })
      .resolvesOnce({
        Contents: [{ Key: b, LastModified: OLD }],
        IsTruncated: false,
      });
    s3Mock
      .on(DeleteObjectsCommand)
      .resolves({ Deleted: [{ Key: a }, { Key: b }] });

    const service = await makeService();
    const counts = await service.run();

    expect(counts.listed).toBe(2);
    expect(counts.deleted).toBe(2);
    expect(deletedKeys().sort()).toEqual([a, b].sort());
  });

  it("queries submissions from the OLDEST stale upload (the safety bound)", async () => {
    // This filter is the only thing stopping a file on a real submission from
    // being deleted. Two stale uploads a day apart: the reference query must
    // look back to the OLDER one, since a submission referencing either file was
    // created at/after its upload. A LessThan, an updatedAt filter, or the newer
    // date here would silently drop references and delete real attachments.
    const older = OLD;
    const newer = new Date(OLD.getTime() + 24 * 60 * 60 * 1000);
    listReturns([
      { Key: uploadKey("newer.pdf"), LastModified: newer },
      { Key: uploadKey("older.pdf"), LastModified: older },
    ]);
    s3Mock.on(DeleteObjectsCommand).resolves({
      Deleted: [
        { Key: uploadKey("newer.pdf") },
        { Key: uploadKey("older.pdf") },
      ],
    });

    const service = await makeService();
    await service.run();

    expect(submissionRepo.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { createdAt: MoreThanOrEqual(older) } }),
    );
    // Drafts are loaded in full — no age bound (the table self-limits at 7 days).
    expect(draftRepo.find).toHaveBeenCalledWith({ select: { values: true } });
  });

  it("batches DeleteObjects at 1000 keys per call", async () => {
    // S3 rejects a DeleteObjects call over 1000 keys. The first real run clears
    // a backlog that goes back to launch, so it is the run most likely to exceed
    // that — an off-by-one or a single call for everything would fail or skip.
    const keys = Array.from({ length: 1001 }, (_, i) => uploadKey(`f${i}.pdf`));
    listReturns(keys.map((Key) => ({ Key, LastModified: OLD })));
    // Echo each call's objects so `deleted` sums the batches, not a fixed reply.
    s3Mock.on(DeleteObjectsCommand).callsFake((input) => ({
      Deleted: (input.Delete?.Objects ?? []).map((o: { Key?: string }) => ({
        Key: o.Key,
      })),
    }));

    const service = await makeService();
    const counts = await service.run();

    const calls = s3Mock.commandCalls(DeleteObjectsCommand);
    expect(calls).toHaveLength(2);
    expect(calls[0].args[0].input.Delete?.Objects).toHaveLength(1000);
    expect(calls[1].args[0].input.Delete?.Objects).toHaveLength(1);
    expect(counts.deleted).toBe(1001);
  });
});

describe("collectReferencedUploadKeys", () => {
  const key = (n: string) =>
    `uploads/passport-renewal/details/police-cert/2026/01/00000000-0000-4000-8000-00000000000${n}-f.pdf`;

  it("collects keys from nested and repeatable step values", async () => {
    const k1 = key("1");
    const k2 = key("2");
    const rows = [
      // non-repeatable step
      {
        details: {
          "police-cert": [{ key: k1, name: "a", size: 1, type: "x" }],
        },
      },
      // repeatable step: values is an array of instances
      {
        documents: [
          { proof: [{ key: k2, name: "b", size: 2, type: "y" }] },
          { proof: [] },
        ],
      },
    ];

    expect(collectReferencedUploadKeys(rows)).toEqual(new Set([k1, k2]));
  });

  it("collects keys from a v2 stored value, a repeating page's entries included (#63)", () => {
    // Uploaded under v2 page and question keys (#7, B7).
    const k1 = buildSubmissionKey("small-form", "applicant", "proof", "ID.pdf");
    const k2 = buildSubmissionKey("small-form", "persons", "photo", "me.jpg");
    const file = (key: string) => ({ key, name: "f", size: 1, type: "x" });
    // By page key, then question key; a repeating page is a list of entries.
    const rows = [
      {
        applicant: { age: 42, proof: [file(k1)] },
        persons: [{ name: "Ann" }, { name: "Bo", photo: [file(k2)] }],
      },
    ];

    expect(collectReferencedUploadKeys(rows)).toEqual(new Set([k1, k2]));
  });

  it("ignores non-key properties and strings that aren't upload keys", () => {
    const rows = [
      {
        details: {
          // a `key` that isn't a real upload key is ignored
          "police-cert": [{ key: "not-an-upload-key", name: "n" }],
          // a non-`key` property holding an upload-key-shaped string is ignored
          note: key("9"),
        },
      },
    ];

    expect(collectReferencedUploadKeys(rows)).toEqual(new Set());
  });

  it("returns an empty set for empty input", () => {
    expect(collectReferencedUploadKeys([])).toEqual(new Set());
  });
});
