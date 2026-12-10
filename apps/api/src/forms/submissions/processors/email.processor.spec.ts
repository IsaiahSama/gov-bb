import type { Mock, Mocked } from "vitest";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  SendEmailCommand,
  type SendEmailCommandInput,
} from "@aws-sdk/client-sesv2";
import { EmailProcessor } from "./email.processor";
import type { SesMailer } from "@/email/ses-mailer";
import type { EmailTemplateService } from "@/email/email-template.service";
import type {
  EmailBodyBuilder,
  EmailTemplateContext,
} from "@/email/email-body.builder";
import type { FilesService } from "@/files/files.service";
import type { FormConfigService } from "@/forms/form-config/form-config.service";
import type { CatchmentContactService } from "@/catchment/catchment-contact.service";
import type { ContactDetails, ServiceContract } from "@govtech-bb/form-types";
import type { SubmissionCreatedEvent } from "../submissions.types";
import { NonRetryableError } from "./non-retryable-error";
import type { NotificationLogRepository } from "../notification-log.repository";

const { mockSend } = vi.hoisted(() => ({
  mockSend: vi.fn().mockResolvedValue({ MessageId: "ses-msg-001" }),
}));
vi.mock("@aws-sdk/client-sesv2", () => ({
  SESv2Client: vi.fn(function (this: { send: typeof mockSend }) {
    this.send = mockSend;
  }),
  SendEmailCommand: vi.fn(function (this: { input: unknown }, input: unknown) {
    this.input = input;
  }),
}));

function makeConfig(overrides: Record<string, unknown> = {}): ConfigService {
  const defaults: Record<string, unknown> = {
    "email.region": "ap-southeast-1",
    "email.from": "noreply@test.gov",
    "email.configurationSet": undefined,
    "email.defaultRecipient": "testing@govtech.bb",
    ...overrides,
  };
  return { get: (key: string) => defaults[key] } as unknown as ConfigService;
}

/** SesMailer stub. Its `client.send` is the shared `mockSend`, so the existing
 * SendEmailCommand assertions keep working. SES `from`/`configurationSet`/
 * coat-of-arms now live on the mailer (their own fallbacks are covered in
 * ses-mailer.spec.ts). */
function makeMailer(overrides: Partial<SesMailer> = {}): SesMailer {
  return {
    client: { send: mockSend },
    from: "noreply@test.gov",
    configurationSet: undefined,
    coatOfArmsUrl: undefined,
    sendSimple: vi.fn(),
    ...overrides,
  } as unknown as SesMailer;
}

function makePayload(
  processorConfig: Record<string, string> = {},
  valueOverrides: Record<string, Record<string, unknown>> = {},
  payloadOverrides: Partial<SubmissionCreatedEvent> = {},
): SubmissionCreatedEvent {
  return {
    submissionId: "sub-001",
    referenceCode: "PPT-20260604-130732-9JZRZC",
    formId: "passport-renewal",
    formVersion: "1.0.0",
    idempotencyKey: "idem-email-1",
    processors: [
      {
        type: "email",
        config: { recipientField: "personal.email", ...processorConfig },
      },
    ],
    values: { personal: { email: "jane@example.com" }, ...valueOverrides },
    meta: {
      schemaVersion: 1,
      pinnedFormVersion: "1.0.0",
      draftId: "draft-001",
      activeStepIds: ["personal"],
      hiddenStepIds: [],
      activeFieldIds: { personal: ["email"] },
      hiddenFieldIds: {},
      visitedPages: [0],
      submittedAt: "2026-04-29T10:00:00.000Z",
    },
    ...payloadOverrides,
  };
}

/** Extracts the SendEmailCommand input from the first constructor call.
 *
 * vi.mock() replaces SendEmailCommand with a mock constructor that records
 * every `new SendEmailCommand(input)` call. Reading mock.calls[0][0] gives us
 * the raw input object without relying on the real .input property (which is
 * absent from the auto-mocked class).
 */
function getSentInput() {
  // vi.mock() replaces SendEmailCommand with a mock constructor that records
  // every `new SendEmailCommand(input)` call. mock.calls[0][0] is the raw
  // input object — the real .input property is absent from the auto-mocked class.
  const MockedCmd = SendEmailCommand as unknown as Mock;
  return MockedCmd.mock.calls[0][0] as SendEmailCommandInput;
}

function makeTemplateService(
  html: string | null = "<h1>Confirmation</h1>",
): Mocked<EmailTemplateService> {
  return {
    has: vi.fn().mockReturnValue(html !== null),
    render: vi.fn().mockReturnValue(html),
  } as unknown as Mocked<EmailTemplateService>;
}

const STUB_CTX: EmailTemplateContext = {
  formTitle: "Test Form",
  submissionId: "sub-001",
  submittedAt: "2026-04-29T10:00:00.000Z",
  submittedDate: "29/04/2026",
  submittedTime: "06:00",
  processedAt: "2026-04-29T10:00:01.000Z",
  year: "2026",
  sections: [
    {
      title: "Personal",
      fields: [{ label: "Email", value: "jane@example.com" }],
    },
  ],
};

/** Minimal contract — no file fields unless `steps` provided. */
function makeContract(steps: unknown[] = []): ServiceContract {
  return {
    formId: "passport-renewal",
    title: "Test Form",
    version: "1.0.0",
    steps,
  } as unknown as ServiceContract;
}

