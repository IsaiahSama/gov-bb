import { processorSchema as v1ProcessorSchema } from "../processor.type";
import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

const answer = (id: string): v2.Reference => ({ answer: id });

const cams = {
  programmeCode: "TEMP_RESTAURANT_PERMIT",
  mdaCode: "MOH",
  programmeShortCode: "TRP",
  applicant: {
    name: ["applicant-first-name", "applicant-last-name"],
    email: "applicant-email",
    phone: "applicant-telephone",
  },
  excludeSteps: ["declaration", "check-your-answers"],
  groupByStep: true,
  catchmentRouting: {
    coordinates: "event-address-coordinates",
    parish: "event-parish",
  },
} satisfies Extract<v2.Processor, { type: "cams" }>["config"];

const payment = {
  provider: "ezpay",
  department: "oag-registration",
  paymentCode: "awR2Da5z7K",
  amount: 5,
  description: "Birth certificate copy",
  customerEmail: answer("applicant-email"),
  customerName: answer("applicant-first-name"),
} satisfies Extract<v2.Processor, { type: "payment" }>["config"];

describe("v2 processorSchema", () => {
  it.each<v2.Processor>([
    {
      type: "webhook",
      config: {
        endpoint: { env: "CASE_API_URL", path: "/cases" },
        auth: { scheme: "apiKey", header: "X-API-Key", secretEnv: "CASE_KEY" },
      },
    },
    {
      type: "webhook",
      config: {
        url: "https://hooks.example.com/forms",
        method: "PUT",
        headers: { "X-Form": "nhc", "X-Parish": answer("parish") },
        auth: { scheme: "hmac", secretEnv: "NHC_HMAC_SECRET" },
        timeoutMs: 30_000,
      },
    },
    {
      type: "webhook",
      config: {
        endpoint: { env: "HOOK_URL" },
        auth: {
          scheme: "hmac",
          secretEnv: "HOOK_SECRET",
          signatureHeader: "X-Signature",
        },
      },
    },
    { type: "webhook", config: { url: "https://10things.example.com" } },
    {
      type: "webhook",
      config: { endpoint: { env: "HOOK_URL" }, auth: { scheme: "none" } },
    },
    { type: "cams", config: cams },
    // The 20 flat CAMS forms: no codes, no grouping, no catchment.
    {
      type: "cams",
      config: {
        programmeCode: "YOUTH_ADVANCE",
        applicant: {
          name: ["first-name"],
          email: "email",
          phone: "telephone",
        },
        excludeSteps: ["declaration"],
      },
    },
    { type: "payment", config: payment },
    {
      type: "payment",
      config: {
        ...payment,
        amount: {
          op: "multiply",
          args: [
            {
              op: "lookup",
              args: [answer("nationality")],
              entries: [{ key: "barbadian", value: 10 }],
              fallback: 20,
            },
            answer("number-of-copies"),
          ],
        },
        description: {
          op: "concat",
          args: ["Copies for ", answer("applicant-first-name")],
        },
      },
    },
    {
      type: "email",
      config: {
        recipient: answer("applicant-email"),
        subject: "Your application has been received",
        label: "Applicant Email",
      },
    },
    { type: "email", config: { recipient: { context: "departmentEmail" } } },
    { type: "email", config: { recipient: { contact: "email" } } },
    {
      type: "email",
      config: { recipient: "feedback@govtech.bb", subject: "New response" },
    },
    {
      type: "email",
      config: {
        recipient: {
          op: "lookup",
          args: [answer("child-school")],
          entries: [{ key: "st-gabriels", value: "office@example.invalid" }],
          fallback: "textbooks@example.invalid",
        },
        subject: "A textbook grant application has been received",
        label: "School Email",
      },
    },
  ])("accepts %j", ok(v2.processorSchema));

  const webhook = (config: object) => ({ type: "webhook", config });
  const email = (config: object) => ({ type: "email", config });

  it.each([
    // A webhook names exactly one destination.
    webhook({}),
    webhook({ url: "https://a.example.com", endpoint: { env: "HOOK_URL" } }),
    // The https-only public-host check (#281).
    webhook({ url: "http://hooks.example.com" }),
    webhook({ url: "https://169.254.169.254/latest" }),
    webhook({ url: "https://localhost:8080" }),
    webhook({ url: "https://[::1]/" }),
    // Secrets are named, never stored (#9).
    webhook({ url: "https://a.example.com", secret: "0123456789abcdef" }),
    webhook({
      url: "https://a.example.com",
      auth: { scheme: "hmac", secret: "0123456789abcdef" },
    }),
    webhook({ url: "https://a.example.com", method: "GET" }),
    webhook({ url: "https://a.example.com", timeoutMs: 30_001 }),
    // The v1 mapped webhook is the cams type now.
    webhook({ url: "https://a.example.com", mapping: cams }),
    // The connector owns its destination, auth and delivery.
    { type: "cams", config: { ...cams, url: "https://a.example.com" } },
    { type: "cams", config: { ...cams, endpoint: { env: "CAMS_URL" } } },
    { type: "cams", config: { ...cams, auth: { scheme: "none" } } },
    { type: "cams", config: { ...cams, timeoutMs: 10_000 } },
    // Questions by form-unique id, never a "step.field" path (#64).
    {
      type: "cams",
      config: {
        ...cams,
        applicant: { ...cams.applicant, email: "applicant.email" },
      },
    },
    {
      type: "cams",
      config: {
        ...cams,
        catchmentRouting: {
          coordinatesField: "event-details.event-address-coordinates",
          parishField: "event-details.event-parish",
        },
      },
    },
    {
      type: "cams",
      config: { ...cams, applicant: { ...cams.applicant, name: [] } },
    },
    { type: "cams", config: { ...cams, mdaCode: "moh" } },
    { type: "cams", config: { ...cams, programmeShortCode: "TRPXX" } },
    { type: "payment", config: { ...payment, provider: "stripe" } },
    // Literals must already be what the value resolves to.
    { type: "payment", config: { ...payment, amount: -1 } },
    { type: "payment", config: { ...payment, amount: "5" } },
    { type: "payment", config: { ...payment, paymentCode: "" } },
    // v1's paths and json-logic don't carry over.
    {
      type: "payment",
      config: { ...payment, customerEmailPath: "applicant-details.email" },
    },
    {
      type: "payment",
      config: { ...payment, amount: { var: "values.fees.amount" } },
    },
    email({ recipient: "applicant-details.applicant-email" }),
    email({ recipient: "config.mdaEmail" }),
    email({ recipientField: "applicant-details.applicant-email" }),
    email({ recipient: { context: "catchmentEmail" } }),
    email({ recipient: { contact: "telephoneNumber" } }),
    email({ recipient: answer("email"), subject: "" }),
    email({ recipient: answer("email"), label: "" }),
    { type: "opencrvs", config: {} },
    { type: "spreadsheet", config: {} },
  ])("rejects %j", bad(v2.processorSchema));
});

