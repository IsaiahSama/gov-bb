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
        endpoint: { env: "FORM_WEBHOOK_CASE_API_URL", path: "/cases" },
        auth: {
          scheme: "apiKey",
          header: "X-API-Key",
          secretEnv: "FORM_WEBHOOK_CASE_API_KEY",
        },
      },
    },
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_NHC_URL", path: "v2/cases?tenant=nhc" },
      },
    },
    // Dots inside a segment are not dot segments.
    {
      type: "webhook",
      config: {
        endpoint: {
          env: "FORM_WEBHOOK_NHC_URL",
          path: "/api/v1.2/cases..json",
        },
      },
    },
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_NHC_URL", path: "forms" },
        method: "PUT",
        headers: { "X-Form": "nhc", "X-Parish": answer("parish") },
        auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_NHC_HMAC" },
        timeoutMs: 30_000,
      },
    },
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_URL" },
        auth: {
          scheme: "hmac",
          secretEnv: "FORM_WEBHOOK_SECRET",
          signatureHeader: "X-Signature",
        },
      },
    },
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_URL" },
        auth: { scheme: "none" },
      },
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
      config: { recipient: { op: "toText", args: [answer("school-email")] } },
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

  const endpoint = { env: "FORM_WEBHOOK_URL" };

  // #170: a secret in a URL's path would be stored in the definition.
  it("refuses a literal url, at the url", () => {
    const { error } = v2.processorSchema.safeParse(
      webhook({ url: "https://hooks.example.com/services/T0/B0/X", endpoint }),
    );
    expect(error?.issues).toEqual([
      expect.objectContaining({
        path: ["config", "url"],
        message:
          "A webhook takes an endpoint, never a literal url: name its base URL's FORM_WEBHOOK_ env var",
      }),
    ]);
  });

  // #208: an API key goes only to the host its own endpoint names, so one
  // MDA's endpoint can't collect another's key.
  const apiKey = (env: string, secretEnv: string) =>
    webhook({
      endpoint: { env },
      auth: { scheme: "apiKey", header: "X-API-Key", secretEnv },
    });

  it("accepts an API key paired with its endpoint", () => {
    ok(v2.processorSchema)(
      apiKey("FORM_WEBHOOK_MDA_A_URL", "FORM_WEBHOOK_MDA_A_KEY"),
    );
  });

  it.each([
    // Another endpoint's key.
    ["FORM_WEBHOOK_MDA_B_KEY"],
    // A name that only starts with the endpoint's stem.
    ["FORM_WEBHOOK_MDA_A_KEY_2"],
    ["FORM_WEBHOOK_MDA_A_SECRET"],
  ])(
    "refuses an API key %s on FORM_WEBHOOK_MDA_A_URL, at its secretEnv",
    (secretEnv) => {
      const { error } = v2.processorSchema.safeParse(
        apiKey("FORM_WEBHOOK_MDA_A_URL", secretEnv),
      );
      expect(error?.issues).toEqual([
        expect.objectContaining({
          path: ["config", "auth", "secretEnv"],
          message:
            "An API key goes only to its own endpoint: with FORM_WEBHOOK_MDA_A_URL, secretEnv must be FORM_WEBHOOK_MDA_A_KEY",
        }),
      ]);
    },
  );

  it("refuses an API key on an endpoint whose name doesn't end _URL, at its env", () => {
    const { error } = v2.processorSchema.safeParse(
      apiKey("FORM_WEBHOOK_MDA_A", "FORM_WEBHOOK_MDA_A_KEY"),
    );
    expect(error?.issues).toEqual([
      expect.objectContaining({
        path: ["config", "endpoint", "env"],
        message:
          "An endpoint that gets an API key is named FORM_WEBHOOK_<NAME>_URL, and its key FORM_WEBHOOK_<NAME>_KEY",
      }),
    ]);
  });

  // A signature doesn't send its secret, so hmac isn't paired.
  it("accepts an hmac secret not named after its endpoint", () => {
    ok(v2.processorSchema)(
      webhook({
        endpoint: { env: "FORM_WEBHOOK_MDA_A_URL" },
        auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_MDA_B_HMAC" },
      }),
    );
  });

  it.each([
    // A webhook names its destination by env var (#170).
    webhook({}),
    webhook({ url: "https://a.example.com" }),
    // An endpoint skips the runtime URL check, so its path stays on its base.
    ...[
      "https://169.254.169.254/latest/meta-data/",
      "http://10.0.0.5:8080/admin",
      "//169.254.169.254/x",
      "\t//169.254.169.254/x",
      " //169.254.169.254/x",
      "\\\\169.254.169.254\\x",
      // Dot segments climb the base path; WHATWG reads %2e as ".".
      "..",
      "../x",
      "x/../y",
      "%2e%2e/x",
      ".%2E/x",
      ".",
      // A query also ends a segment.
      "..?x=1",
      "%2e%2E?x",
    ].map((path) => webhook({ endpoint: { env: "FORM_WEBHOOK_URL", path } })),
    // Secrets are named, never stored (#9).
    webhook({ endpoint, secret: "tooshort" }),
    webhook({ endpoint, auth: { scheme: "hmac", secret: "tooshort" } }),
    // A definition reaches only the env vars provisioned for form webhooks.
    webhook({ endpoint: { env: "SLACK_ALERTS_WEBHOOK_URL" } }),
    webhook({ endpoint: { env: "form_webhook_url" } }),
    webhook({
      endpoint: { env: "FORM_WEBHOOK_URL" },
      auth: { scheme: "apiKey", header: "X-K", secretEnv: "DB_PASSWORD" },
    }),
    webhook({
      endpoint,
      auth: { scheme: "hmac", secretEnv: "MDA_WEBHOOK_DESTINATIONS" },
    }),
    webhook({ endpoint, method: "GET" }),
    webhook({ endpoint, timeoutMs: 30_001 }),
    // The v1 mapped webhook is the cams type now.
    webhook({ endpoint, mapping: cams }),
    // The connector owns its destination, auth and delivery.
    { type: "cams", config: { ...cams, url: "https://a.example.com" } },
    {
      type: "cams",
      config: { ...cams, endpoint: { env: "FORM_WEBHOOK_CAMS_URL" } },
    },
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
    // A scoped answer isn't bare, so it would get the MDA notification.
    email({ recipient: { answer: "email", scope: "form" } }),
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
      { type: "webhook", config: { endpoint: { env: "FORM_WEBHOOK_A" } } },
      { type: "webhook", config: { endpoint: { env: "FORM_WEBHOOK_B" } } },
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
    // Read when the email is sent, so a blank one fails only this email.
    { type: "email", config: { recipient: { answer: "email" } } },
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_A" },
        headers: { "X-Parish": "st-michael" },
      },
    },
    { type: "cams", config: cams },
  ])("accepts %j", ok(v2.resolvedProcessorSchema));

  it.each([
    // What an expression can evaluate to that a processor can't use.
    { type: "payment", config: { ...payment, amount: "10" } },
    { type: "payment", config: { ...payment, amount: -10 } },
    { type: "payment", config: { ...payment, customerName: "" } },
    {
      type: "email",
      config: { recipient: { answer: "email", scope: "form" } },
    },
    { type: "email", config: { recipient: "a@b.example", subject: 5 } },
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_A" },
        headers: { "X-Parish": answer("p") },
      },
    },
  ])("rejects %j", bad(v2.resolvedProcessorSchema));

  // A webhook header's name, in the three places a definition sets one.
  describe("a webhook header name", () => {
    const webhook = (config: object) => ({
      type: "webhook",
      config: { endpoint: { env: "FORM_WEBHOOK_A_URL" }, ...config },
    });
    const places: [string, (name: string) => object, PropertyKey[]][] = [
      [
        "an hmac signatureHeader",
        (name) => ({
          auth: {
            scheme: "hmac",
            secretEnv: "FORM_WEBHOOK_A_SECRET",
            signatureHeader: name,
          },
        }),
        ["auth", "signatureHeader"],
      ],
      [
        "an apiKey header",
        (name) => ({
          auth: {
            scheme: "apiKey",
            header: name,
            secretEnv: "FORM_WEBHOOK_A_KEY",
          },
        }),
        ["auth", "header"],
      ],
      [
        "a custom header",
        (name) => ({ headers: { [name]: "x" } }),
        ["headers"],
      ],
    ];
    // Authors get the same error from the definition's schema.
    const schemas = [v2.resolvedProcessorSchema, v2.processorSchema];
    const refused = (name: string, message: string) => {
      for (const [, config, path] of places)
        for (const schema of schemas)
          expect(schema.safeParse(webhook(config(name))).error?.issues).toEqual(
            [
              expect.objectContaining({
                path: [
                  "config",
                  ...path,
                  ...(path[0] === "headers" ? [name] : []),
                ],
                message,
              }),
            ],
          );
    };

    // An auth header is sent after the reserved ones, so it would replace
    // them: a signature in X-Idempotency-Key changes on every retry (#221).
    // An API key in Host goes out in cleartext as the TLS server name, and
    // the other three break delivery (#227). A custom header with one of
    // these names is refused too, not dropped unseen at dispatch.
    it.each([
      "Content-Type",
      "X-Idempotency-Key",
      "x-IDEMPOTENCY-key",
      "Host",
      "host",
      "HOST",
      "Content-Length",
      "content-length",
      "CONTENT-LENGTH",
      "Transfer-Encoding",
      "transfer-encoding",
      "TRANSFER-ENCODING",
      "Connection",
      "connection",
      "CONNECTION",
    ])("is refused if it is %j, a header the API sets", (name) =>
      refused(
        name,
        "A webhook header can't be Content-Type, X-Idempotency-Key, Host, Content-Length, Transfer-Encoding or Connection: the API sets those",
      ),
    );

    // Not an HTTP token, so Node refuses it at delivery (#227). axios trims a
    // name, so a padded reserved one (#221) would still replace it: the token
    // rule refuses the padding.
    it.each([
      "X-Idempotency-Key ",
      " Content-Type",
      "x-idempotency-key\t",
      " Host",
      "X Sig",
      "X-Sig:",
      "X:Sig",
      "X-Clé",
      "X-Sig\r\n",
      "",
    ])("is refused if it is %j, not an HTTP token", (name) =>
      refused(
        name,
        "A header name must be letters, digits or !#$%&'*+-.^_`|~, with no spaces or colons",
      ),
    );

    it.each(["X-Webhook-Signature", "x_tenant.v1~", "!#$%&'*+-.^_`|~09AZaz"])(
      "is accepted if it is %j",
      (name) => {
        for (const [, config] of places)
          for (const schema of schemas) ok(schema)(webhook(config(name)));
      },
    );
  });

  // HTTP's header-value rule: the client strips or drops anything but tab,
  // visible ASCII and 0x80-0xFF, so a literal outside it is refused when the
  // definition is saved, not on every submission (#225).
  describe("a webhook header value", () => {
    const webhook = (value: unknown) => ({
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_A" },
        headers: { "X-Name": value },
      },
    });
    const schemas = [v2.processorSchema, v2.resolvedProcessorSchema];

    it.each(["a\rb", "a\u000bb", "Ā", "a\nb", "a\u001fb", "a\u007fb", ""])(
      "is refused if it is %j",
      (value) => {
        for (const schema of schemas)
          expect(schema.safeParse(webhook(value)).error?.issues).toEqual([
            expect.objectContaining({
              path: ["config", "headers", "X-Name"],
            }),
          ]);
      },
    );

    it.each(["ÿ", "a\tb", "José", " ~", "\u0080"])(
      "is accepted if it is %j",
      (value) => {
        for (const schema of schemas) ok(schema)(webhook(value));
      },
    );

    // Its value is checked when the API resolves it.
    it("is accepted as an expression in a definition", () =>
      ok(v2.processorSchema)(webhook(answer("name"))));
  });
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
      {
        path: ["steps", 1, "elements", 0],
        message:
          'CAMS form_data would hold "parish" twice; group it by step or give one question another key',
      },
    ]);
  });

  it("checks a repeating page's key against the hoisted keys", () => {
    expect(
      check({
        steps: [
          applicant,
          {
            id: "children",
            repeat: { min: 1, addLabel: "Add a child" },
            elements: [q("child-parish", "parish")],
          },
          { id: "more", elements: [q("children")] },
        ],
      }),
    ).toEqual([
      {
        path: ["steps", 2, "elements", 0],
        message:
          'CAMS form_data would hold "children" twice; group it by step or give one question another key',
      },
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

  it("skips a question that isn't submitted (#84)", () => {
    expect(
      check({
        steps: [
          applicant,
          {
            id: "business",
            elements: [{ ...q("business-parish", "parish"), submit: false }],
          },
        ],
      }),
    ).toEqual([]);
  });

  it("skips a component ref whose overrides don't submit it (#8)", () => {
    const ref = (submit: boolean) => ({
      type: "question",
      ref: "components/parish",
      id: "business-parish",
      key: "parish",
      overrides: { submit },
    });
    const form = (submit: boolean) => ({
      steps: [applicant, { id: "business", elements: [ref(submit)] }],
    });
    expect(check(form(false))).toEqual([]);
    expect(check(form(true))).toHaveLength(1);
  });

  // A ref with no id takes its component's name (#8, #84).
  it("names a component ref by its effective id", () => {
    const ref = { type: "question", ref: "components/parish" };
    expect(
      check({ steps: [applicant, { id: "home", elements: [ref] }] }),
    ).toEqual([
      {
        path: ["steps", 1, "elements", 0],
        message:
          'CAMS form_data would hold "parish" twice; group it by step or give one question another key',
      },
    ]);
    // Lifted into `applicant` by that id, so form_data leaves it out.
    expect(
      check(
        {
          steps: [
            { id: "you", elements: [ref] },
            { id: "home", elements: [q("home-parish", "parish")] },
          ],
        },
        { ...flat, applicant: { ...flat.applicant, phone: "parish" } },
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
      "a generic webhook url with a legacy inline secret: its base URL moves to an env var (#170)",
      {
        type: "webhook",
        config: {
          url: "https://hooks.example.com/forms",
          secret: "x".repeat(16),
          signatureHeader: "X-Sig",
          headers: { "X-Form": "nhc" },
        },
      },
      {
        type: "webhook",
        config: {
          endpoint: { env: "FORM_WEBHOOK_HOOKS_URL", path: "forms" },
          auth: {
            scheme: "hmac",
            secretEnv: "FORM_WEBHOOK_HOOKS_HMAC",
            signatureHeader: "X-Sig",
          },
          headers: { "X-Form": "nhc" },
        },
      },
    ],
    [
      "a generic webhook with an env endpoint and API key, its env vars renamed",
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
          endpoint: { env: "FORM_WEBHOOK_CASE_API_URL", path: "cases" },
          method: "PATCH",
          timeoutMs: 5_000,
          auth: {
            scheme: "apiKey",
            header: "X-Key",
            secretEnv: "FORM_WEBHOOK_CASE_API_KEY",
          },
        },
      },
    ],
    [
      "a generic webhook with both url and endpoint: v1 uses the endpoint",
      {
        type: "webhook",
        config: {
          url: "https://hooks.example.com/forms",
          endpoint: { env: "CASE_API_URL" },
        },
      },
      {
        type: "webhook",
        config: { endpoint: { env: "FORM_WEBHOOK_CASE_API_URL" } },
      },
    ],
    [
      "a json-logic recipient reading an answer: still the MDA notification",
      {
        type: "email",
        config: { recipientField: { var: "values.school.school-email" } },
      },
      {
        type: "email",
        config: { recipient: { op: "toText", args: [answer("school-email")] } },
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
      "a form_config payment, amount by answer × quantity (the old builder's if-chain; coalesce keeps its default for a missing answer)",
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
                args: [{ op: "coalesce", args: [answer("nationality"), ""] }],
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