function makeBodyBuilder(
  ctx: EmailTemplateContext = STUB_CTX,
  contactDetails: ContactDetails | undefined = undefined,
  contract: ServiceContract = makeContract(),
): Mocked<EmailBodyBuilder> {
  return {
    build: vi.fn().mockResolvedValue(ctx),
    resolveContactDetails: vi.fn().mockResolvedValue(contactDetails),
    resolveContract: vi.fn().mockResolvedValue(contract),
  } as unknown as Mocked<EmailBodyBuilder>;
}

function makeFilesService(): Mocked<FilesService> {
  return {
    getObjectBytes: vi.fn().mockResolvedValue(Buffer.from("file-bytes")),
    getSignedReadUrl: vi
      .fn()
      .mockResolvedValue("https://s3.test/signed/download-url"),
  } as unknown as Mocked<FilesService>;
}

/** FormConfigService stub. `mdaEmail` is what resolveMdaEmail returns — null
 * models "no row / no contact" (sandbox, or a freshly-migrated recipe). */
function makeFormConfigService(
  mdaEmail: string | null = null,
  departmentName: string | null = null,
): Mocked<FormConfigService> {
  return {
    resolveMdaEmail: vi.fn().mockResolvedValue(mdaEmail),
    resolveDepartmentName: vi.fn().mockResolvedValue(departmentName),
  } as unknown as Mocked<FormConfigService>;
}

/** CatchmentContactService stub — resolves the polyclinic inbox at send time. */
function makeCatchmentContactService(
  mdaEmail: string | null = null,
): Mocked<CatchmentContactService> {
  return {
    resolveMdaEmail: vi.fn().mockResolvedValue(mdaEmail),
  } as unknown as Mocked<CatchmentContactService>;
}

/** NotificationLogRepository stub. `record` is best-effort and never throws;
 *  returned so tests can assert what outcome was logged. */
function makeNotificationLog(): Mocked<NotificationLogRepository> {
  return {
    record: vi.fn().mockResolvedValue(undefined),
  } as unknown as Mocked<NotificationLogRepository>;
}

