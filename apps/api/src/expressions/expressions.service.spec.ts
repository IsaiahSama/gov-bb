import { Test, TestingModule } from "@nestjs/testing";
import type { Processor } from "@govtech-bb/form-types";
import {
  type ExpressionContext,
  Invalid,
  Missing,
} from "@govtech-bb/form-runtime";
import { SCHOOL_EMAILS, SCHOOL_EMAIL_FALLBACK } from "@govtech-bb/registry";
import { ExpressionsModule } from "./expressions.module";
import { ExpressionsService } from "./expressions.service";

describe("ExpressionsService", () => {
  let service: ExpressionsService;
  let module: TestingModule;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      imports: [ExpressionsModule],
    }).compile();
    service = module.get(ExpressionsService);
  });

  afterEach(async () => {
    if (module) await module.close();
  });

  it("resolves a processor config with embedded rules", () => {
    const cfg = {
      to: { var: "values.email" },
      amount: {
        if: [{ ">=": [{ age: [{ var: "values.dob" }] }, 60] }, 0, 25],
      },
    };
    const out = service.resolveConfig(cfg, {
      values: { email: "x@y.z", dob: "1950-01-01" },
    });
    expect(out).toEqual({ to: "x@y.z", amount: 0 });
  });

  it("leaves a config without rules unchanged", () => {
    const cfg = { to: "static@example.com", subject: "Hi" };
    expect(service.resolveConfig(cfg, { values: {} })).toEqual(cfg);
  });

  it("resolves every processor's config independently and validates against resolved schema", () => {
    const processors: Processor[] = [
      {
        type: "email",
        config: {
          recipientField: { var: "values.path" } as unknown as string,
        },
      },
      {
        type: "spreadsheet",
        config: { filename: "static-name" },
      },
    ];

    const out = service.resolveProcessors(processors, {
      values: { path: "personal.email" },
    });

    expect(out).toEqual([
      { type: "email", config: { recipientField: "personal.email" } },
      { type: "spreadsheet", config: { filename: "static-name" } },
    ]);
  });

  it("passes a mapped webhook through resolution unchanged", () => {
    // The mapping/endpoint/auth fields are literal routing (no dynamic()), so a
    // mapped webhook must survive resolution and validate against
    // resolvedProcessorSchema — otherwise the listener skips ALL non-gating
    // dispatch for the submission.
    const mapped = {
      type: "webhook" as const,
      config: {
        endpoint: { env: "WEBHOOK_URL" },
        method: "POST" as const,
        signatureHeader: "X-Webhook-Signature",
        timeoutMs: 10_000,
        auth: {
          scheme: "apiKey" as const,
          header: "X-API-Key",
          secretEnv: "WEBHOOK_SECRET",
        },
        mapping: {
          programmeCode: "SCIENCE2026",
          applicant: {
            name: ["child-details.child-first-name"],
            email: "contact-details.parent-email",
            phone: "contact-details.parent-mobile-phone",
          },
          excludeSteps: ["declaration"],
          groupByStep: false,
        },
      },
    };
    const out = service.resolveProcessors([mapped] as Processor[], {
      values: {},
    });
    expect(out).toEqual([mapped]);
  });

  // Mirrors the get-a-primary-school-textbook-grant processor batch:
  // an applicant confirmation email plus a school email routed by the
  // `school-details.child-school` value via the `schoolEmail` op. See issue #1213.
  const textbookGrantProcessors: Processor[] = [
    {
      type: "email",
      config: {
        label: "Applicant Email",
        subject: "Your textbook grant application has been received",
        recipientField: "applicant-details.applicant-email",
      },
    },
    {
      type: "email",
      config: {
        label: "School Email",
        subject: "A textbook grant application has been received",
        recipientField: {
          schoolEmail: { var: "values.school-details.child-school" },
        } as unknown as string,
      },
    },
  ];

  it("routes the school email to the mapped address for a selected school (whole batch resolves)", () => {
    const out = service.resolveProcessors(textbookGrantProcessors, {
      values: {
        "school-details": { "child-school": "st-george-primary" },
      },
    });

    expect(out).toEqual([
      {
        type: "email",
        config: {
          label: "Applicant Email",
          subject: "Your textbook grant application has been received",
          // A plain "stepId.fieldId" reference is NOT a JSONLogic rule, so it
          // passes through unchanged here — the email processor resolves it to
          // the applicant's address downstream.
          recipientField: "applicant-details.applicant-email",
        },
      },
      {
        type: "email",
        config: {
          label: "School Email",
          subject: "A textbook grant application has been received",
          // The schoolEmail rule resolves to a literal address at this stage.
          recipientField: "StGeorgePrimary@mes.gov.bb",
        },
      },
    ]);
  });

  it("falls back to a valid address for a forged/unmapped school (batch does not throw, applicant email survives)", () => {
    const out = service.resolveProcessors(textbookGrantProcessors, {
      values: {
        "school-details": { "child-school": "not-a-real-school" },
      },
    });

    // The applicant processor still resolves (its reference passes through)...
    expect(out[0].config).toEqual({
      label: "Applicant Email",
      subject: "Your textbook grant application has been received",
      recipientField: "applicant-details.applicant-email",
    });
    // ...and the school email resolves to a non-empty fallback address rather
    // than an empty string (which would fail the resolved schema and drop the
    // entire batch, including the applicant confirmation).
    expect(out[1].config).toEqual({
      label: "School Email",
      subject: "A textbook grant application has been received",
      recipientField: "testing@govtech.bb",
    });
  });

  it("throws when a resolved config violates the resolved schema (e.g. amount is not a number)", () => {
    const processors: Processor[] = [
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "civil-registry",
          paymentCode: "BIRTH-CERT",
          // Rule resolves to "not-a-number" — should fail post-resolution validation
          amount: { var: "values.amount" } as unknown as number,
          description: "fee",
          customerEmailPath: "personal.email",
          customerNamePath: "personal.name",
        },
      },
    ];

    expect(() =>
      service.resolveProcessors(processors, {
        values: { amount: "not-a-number" },
      }),
    ).toThrow(/post-resolution validation/);
  });

  describe("resolveProcessorsV2", () => {
    const answers: Record<string, string> = {
      name: "Jane",
      email: "jane@example.com",
      code: "CODE-A",
    };
    const context: ExpressionContext = {
      answer: (id) => answers[id] ?? Missing,
      value: (id) => (id === "fee" ? 10 : Missing),
    };
    const resolve = (processors: { type: string; config: object }[]) =>
      service.resolveProcessorsV2(processors, context);
    const webhook = (auth: Record<string, unknown>) => ({
      type: "webhook",
      config: { endpoint: { env: "FORM_WEBHOOK_MDA_URL" }, auth },
    });

    it("keeps v2 processors v1's schema would refuse", () => {
      const processors = [
        webhook({ scheme: "hmac", secretEnv: "FORM_WEBHOOK_SIGNING" }),
        {
          type: "cams",
          config: {
            programmeCode: "P",
            applicant: { name: ["n"], email: "e", phone: "p" },
          },
        },
      ];
      expect(service.resolveProcessorsV2(processors, context)).toEqual(
        processors,
      );
    });

    it("refuses an API key that isn't its endpoint's (#208)", () => {
      const [result] = service.resolveProcessorsV2(
        [
          webhook({
            scheme: "apiKey",
            header: "X-API-Key",
            secretEnv: "FORM_WEBHOOK_OTHER_KEY",
          }),
        ],
        context,
      );
      expect(result).toBeInstanceOf(Error);
      expect((result as Error).message).toMatch(
        /Processor\[0\] \(webhook\).*secretEnv must be FORM_WEBHOOK_MDA_KEY/,
      );
    });

    // #218
    it("evaluates every expression field, leaving a bare answer recipient for the email handler", () => {
      const email = (config: Record<string, unknown>) => ({
        type: "email",
        config,
      });
      expect(
        service.resolveProcessorsV2(
          [
            {
              type: "webhook",
              config: {
                endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
                headers: { "X-Name": { answer: "name" } },
              },
            },
            {
              type: "payment",
              config: {
                provider: "ezpay",
                department: "test-department",
                paymentCode: { answer: "code" },
                amount: { value: "fee" },
                description: { answer: "name" },
                customerEmail: { answer: "email" },
                customerName: { answer: "name" },
              },
            },
            email({
              recipient: { answer: "email" },
              subject: { answer: "name" },
            }),
            email({ recipient: { contact: "email" } }),
          ],
          context,
        ),
      ).toEqual([
        {
          type: "webhook",
          config: {
            endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
            headers: { "X-Name": "Jane" },
          },
        },
        {
          type: "payment",
          config: {
            provider: "ezpay",
            department: "test-department",
            paymentCode: "CODE-A",
            amount: 10,
            description: "Jane",
            customerEmail: "jane@example.com",
            customerName: "Jane",
          },
        },
        email({ recipient: { answer: "email" }, subject: "Jane" }),
        email({ recipient: { contact: "email" } }),
      ]);
    });

    it.each([
      ["a missing answer", { amount: { answer: "absent" } }],
      ["a value of the wrong type", { amount: { answer: "name" } }],
      ["an empty text", { description: { op: "concat", args: [] } }],
    ])("fails %s at its own index alone", (_, change) => {
      const payment = {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "test-department",
          paymentCode: "CODE",
          amount: 5,
          description: "Fee",
          customerEmail: "jane@example.com",
          customerName: "Jane",
        },
      };
      const fixed = { type: "email", config: { recipient: "a@example.com" } };
      const [failed, kept] = resolve([
        { ...payment, config: { ...payment.config, ...change } },
        fixed,
      ]);
      expect(failed).toBeInstanceOf(Error);
      expect((failed as Error).message).toMatch(/^Processor\[0\] \(payment\)/);
      expect(kept).toEqual(fixed);
    });

    // #247: the textbook grant's school email, a lookup keyed by an answer.
    // An answer-derived one is refused when the definition loads (#240), and
    // again by the listener, which has the definition.
    describe("an expression recipient", () => {
      const SUBJECT = "A textbook grant application has been received";
      const ENTRIES = Object.entries(SCHOOL_EMAILS).map(([key, value]) => ({
        key,
        value,
      }));
      const lookup = (entries = ENTRIES) => ({
        type: "email",
        config: {
          recipient: {
            op: "lookup",
            args: [{ answer: "child-school" }],
            entries,
            fallback: SCHOOL_EMAIL_FALLBACK,
          },
          subject: SUBJECT,
        },
      });
      const at = (school: unknown, value: unknown = Missing) => ({
        answer: (id: string) => (id === "child-school" ? school : Missing),
        value: (id: string) => (id === "inbox" ? value : Missing),
      });
      const sent = (recipient: string) => ({
        type: "email",
        config: { recipient, subject: SUBJECT },
      });

      it.each(ENTRIES)("sends $key's email to $value", ({ key, value }) => {
        expect(
          service.resolveProcessorsV2([lookup()], at(key) as ExpressionContext),
        ).toEqual([sent(value)]);
      });

      it("sends a school the lookup lacks to its fallback", () => {
        expect(
          service.resolveProcessorsV2(
            [lookup()],
            at("not-listed") as ExpressionContext,
          ),
        ).toEqual([sent(SCHOOL_EMAIL_FALLBACK)]);
      });

      it("sends to a calculated value", () => {
        const calculated = {
          type: "email",
          config: { recipient: { value: "inbox" }, subject: SUBJECT },
        };
        expect(
          service.resolveProcessorsV2(
            [calculated],
            at(Missing, "unit@mes.gov.bb") as ExpressionContext,
          ),
        ).toEqual([sent("unit@mes.gov.bb")]);
      });

      it.each([
        ["a missing school", lookup(), at(Missing)],
        ["an invalid school", lookup(), at(Invalid)],
        [
          "a picked value that isn't an email address",
          lookup([{ key: "x", value: "BayPrimary" }]),
          at("x"),
        ],
        [
          "two addresses",
          lookup([{ key: "x", value: "a@mes.gov.bb, b@mes.gov.bb" }]),
          at("x"),
        ],
        [
          "a number",
          { type: "email", config: { recipient: { value: "inbox" } } },
          at(Missing, 10),
        ],
      ])("fails %s at its own index alone, naming no value", (_, p, ctx) => {
        const fixed = { type: "email", config: { recipient: "a@example.com" } };
        const [kept, failed] = service.resolveProcessorsV2(
          [fixed, p],
          ctx as ExpressionContext,
        );
        expect(kept).toEqual(fixed);
        expect(failed).toBeInstanceOf(Error);
        expect((failed as Error).message).toBe(
          "Processor[1] (email) failed post-resolution validation: config.recipient doesn't resolve to one email address",
        );
      });

      it("leaves the receipt, the MDA inbox and the contact to the handler", () => {
        const kinds = [
          { answer: "child-school" },
          { context: "departmentEmail" },
          { contact: "email" },
        ].map((recipient) => ({ type: "email", config: { recipient } }));
        expect(
          service.resolveProcessorsV2(kinds, at("x") as ExpressionContext),
        ).toEqual(kinds);
      });
    });

    it("never puts an answer in a failure's message", () => {
      const [result] = resolve([
        {
          type: "payment",
          config: {
            provider: "ezpay",
            department: "test-department",
            paymentCode: "CODE",
            amount: { answer: "name" },
            description: "Fee",
            customerEmail: "jane@example.com",
            customerName: "Someone",
          },
        },
      ]);
      expect((result as Error).message).toMatch(/config\.amount/);
      expect((result as Error).message).not.toContain("Jane");
    });

    // #239, the owner's decision on #218: a blank subject, such as an
    // optional answer left empty, sends with the handler's default subject.
    it.each([
      ["a Missing", { answer: "absent" }],
      ["an empty", { op: "concat", args: [] }],
      ["a whitespace-only", { op: "concat", args: [" ", "\t"] }],
    ])(
      "drops %s subject, so the email sends with the default",
      (_, subject) => {
        const [result] = resolve([
          { type: "email", config: { recipient: "a@example.com", subject } },
        ]);
        expect(result).toEqual({
          type: "email",
          config: { recipient: "a@example.com" },
        });
      },
    );

    // Only an expression falls back: v1 sends a literal as typed.
    it("sends a whitespace-only literal subject as typed", () => {
      const email = {
        type: "email",
        config: { recipient: "a@example.com", subject: "   " },
      };
      expect(resolve([email])).toEqual([email]);
    });

    it("keeps a subject that evaluates to text, as it is", () => {
      const [result] = resolve([
        {
          type: "email",
          config: {
            recipient: "a@example.com",
            subject: { op: "concat", args: [" From ", { answer: "name" }] },
          },
        },
      ]);
      expect(result).toEqual({
        type: "email",
        config: { recipient: "a@example.com", subject: " From Jane" },
      });
    });

    it.each([
      ["Invalid", { answer: "invalid" }],
      ["not text", { value: "fee" }],
    ])("still fails an email whose subject is %s", (_, subject) => {
      const email = {
        type: "email",
        config: { recipient: "a@example.com", subject },
      };
      const [result] = service.resolveProcessorsV2([email], {
        ...context,
        answer: (id) => (id === "invalid" ? Invalid : context.answer(id)),
      });
      expect(result).toBeInstanceOf(Error);
      expect((result as Error).message).toMatch(
        /^Processor\[0\] \(email\).*config\.subject/,
      );
    });

    it("sends a coalesce's fallback for a missing answer", () => {
      const [result] = resolve([
        {
          type: "email",
          config: {
            recipient: "a@example.com",
            subject: {
              op: "coalesce",
              args: [{ answer: "absent" }, "Default"],
            },
          },
        },
      ]);
      expect(result).toEqual({
        type: "email",
        config: { recipient: "a@example.com", subject: "Default" },
      });
    });

    // HTTP's header-value rule: the client would strip or drop anything but
    // tab, visible ASCII and 0x80-0xFF.
    it.each([
      "a\r\nX-Injected: 1",
      "trail\n",
      "a\rb",
      "a\u0000b",
      "a\u000bb",
      "a\u001bb",
      "a\u007fb",
      "Ā",
      "Łukasz",
      "日本",
    ])(
      "fails a header that can't carry its evaluated value (%j), naming no value",
      (header) => {
        const [result] = service.resolveProcessorsV2(
          [
            {
              type: "webhook",
              config: {
                endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
                headers: { "X-Name": { answer: "name" } },
              },
            } as { type: string },
          ],
          { ...context, answer: () => header },
        );
        expect(result).toBeInstanceOf(Error);
        const { message } = result as Error;
        expect(message).toMatch(/^Processor\[0\] \(webhook\).*X-Name/);
        expect(message).not.toContain(header.trim());
      },
    );

    it.each(["José", "ÿ", "a\tb", " ~"])(
      "keeps a header value HTTP can carry (%j)",
      (header) => {
        const [result] = service.resolveProcessorsV2(
          [
            {
              type: "webhook",
              config: {
                endpoint: { env: "FORM_WEBHOOK_MDA_URL" },
                headers: { "X-Name": { answer: "name" } },
              },
            } as { type: string },
          ],
          { ...context, answer: () => header },
        );
        expect(result).toMatchObject({
          config: { headers: { "X-Name": header } },
        });
      },
    );
  });
});