describe("v2 processorsSchema", () => {
  const applicantEmail = {
    type: "email",
    config: { recipient: answer("email") },
  } as const;

  it("takes any number of emails and webhooks", () => {
    ok(v2.processorsSchema)([
      applicantEmail,
      applicantEmail,
      { type: "webhook", config: { endpoint: { env: "A" } } },
      { type: "webhook", config: { endpoint: { env: "B" } } },
      { type: "cams", config: cams },
      { type: "payment", config: payment },
    ]);
  });

  it.each(["cams", "payment"] as const)("allows one %s at most", (type) => {
    const one = { type, config: type === "cams" ? cams : payment };
    bad(v2.processorsSchema)([one, applicantEmail, one]);
  });
});

describe("v2 resolvedProcessorSchema", () => {
  it.each<v2.ResolvedProcessor>([
    {
      type: "payment",
      config: { ...payment, customerEmail: "a@b.example", customerName: "Ann" },
    },
    { type: "email", config: { recipient: "a@b.example", subject: "Hi" } },
    { type: "email", config: { recipient: { context: "departmentEmail" } } },
    {
      type: "webhook",
      config: { endpoint: { env: "A" }, headers: { "X-Parish": "st-michael" } },
    },
    { type: "cams", config: cams },
  ])("accepts %j", ok(v2.resolvedProcessorSchema));

  it.each([
    // What an expression can evaluate to that a processor can't use.
    { type: "payment", config: { ...payment, amount: "10" } },
    { type: "payment", config: { ...payment, amount: -10 } },
    { type: "payment", config: { ...payment, customerName: "" } },
    { type: "email", config: { recipient: answer("email") } },
    { type: "email", config: { recipient: "a@b.example", subject: 5 } },
    {
      type: "webhook",
      config: { endpoint: { env: "A" }, headers: { "X-Parish": answer("p") } },
    },
  ])("rejects %j", bad(v2.resolvedProcessorSchema));
});