describe("EmailProcessor", () => {
  let processor: EmailProcessor;

  beforeEach(() => {
    vi.clearAllMocks();
    processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
  });

  describe("process", () => {
    it("sends to the address resolved from recipientField", async () => {
      await processor.process(makePayload());

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "jane@example.com",
      ]);
    });

    it("sends to a literal email when recipientField is an address, not a field path", async () => {
      // A recipe hardcodes a fixed internal recipient by putting the address
      // straight in recipientField (e.g. "testing@govtech.bb") rather than a
      // "stepId.fieldId" path. It must be used verbatim, not path-resolved.
      await processor.process(
        makePayload({ recipientField: "testing@govtech.bb" }),
      );

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "testing@govtech.bb",
      ]);
    });

    it("masks the recipient's email address in logs — never logs it in full (issue #1640)", async () => {
      const logSpy = vi
        .spyOn(Logger.prototype, "log")
        .mockImplementation(() => {});

      await processor.process(makePayload());

      const confirmation = logSpy.mock.calls.find(([msg]) =>
        String(msg).includes("Confirmation sent"),
      );
      expect(confirmation).toBeDefined();
      expect(String(confirmation?.[0])).toContain("j***@example.com");
      expect(String(confirmation?.[0])).not.toContain("jane@example.com");

      logSpy.mockRestore();
    });

    it("sends from the configured SES sender identity", async () => {
      await processor.process(makePayload());

      expect(getSentInput().FromEmailAddress).toBe("noreply@test.gov");
    });

    it("uses a literal recipientField (contains @) verbatim — e.g. an MDA/department address", async () => {
      await processor.process(
        makePayload({ recipientField: "mda-registration@govtech.bb" }),
      );

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "mda-registration@govtech.bb",
      ]);
    });

    it("uses the subject from processor config when provided", async () => {
      await processor.process(
        makePayload({ subject: "Passport renewal received" }),
      );

      expect(getSentInput().Content?.Simple?.Subject?.Data).toBe(
        "Passport renewal received",
      );
    });

    it("falls back to a default subject when none is configured", async () => {
      await processor.process(makePayload());

      const subject = getSentInput().Content?.Simple?.Subject?.Data ?? "";
      expect(subject.length).toBeGreaterThan(0);
    });

    it("defaults the citizen (submitted) subject when none is configured", async () => {
      await processor.process(makePayload());

      expect(getSentInput().Content?.Simple?.Subject?.Data).toBe(
        "Your form submission has been received",
      );
    });

    it("defaults the MDA (config) subject to include the form title when none is configured", async () => {
      await processor.process(
        makePayload({ recipientField: "config.mdaEmail" }),
      );

      expect(getSentInput().Content?.Simple?.Subject?.Data).toBe(
        "A new submission has been received for Test Form",
      );
    });

    it("still respects a configured MDA subject over the default", async () => {
      await processor.process(
        makePayload({
          recipientField: "config.mdaEmail",
          subject: "Custom MDA subject",
        }),
      );

      expect(getSentInput().Content?.Simple?.Subject?.Data).toBe(
        "Custom MDA subject",
      );
    });

    it("tags the send with submissionId for SES event stream traceability", async () => {
      await processor.process(makePayload());

      expect(getSentInput().EmailTags).toEqual(
        expect.arrayContaining([{ Name: "submissionId", Value: "sub-001" }]),
      );
    });

    it("includes ConfigurationSetName when configured", async () => {
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer({ configurationSet: "modular-forms-prod" }),
        makeTemplateService(),
        makeBodyBuilder(),
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      await processor.process(makePayload());

      expect(getSentInput().ConfigurationSetName).toBe("modular-forms-prod");
    });

    it("omits ConfigurationSetName when not configured", async () => {
      await processor.process(makePayload());

      expect(getSentInput().ConfigurationSetName).toBeUndefined();
    });

    it("throws a NonRetryableError when recipientField is missing (config error)", async () => {
      const payload = makePayload();
      payload.processors = [{ type: "email", config: {} as never }];

      const err = await processor.process(payload).catch((e) => e);
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(err.message).toMatch(/No recipientField/);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("throws a NonRetryableError when the field value cannot be resolved (config error)", async () => {
      const payload = makePayload({}, { personal: {} }); // email field missing

      const err = await processor.process(payload).catch((e) => e);
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(err.message).toMatch(/Could not resolve recipient/);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("throws a NonRetryableError when recipientField resolves to a repeatable (array) step — unsupported", async () => {
      // Branch: `stepValues && !Array.isArray(stepValues)` — the Array.isArray arm
      const payload = makePayload({ recipientField: "jobs.email" }, {
        jobs: [{ email: "jane@example.com" }],
      } as unknown as Record<string, Record<string, unknown>>);

      const err = await processor.process(payload).catch((e) => e);
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(err.message).toMatch(/Could not resolve recipient/);
      expect(mockSend).not.toHaveBeenCalled();
    });

    // v1 read only a recipientField's first two segments (#51 keeps it).
    it("reads only the first two segments: an entry index on a repeatable step resolves nothing", async () => {
      const payload = makePayload({ recipientField: "jobs.0.email" }, {
        jobs: [{ email: "jane@example.com" }],
      } as unknown as Record<string, Record<string, unknown>>);

      const err = await processor.process(payload).catch((e) => e);
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("reads only the first two segments: a third is ignored", async () => {
      await processor.process(
        makePayload({ recipientField: "personal.email.primary" }),
      );

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "jane@example.com",
      ]);
    });

    it("rethrows a RETRYABLE error (not NonRetryableError) when the SES send fails", async () => {
      mockSend.mockRejectedValueOnce(new Error("SES throttled"));

      const err = await processor.process(makePayload()).catch((e) => e);
      // A transient delivery failure must stay retryable so SQS retries → DLQ.
      expect(err).toBeInstanceOf(Error);
      expect(err).not.toBeInstanceOf(NonRetryableError);
      expect(err.message).toMatch(/Failed to send email/);
    });

    it("rethrows a RETRYABLE error when recipient resolution itself throws (e.g. DB down)", async () => {
      // The correctness line: a resolver *exception* is infra/transient,
      // NOT a config error — it must stay retryable, never NonRetryableError.
      const bodyBuilder = makeBodyBuilder();
      (bodyBuilder.resolveContactDetails as Mock).mockRejectedValue(
        new Error("db unreachable"),
      );
      const proc = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      const payload = makePayload({ recipientField: "contactDetails.email" });

      const err = await proc.process(payload).catch((e) => e);
      expect(err).not.toBeInstanceOf(NonRetryableError);
      expect(err.message).toMatch(/Failed to send email/);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  describe("contactDetails.* recipient resolution", () => {
    const MDA_CONTACT: ContactDetails = {
      title: "Passport Office",
      telephoneNumber: "+1-246-555-0100",
      email: "mda@gov.bb",
    };

    it("resolves the recipient from the contract's contactDetails, not submission values", async () => {
      const bodyBuilder = makeBodyBuilder(STUB_CTX, MDA_CONTACT);
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      const payload = makePayload({ recipientField: "contactDetails.email" });

      await processor.process(payload);

      expect(bodyBuilder.resolveContactDetails).toHaveBeenCalledWith(
        expect.objectContaining({ submissionId: "sub-001" }),
      );
      expect(getSentInput().Destination?.ToAddresses).toEqual(["mda@gov.bb"]);
    });

    it("is a no-op when no entry exists at processorIndex (defensive guard)", async () => {
      // Per-entry dispatch never invokes us without a matching entry, but a
      // corrupted/out-of-range index should be a no-op, not a throw.
      const payload = makePayload();
      payload.processors = [];

      const result = await processor.process(payload);

      expect(result).toEqual({ kind: "completed" });
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("acts only on the entry at processorIndex, ignoring siblings", async () => {
      // Per-entry dispatch: each message addresses one entry by index. Index 1
      // targets the MDA contactDetails recipient only — the applicant entry is
      // a separate message.
      const bodyBuilder = makeBodyBuilder(STUB_CTX, MDA_CONTACT);
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      const payload = makePayload();
      payload.processors = [
        { type: "email", config: { recipientField: "personal.email" } },
        { type: "email", config: { recipientField: "contactDetails.email" } },
      ];
      payload.processorIndex = 1;

      await processor.process(payload);

      expect(mockSend).toHaveBeenCalledTimes(1);
      expect(getSentInput().Destination?.ToAddresses).toEqual(["mda@gov.bb"]);
    });

    it("dispatches an applicant and an MDA email as two independent indexed entries", async () => {
      const bodyBuilder = makeBodyBuilder(STUB_CTX, MDA_CONTACT);
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      const payload = makePayload();
      payload.processors = [
        { type: "email", config: { recipientField: "personal.email" } },
        { type: "email", config: { recipientField: "contactDetails.email" } },
      ];

      payload.processorIndex = 0;
      await processor.process(payload);
      payload.processorIndex = 1;
      await processor.process(payload);

      const recipients = (SendEmailCommand as unknown as Mock).mock.calls
        .map((c) => (c[0] as SendEmailCommandInput).Destination?.ToAddresses)
        .flat();
      expect(recipients).toEqual(["jane@example.com", "mda@gov.bb"]);
    });

    it("throws in isolation for the entry whose contactDetails recipient cannot be resolved", async () => {
      const bodyBuilder = makeBodyBuilder(STUB_CTX, undefined); // no contactDetails
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      const payload = makePayload();
      payload.processors = [
        { type: "email", config: { recipientField: "personal.email" } },
        { type: "email", config: { recipientField: "contactDetails.email" } },
      ];

      // The applicant entry (index 0) sends fine on its own message.
      payload.processorIndex = 0;
      await expect(processor.process(payload)).resolves.toBeDefined();
      expect(mockSend).toHaveBeenCalledTimes(1);

      // The MDA entry (index 1) fails loudly in isolation and sends nothing —
      // a retry re-runs only this entry, never re-sending the applicant email.
      payload.processorIndex = 1;
      await expect(processor.process(payload)).rejects.toThrow(
        /Could not resolve recipient/,
      );
      expect(mockSend).toHaveBeenCalledTimes(1);
    });

    it("throws when the requested contactDetails key is absent", async () => {
      const bodyBuilder = makeBodyBuilder(STUB_CTX, MDA_CONTACT);
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      // contactDetails has no `fax` key.
      const payload = makePayload({ recipientField: "contactDetails.fax" });

      await expect(processor.process(payload)).rejects.toThrow(
        /Could not resolve recipient/,
      );
      expect(mockSend).not.toHaveBeenCalled();
    });

    it("throws when the requested contactDetails key is a non-string (e.g. address object)", async () => {
      const bodyBuilder = makeBodyBuilder(STUB_CTX, {
        ...MDA_CONTACT,
        address: { line1: "1 Bay St", city: "Bridgetown" },
      });
      processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        bodyBuilder,
        makeFilesService(),
        makeFormConfigService(),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      const payload = makePayload({ recipientField: "contactDetails.address" });

      await expect(processor.process(payload)).rejects.toThrow(
        /Could not resolve recipient/,
      );
      expect(mockSend).not.toHaveBeenCalled();
    });
  });
});

describe("EmailProcessor — config.* recipient resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("resolves the recipient from form_config (config.mdaEmail), not submission values", async () => {
    const formConfig = makeFormConfigService("mda-notify@gov.bb");
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      formConfig,
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
    const payload = makePayload({ recipientField: "config.mdaEmail" });

    await processor.process(payload);

    expect(formConfig.resolveMdaEmail).toHaveBeenCalledWith("passport-renewal");
    expect(getSentInput().Destination?.ToAddresses).toEqual([
      "mda-notify@gov.bb",
    ]);
  });

  it("falls back to the default test inbox when no form_config row resolves (sandbox)", async () => {
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(null),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
    const payload = makePayload({ recipientField: "config.mdaEmail" });

    await processor.process(payload);

    expect(getSentInput().Destination?.ToAddresses).toEqual([
      "testing@govtech.bb",
    ]);
  });

  it("falls back to a configured override default recipient", async () => {
    const processor = new EmailProcessor(
      makeConfig({ "email.defaultRecipient": "ops@gov.bb" }),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(null),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
    const payload = makePayload({ recipientField: "config.mdaEmail" });

    await processor.process(payload);

    expect(getSentInput().Destination?.ToAddresses).toEqual(["ops@gov.bb"]);
  });

  // gov-bb #2302: mda_contact.mda_email can hold several inboxes as one
  // comma-separated string. Passed through as a single ToAddresses entry, SES
  // rejects the whole send ("Illegal address") and no inbox gets anything — two
  // prod NCC notifications were lost this way on 12 and 19 Oct 2026.
  describe("a comma-separated mda_email (#2302)", () => {
    const processorFor = (mdaEmail: string) =>
      new EmailProcessor(
        makeConfig(),
        makeMailer(),
        makeTemplateService(),
        makeBodyBuilder(),
        makeFilesService(),
        makeFormConfigService(mdaEmail),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );

    it("sends one ToAddresses entry per inbox", async () => {
      await processorFor(
        "ncc@ncc.gov.bb,special@ncc.gov.bb,r.m@ncc.gov.bb",
      ).process(makePayload({ recipientField: "config.mdaEmail" }));

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "ncc@ncc.gov.bb",
        "special@ncc.gov.bb",
        "r.m@ncc.gov.bb",
      ]);
    });

    it("trims whitespace around each address", async () => {
      await processorFor(" ncc@ncc.gov.bb ,  special@ncc.gov.bb ").process(
        makePayload({ recipientField: "config.mdaEmail" }),
      );

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "ncc@ncc.gov.bb",
        "special@ncc.gov.bb",
      ]);
    });

    it("collapses duplicates and drops empty entries", async () => {
      await processorFor(
        "ncc@ncc.gov.bb,,NCC@ncc.gov.bb, ncc@ncc.gov.bb,",
      ).process(makePayload({ recipientField: "config.mdaEmail" }));

      expect(getSentInput().Destination?.ToAddresses).toEqual([
        "ncc@ncc.gov.bb",
      ]);
    });

    it("treats a list with no addresses in it as no recipient (non-retryable, nothing sent)", async () => {
      await expect(
        processorFor(" , ,").process(
          makePayload({ recipientField: "config.mdaEmail" }),
        ),
      ).rejects.toBeInstanceOf(NonRetryableError);
      expect(mockSend).not.toHaveBeenCalled();
    });
  });

  it("degrades to the default on a resolved miss — the send still happens, no throw", async () => {
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(null),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
    const payload = makePayload({ recipientField: "config.mdaEmail" });

    await expect(processor.process(payload)).resolves.toEqual({
      kind: "completed",
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
  });
});

describe("EmailProcessor — dynamic template rendering", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function makeProcessor(
    html: string | null = "<h1>Confirmation</h1>",
  ): EmailProcessor {
    return new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(html),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
  }

  it("renders the lightweight submission-received template for the citizen (submitted) recipient", async () => {
    // The default payload's recipientField "personal.email" is a
    // submitted-value path → the citizen, who gets the lightweight
    // acknowledgement rather than the detailed reviewer summary.
    const templateSvc = makeTemplateService("<h1>Received</h1>");
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      templateSvc,
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload());

    expect(templateSvc.render).toHaveBeenCalledWith(
      "submission-received",
      expect.objectContaining({
        formTitle: "Test Form",
        submissionId: "sub-001",
      }),
    );
    const html =
      (getSentInput().Content?.Simple?.Body?.Html?.Data as string) ?? "";
    expect(html).toContain("Received");
  });

  it("injects the department name and coat-of-arms URL into the citizen context", async () => {
    const templateSvc = makeTemplateService("<h1>Received</h1>");
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer({
        coatOfArmsUrl: "https://forms.example.gov/images/coat-of-arms.png",
      }),
      templateSvc,
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(null, "Registration Department"),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload());

    expect(templateSvc.render).toHaveBeenCalledWith(
      "submission-received",
      expect.objectContaining({
        departmentName: "Registration Department",
        coatOfArmsUrl: "https://forms.example.gov/images/coat-of-arms.png",
      }),
    );
  });

  describe("trackable (CaMS tracker link)", () => {
    async function renderCtxFor(payload: SubmissionCreatedEvent) {
      const templateSvc = makeTemplateService("<h1>Received</h1>");
      const processor = new EmailProcessor(
        makeConfig(),
        makeMailer(),
        templateSvc,
        makeBodyBuilder(),
        makeFilesService(),
        makeFormConfigService(null, "Dept"),
        makeCatchmentContactService(),
        makeNotificationLog(),
      );
      await processor.process(payload);
      return templateSvc.render;
    }

    it("is true when the form has a mapped (CaMS) webhook", async () => {
      const payload = makePayload();
      payload.processors.push({
        type: "webhook",
        config: { mapping: { mdaCode: "EHD" } },
      } as unknown as SubmissionCreatedEvent["processors"][number]);

      expect(await renderCtxFor(payload)).toHaveBeenCalledWith(
        "submission-received",
        expect.objectContaining({ trackable: true }),
      );
    });

    it("is false for an email-only form", async () => {
      expect(await renderCtxFor(makePayload())).toHaveBeenCalledWith(
        "submission-received",
        expect.objectContaining({ trackable: false }),
      );
    });

    it("is false for a webhook without a mapping", async () => {
      const payload = makePayload();
      payload.processors.push({
        type: "webhook",
        config: { url: "https://hooks.example.gov/x" },
      } as unknown as SubmissionCreatedEvent["processors"][number]);

      expect(await renderCtxFor(payload)).toHaveBeenCalledWith(
        "submission-received",
        expect.objectContaining({ trackable: false }),
      );
    });
  });

  it("does not resolve a department name for the MDA (config) email", async () => {
    const formConfig = makeFormConfigService("mda@dept.gov.bb", "Dept");
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      formConfig,
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload({ recipientField: "config.mdaEmail" }));

    expect(formConfig.resolveDepartmentName).not.toHaveBeenCalled();
  });

  it("renders the detailed submission-confirmation template for an MDA (config) recipient", async () => {
    const templateSvc = makeTemplateService("<h1>Confirmation</h1>");
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      templateSvc,
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService("mda@dept.gov.bb"),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload({ recipientField: "config.mdaEmail" }));

    expect(templateSvc.render).toHaveBeenCalledWith(
      "submission-confirmation",
      expect.objectContaining({ submissionId: "sub-001" }),
    );
  });

  it("delegates contract fetching and context building to EmailBodyBuilder", async () => {
    const bodyBuilder = makeBodyBuilder();
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      bodyBuilder,
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload());

    expect(bodyBuilder.build).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: "sub-001",
        formId: "passport-renewal",
      }),
    );
  });

  it("falls back to generic HTML when the builder throws (e.g. DB down)", async () => {
    const bodyBuilder = makeBodyBuilder();
    (bodyBuilder.build as Mock).mockRejectedValue(new Error("DB down"));
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      bodyBuilder,
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload());

    const html =
      (getSentInput().Content?.Simple?.Body?.Html?.Data as string) ?? "";
    // Fallback HTML shows referenceCode, not the raw UUID
    expect(html).toContain("PPT-20260604-130732-9JZRZC");
    expect(html).not.toContain("Confirmation");
  });

  it("falls back to generic HTML when template render returns null", async () => {
    const processor = makeProcessor(null);

    await processor.process(makePayload());

    const html =
      (getSentInput().Content?.Simple?.Body?.Html?.Data as string) ?? "";
    // Fallback HTML shows referenceCode, not the raw UUID
    expect(html).toContain("PPT-20260604-130732-9JZRZC");
  });

  it("falls back to generic HTML when template render throws", async () => {
    const bodyBuilder = makeBodyBuilder();
    bodyBuilder.build.mockRejectedValue(new Error("DB unavailable"));
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      bodyBuilder,
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload());

    const html =
      (getSentInput().Content?.Simple?.Body?.Html?.Data as string) ?? "";
    // Fallback HTML shows referenceCode, not the raw UUID
    expect(html).toContain("PPT-20260604-130732-9JZRZC");
  });
});

describe("EmailProcessor — reference code in plain-text and fallback HTML bodies", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses referenceCode in the plain-text body when the builder throws (fallback path)", async () => {
    // When EmailBodyBuilder.build() throws, resolveHtmlBody falls back to
    // buildHtmlBody (inline) and the text body is always built from buildTextBody.
    // Both must show the referenceCode, not the raw UUID.
    const bodyBuilder = makeBodyBuilder();
    (bodyBuilder.build as Mock).mockRejectedValue(new Error("DB down"));
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      bodyBuilder,
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload());

    const input = getSentInput();
    const text = input.Content?.Simple?.Body?.Text?.Data as string;
    const html = input.Content?.Simple?.Body?.Html?.Data as string;

    expect(text).toContain("PPT-20260604-130732-9JZRZC");
    expect(text).not.toContain("Reference: sub-001");
    expect(html).toContain("PPT-20260604-130732-9JZRZC");
    // Ensure no stray JS comment leaks into the HTML body as literal text
    expect(html).not.toContain("referenceCode is required on the event");
    expect(html).not.toContain("// ");
  });

  it("renders referenceCode in the text body when consumer has coalesced it to submissionId (legacy-event path)", async () => {
    // The SQS consumer sets referenceCode = submissionId for pre-referenceCode
    // payloads; verify that coalesced value is rendered correctly in the email.
    const bodyBuilder = makeBodyBuilder();
    (bodyBuilder.build as Mock).mockRejectedValue(new Error("DB down"));
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      bodyBuilder,
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    // referenceCode === submissionId — this is what the consumer sets for legacy events.
    const payload = makePayload({}, {}, { referenceCode: "sub-001" });

    await processor.process(payload);

    const text = getSentInput().Content?.Simple?.Body?.Text?.Data as string;
    expect(text).toContain("Reference: sub-001");
  });
});