describe("v2 checkCamsFormData", () => {
  type Form = Parameters<typeof v2.checkCamsFormData>[0];
  const q = (id: string, key?: string) => ({ type: "question", id, key });
  const flat = { ...cams, groupByStep: false, excludeSteps: ["declaration"] };
  const check = (form: Form, config: object = flat) =>
    v2.checkCamsFormData(form, [
      { type: "email", config: { recipient: answer("applicant-email") } },
      { type: "cams", config: config as typeof cams },
    ]);
  const applicant = {
    id: "applicant",
    elements: [
      q("applicant-first-name"),
      q("applicant-last-name"),
      q("applicant-email"),
      q("applicant-telephone"),
      q("parish"),
    ],
  };

  it("passes a flat mapping whose sent keys are unique", () => {
    expect(
      check({
        steps: [
          applicant,
          { id: "event", elements: [q("event-parish"), q("intro", "notes")] },
          // Shares a key with a question lifted into `applicant`, which
          // form_data leaves out.
          { id: "contact", elements: [q("contact-email", "applicant-email")] },
        ],
      }),
    ).toEqual([]);
  });

  // #9: v1's flat mode keeps only the last answer when keys repeat.
  it("rejects a flat mapping that would send one key twice", () => {
    expect(
      check({
        steps: [
          applicant,
          { id: "business", elements: [q("business-parish", "parish")] },
        ],
      }),
    ).toEqual([
      'CAMS form_data would hold "parish" twice; group it by step or give one question another key',
    ]);
  });

  it("checks a repeating page's key against the hoisted keys", () => {
    expect(
      check({
        steps: [
          applicant,
          {
            id: "children",
            repeat: {},
            elements: [q("child-parish", "parish")],
          },
          { id: "more", elements: [q("children")] },
        ],
      }),
    ).toEqual([
      'CAMS form_data would hold "children" twice; group it by step or give one question another key',
    ]);
  });

  it("skips excluded steps, content and grouped mappings", () => {
    const steps = [
      applicant,
      {
        id: "declaration",
        elements: [q("declaration-parish", "parish")],
      },
      {
        id: "notes",
        elements: [{ type: "content", id: "parish-note", key: "parish" }],
      },
    ];
    expect(check({ steps })).toEqual([]);
    expect(
      check(
        {
          steps: [
            ...steps,
            { id: "work", elements: [q("work-parish", "parish")] },
          ],
        },
        { ...flat, groupByStep: true },
      ),
    ).toEqual([]);
  });

  it("checks nothing on a form with no CAMS connector", () => {
    expect(v2.checkCamsFormData({ steps: [applicant, applicant] }, [])).toEqual(
      [],
    );
  });
});