describe("EmailProcessor — uploaded file attachments (issue #658)", () => {
  const FILE_CONTRACT = makeContract([
    {
      stepId: "documents",
      title: "Documents",
      elements: [
        {
          fieldId: "policeCertificate",
          label: "Police Certificate",
          htmlType: "file",
          multiple: true,
        },
      ],
    },
  ]);

  const SMALL_FILE = {
    key: "uploads/passport-renewal/2026/06/uuid-cert.pdf",
    name: "cert.pdf",
    size: 1024,
    type: "application/pdf",
  };
  const HUGE_FILE = {
    key: "uploads/passport-renewal/2026/06/uuid-big.pdf",
    name: "big.pdf",
    size: 9 * 1024 * 1024, // over the 7 MB attachment budget
    type: "application/pdf",
  };

  function makeFilePayload(
    recipientField: string,
    files: unknown[],
  ): SubmissionCreatedEvent {
    const payload = makePayload({ recipientField });
    payload.values = {
      ...payload.values,
      documents: { policeCertificate: files },
    };
    return payload;
  }

  function getRawMessage(): string {
    const data = getSentInput().Content?.Raw?.Data;
    expect(data).toBeDefined();
    return Buffer.from(data as Uint8Array).toString("utf8");
  }

  let filesService: Mocked<FilesService>;
  let templateService: Mocked<EmailTemplateService>;
  let processor: EmailProcessor;

  beforeEach(() => {
    vi.clearAllMocks();
    filesService = makeFilesService();
    templateService = makeTemplateService();
    processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      templateService,
      makeBodyBuilder(STUB_CTX, undefined, FILE_CONTRACT),
      filesService,
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );
  });

  it("attaches uploaded files for a literal (MDA) recipient via Content.Raw", async () => {
    await processor.process(
      makeFilePayload("mda-registration@govtech.bb", [SMALL_FILE]),
    );

    expect(filesService.getObjectBytes).toHaveBeenCalledWith(SMALL_FILE.key);
    const input = getSentInput();
    expect(input.Content?.Simple).toBeUndefined();
    expect(input.Destination?.ToAddresses).toEqual([
      "mda-registration@govtech.bb",
    ]);

    const raw = getRawMessage();
    expect(raw).toContain("cert.pdf");
    // base64 of "file-bytes" — the attachment content actually travels
    expect(raw).toContain("ZmlsZS1ieXRlcw==");
  });

  it("attaches uploaded files for a contactDetails.* (MDA) recipient", async () => {
    processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      templateService,
      makeBodyBuilder(
        STUB_CTX,
        {
          title: "Passport Office",
          telephoneNumber: "+1-246-555-0100",
          email: "mda@gov.bb",
        },
        FILE_CONTRACT,
      ),
      filesService,
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(
      makeFilePayload("contactDetails.email", [SMALL_FILE]),
    );

    expect(filesService.getObjectBytes).toHaveBeenCalledWith(SMALL_FILE.key);
    expect(getSentInput().Content?.Raw?.Data).toBeDefined();
    expect(getSentInput().Destination?.ToAddresses).toEqual(["mda@gov.bb"]);
  });

  it("attaches uploaded files for a config.* (MDA) recipient", async () => {
    processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      templateService,
      makeBodyBuilder(STUB_CTX, undefined, FILE_CONTRACT),
      filesService,
      makeFormConfigService("mda-notify@gov.bb"),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makeFilePayload("config.mdaEmail", [SMALL_FILE]));

    expect(filesService.getObjectBytes).toHaveBeenCalledWith(SMALL_FILE.key);
    expect(getSentInput().Content?.Raw?.Data).toBeDefined();
    expect(getSentInput().Destination?.ToAddresses).toEqual([
      "mda-notify@gov.bb",
    ]);
  });

  it("does NOT attach files on the citizen confirmation (field-path recipient)", async () => {
    await processor.process(makeFilePayload("personal.email", [SMALL_FILE]));

    expect(filesService.getObjectBytes).not.toHaveBeenCalled();
    expect(filesService.getSignedReadUrl).not.toHaveBeenCalled();
    expect(getSentInput().Content?.Simple).toBeDefined();
    expect(getSentInput().Content?.Raw).toBeUndefined();
  });

  it("keeps the Simple path when the form has no file fields", async () => {
    processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      templateService,
      makeBodyBuilder(STUB_CTX, undefined, makeContract()),
      filesService,
      makeFormConfigService(),
      makeCatchmentContactService(),
      makeNotificationLog(),
    );

    await processor.process(makePayload({ recipientField: "mda@govtech.bb" }));

    expect(filesService.getObjectBytes).not.toHaveBeenCalled();
    expect(getSentInput().Content?.Simple).toBeDefined();
  });

  it("falls back to a signed download link when a file exceeds the attachment budget", async () => {
    await processor.process(makeFilePayload("mda@govtech.bb", [HUGE_FILE]));

    expect(filesService.getObjectBytes).not.toHaveBeenCalled();
    // 72h TTL — a bearer URL in a forwardable email, not the 7-day default
    expect(filesService.getSignedReadUrl).toHaveBeenCalledWith(
      HUGE_FILE.key,
      72 * 60 * 60,
    );

    // No attachments → Simple path, with the link in both bodies
    const input = getSentInput();
    expect(input.Content?.Simple).toBeDefined();
    expect(input.Content?.Simple?.Body?.Text?.Data).toContain(
      "https://s3.test/signed/download-url",
    );
    expect(templateService.render).toHaveBeenCalledWith(
      "submission-confirmation",
      expect.objectContaining({
        fileLinks: [
          { name: "big.pdf", url: "https://s3.test/signed/download-url" },
        ],
      }),
    );
  });

  it("attaches what fits and links the rest when files exceed the budget together", async () => {
    const fourMb = { ...SMALL_FILE, size: 4 * 1024 * 1024 };
    const anotherFourMb = {
      ...HUGE_FILE,
      size: 4 * 1024 * 1024, // fits alone, not after the first 4 MB
    };
    // Real object size matches the claim — budget counts downloaded bytes
    filesService.getObjectBytes.mockResolvedValue(
      Buffer.alloc(4 * 1024 * 1024),
    );

    await processor.process(
      makeFilePayload("mda@govtech.bb", [fourMb, anotherFourMb]),
    );

    expect(filesService.getObjectBytes).toHaveBeenCalledTimes(1);
    expect(filesService.getObjectBytes).toHaveBeenCalledWith(fourMb.key);
    expect(filesService.getSignedReadUrl).toHaveBeenCalledTimes(1);
    expect(filesService.getSignedReadUrl).toHaveBeenCalledWith(
      anotherFourMb.key,
      72 * 60 * 60,
    );
    expect(getSentInput().Content?.Raw?.Data).toBeDefined();
  });

  it("links instead of attaching when a file's size is unknown (0)", async () => {
    await processor.process(
      makeFilePayload("mda@govtech.bb", [{ ...SMALL_FILE, size: 0 }]),
    );

    expect(filesService.getObjectBytes).not.toHaveBeenCalled();
    expect(filesService.getSignedReadUrl).toHaveBeenCalledWith(
      SMALL_FILE.key,
      72 * 60 * 60,
    );
  });

  it("enforces the budget on actual downloaded bytes, not the client-reported size", async () => {
    // Client claims 1 KB but the real object is 8 MB — over budget.
    filesService.getObjectBytes.mockResolvedValue(
      Buffer.alloc(8 * 1024 * 1024),
    );

    await processor.process(makeFilePayload("mda@govtech.bb", [SMALL_FILE]));

    // Downloaded once to learn the real size, then linked instead of attached
    expect(filesService.getObjectBytes).toHaveBeenCalledTimes(1);
    expect(filesService.getSignedReadUrl).toHaveBeenCalledWith(
      SMALL_FILE.key,
      72 * 60 * 60,
    );
    expect(getSentInput().Content?.Simple).toBeDefined();
    expect(getSentInput().Content?.Raw).toBeUndefined();
  });

  it("skips files whose key is outside the submission's form prefix (no attach, no link)", async () => {
    const foreign = {
      ...SMALL_FILE,
      key: "uploads/other-form/2026/06/uuid-stolen.pdf",
    };

    await processor.process(makeFilePayload("mda@govtech.bb", [foreign]));

    expect(filesService.getObjectBytes).not.toHaveBeenCalled();
    expect(filesService.getSignedReadUrl).not.toHaveBeenCalled();
    expect(getSentInput().Content?.Simple).toBeDefined();
  });

  it("fails the entry loudly when the S3 download fails (SQS retry re-attempts)", async () => {
    filesService.getObjectBytes.mockRejectedValue(new Error("S3 throttled"));

    await expect(
      processor.process(makeFilePayload("mda@govtech.bb", [SMALL_FILE])),
    ).rejects.toThrow(/Failed to send email/);
    expect(mockSend).not.toHaveBeenCalled();
  });
});

describe("EmailProcessor — notification_log recording", () => {
  // mockSend / SendEmailCommand are shared (vi.hoisted) across the file, so
  // reset call history between tests — otherwise the "does NOT send" assertion
  // sees sends from the earlier cases in this block.
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function build(
    configOverrides: Record<string, unknown> = {},
    mdaEmail: string | null = null,
  ) {
    const notificationLog = makeNotificationLog();
    const processor = new EmailProcessor(
      makeConfig(configOverrides),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(mdaEmail),
      makeCatchmentContactService(),
      notificationLog,
    );
    return { processor, notificationLog };
  }

  it("records a SENT outcome with the SES MessageId on a successful send", async () => {
    const { processor, notificationLog } = build();

    await processor.process(makePayload());

    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        submissionId: "sub-001",
        formId: "passport-renewal",
        recipientKind: "submitted",
        recipient: "jane@example.com",
        outcome: "sent",
        providerMessageId: "ses-msg-001",
      }),
    );
  });

  it("records DEFAULTED when a config.* recipient falls back to the test inbox (non-prod)", async () => {
    // mdaEmail null + requireResolvedRecipient unset → degrade to the test inbox.
    const { processor, notificationLog } = build();

    await processor.process(makePayload({ recipientField: "config.mdaEmail" }));

    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({
        recipientKind: "config",
        recipient: "testing@govtech.bb",
        outcome: "defaulted",
      }),
    );
  });

  it("in prod (MDA_REQUIRE_RECIPIENT) throws a retryable error, does NOT send, and records FAILED", async () => {
    const { processor, notificationLog } = build({
      "email.requireResolvedRecipient": true,
    });

    await expect(
      processor.process(makePayload({ recipientField: "config.mdaEmail" })),
    ).rejects.toThrow(/MDA_REQUIRE_RECIPIENT/);

    // Retryable (plain Error, not NonRetryableError) so SQS retries → DLQ; the
    // send never happened, and the miss is recorded, not silent.
    expect(mockSend).not.toHaveBeenCalled();
    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ recipientKind: "config", outcome: "failed" }),
    );
  });

  it("records NO_RECIPIENT when the configured recipient resolves to nothing", async () => {
    const { processor, notificationLog } = build();

    await expect(
      processor.process(
        makePayload({ recipientField: "personal.missingField" }),
      ),
    ).rejects.toBeInstanceOf(NonRetryableError);

    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "no_recipient", recipient: null }),
    );
  });
});