// One row per v1 processor shape: the recipes' and `form_config`'s
// (`formConfigBlobSchema` takes the same `processorSchema`). Each v1 config
// parses with v1's schema and its v2 form with v2's, as processors.ts's table
// converts them. The 95 recipes are converted in apps/api
// (v2-processors.spec.ts).
describe("v1 processors convert to v2 processors", () => {
  it.each<[string, unknown, v2.Processor]>([
    [
      "an applicant email",
      {
        type: "email",
        config: {
          recipientField: "applicant-details.applicant-email",
          subject: "Your application has been received",
          label: "Applicant Email",
        },
      },
      {
        type: "email",
        config: {
          recipient: answer("applicant-email"),
          subject: "Your application has been received",
          label: "Applicant Email",
        },
      },
    ],
    [
      "config.mdaEmail",
      { type: "email", config: { recipientField: "config.mdaEmail" } },
      { type: "email", config: { recipient: { context: "departmentEmail" } } },
    ],
    [
      "contactDetails.email",
      { type: "email", config: { recipientField: "contactDetails.email" } },
      { type: "email", config: { recipient: { contact: "email" } } },
    ],
    [
      "a fixed address",
      { type: "email", config: { recipientField: "feedback@govtech.bb" } },
      { type: "email", config: { recipient: "feedback@govtech.bb" } },
    ],
    [
      "the school email (C8)",
      {
        type: "email",
        config: {
          recipientField: {
            schoolEmail: { var: "values.school-details.child-school" },
          },
        },
      },
      {
        type: "email",
        config: {
          recipient: {
            op: "lookup",
            args: [answer("child-school")],
            entries: [{ key: "st-gabriels", value: "office@example.invalid" }],
            fallback: "testing@govtech.bb",
          },
        },
      },
    ],
    [
      "a mapped webhook, with catchment routing from the recipe",
      {
        type: "webhook",
        config: {
          method: "POST",
          signatureHeader: "X-Webhook-Signature",
          timeoutMs: 10_000,
          mapping: {
            programmeCode: "TEMP_RESTAURANT_PERMIT",
            mdaCode: "MOH",
            programmeShortCode: "TRP",
            applicant: {
              name: [
                "applicant-details.applicant-first-name",
                "applicant-details.applicant-last-name",
              ],
              email: "applicant-details.applicant-email",
              phone: "applicant-details.applicant-telephone",
            },
            excludeSteps: ["declaration", "check-your-answers"],
            groupByStep: true,
          },
        },
      },
      { type: "cams", config: cams },
    ],
    [
      "a generic webhook with a legacy inline secret",
      {
        type: "webhook",
        config: {
          url: "https://hooks.example.com/forms",
          secret: "0123456789abcdef",
          signatureHeader: "X-Sig",
          headers: { "X-Name": { var: "values.applicant.name" } },
        },
      },
      {
        type: "webhook",
        config: {
          url: "https://hooks.example.com/forms",
          auth: {
            scheme: "hmac",
            secretEnv: "HOOKS_HMAC_SECRET",
            signatureHeader: "X-Sig",
          },
          headers: { "X-Name": answer("name") },
        },
      },
    ],
    [
      "a generic webhook with an env endpoint and API key",
      {
        type: "webhook",
        config: {
          endpoint: { env: "CASE_API_URL", path: "cases" },
          method: "PATCH",
          timeoutMs: 5_000,
          auth: { scheme: "apiKey", header: "X-Key", secretEnv: "CASE_KEY" },
        },
      },
      {
        type: "webhook",
        config: {
          endpoint: { env: "CASE_API_URL", path: "cases" },
          method: "PATCH",
          timeoutMs: 5_000,
          auth: { scheme: "apiKey", header: "X-Key", secretEnv: "CASE_KEY" },
        },
      },
    ],
    [
      "a form_config payment, fixed amount (allowDebit and allowCredit are stripped by v1 too)",
      {
        type: "payment",
        config: {
          amount: 5,
          provider: "ezpay",
          allowDebit: true,
          department: "oag-registration",
          allowCredit: true,
          description: "Birth certificate copy",
          paymentCode: "awR2Da5z7K",
          customerNamePath: "applicant-details.applicant-first-name",
          customerEmailPath: "applicant-details.applicant-email",
        },
      },
      { type: "payment", config: payment },
    ],
    [
      "a form_config payment, amount by answer × quantity (the old builder's if-chain)",
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "oag-registration",
          paymentCode: "awR2Da5z7K",
          description: "Marriage certificate copy",
          customerNamePath: "applicant-details.applicant-first-name",
          customerEmailPath: "applicant-details.applicant-email",
          amount: {
            "*": [
              {
                if: [
                  {
                    "==": [
                      { var: "values.applicant-details.nationality" },
                      "barbadian",
                    ],
                  },
                  10,
                  20,
                ],
              },
              { var: "values.order.number-of-copies" },
            ],
          },
        },
      },
      {
        type: "payment",
        config: {
          ...payment,
          description: "Marriage certificate copy",
          amount: {
            op: "multiply",
            args: [
              {
                op: "lookup",
                args: [answer("nationality")],
                entries: [{ key: "barbadian", value: 10 }],
                fallback: 20,
              },
              answer("number-of-copies"),
            ],
          },
        },
      },
    ],
    [
      // if (age < 18) 5 else 10. #68 has no conditional op: a whole-number
      // threshold is 5 + 5 × min(1, max(0, age − 17)).
      "a form_config payment, amount by age band",
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "default",
          paymentCode: "awR2Da5z7K",
          description: "Camp fee",
          customerNamePath: "applicant.name",
          customerEmailPath: "applicant.email",
          amount: {
            if: [
              { "<": [{ age: [{ var: "values.child.date-of-birth" }] }, 18] },
              5,
              10,
            ],
          },
        },
      },
      {
        type: "payment",
        config: {
          provider: "ezpay",
          department: "default",
          paymentCode: "awR2Da5z7K",
          description: "Camp fee",
          customerName: answer("name"),
          customerEmail: answer("email"),
          amount: {
            op: "add",
            args: [
              5,
              {
                op: "multiply",
                args: [
                  5,
                  {
                    op: "min",
                    args: [
                      1,
                      {
                        op: "max",
                        args: [
                          0,
                          {
                            op: "subtract",
                            args: [
                              {
                                op: "wholeYearsBetween",
                                args: [
                                  answer("date-of-birth"),
                                  { context: "today" },
                                ],
                              },
                              17,
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    ],
  ])("%s", (_, v1, v2Processor) => {
    ok(v1ProcessorSchema)(v1);
    ok(v2.processorSchema)(v2Processor);
  });
});