describe("EmailProcessor — catchment.mdaEmail recipient resolution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends the MDA email to the inbox stored for the resolved polyclinic", async () => {
    const catchmentContact = makeCatchmentContactService(
      "ehd.wspc@health.gov.bb",
    );
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(),
      catchmentContact,
      makeNotificationLog(),
    );
    const payload = makePayload(
      { recipientField: "catchment.mdaEmail" },
      {},
      {
        resolvedCatchment: {
          polyclinic: "Sir Winston Scott Polyclinic",
          programmeCode: "C",
        },
      },
    );

    await processor.process(payload);

    // Looked up by the serving catchment the submission resolved to — the same
    // key catchment_contact rows are stored under.
    expect(catchmentContact.resolveMdaEmail).toHaveBeenCalledWith(
      "Sir Winston Scott Polyclinic",
    );
    expect(getSentInput().Destination?.ToAddresses).toEqual([
      "ehd.wspc@health.gov.bb",
    ]);
  });

  it("fails NO_RECIPIENT when the resolved polyclinic has no stored inbox", async () => {
    const notificationLog = makeNotificationLog();
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(),
      makeCatchmentContactService(null),
      notificationLog,
    );
    const payload = makePayload(
      { recipientField: "catchment.mdaEmail" },
      {},
      {
        resolvedCatchment: {
          polyclinic: "Branford Taitt Polyclinic",
          programmeCode: "C",
        },
      },
    );

    await expect(processor.process(payload)).rejects.toBeInstanceOf(
      NonRetryableError,
    );

    expect(mockSend).not.toHaveBeenCalled();
    expect(notificationLog.record).toHaveBeenCalledWith(
      expect.objectContaining({ outcome: "no_recipient", recipient: null }),
    );
  });

  it("fails NO_RECIPIENT without a lookup when no catchment resolved", async () => {
    const catchmentContact = makeCatchmentContactService("ehd@health.gov.bb");
    const processor = new EmailProcessor(
      makeConfig(),
      makeMailer(),
      makeTemplateService(),
      makeBodyBuilder(),
      makeFilesService(),
      makeFormConfigService(),
      catchmentContact,
      makeNotificationLog(),
    );

    await expect(
      processor.process(makePayload({ recipientField: "catchment.mdaEmail" })),
    ).rejects.toBeInstanceOf(NonRetryableError);

    expect(catchmentContact.resolveMdaEmail).not.toHaveBeenCalled();
    expect(mockSend).not.toHaveBeenCalled();
  });
});
