import { z } from "zod";
import { referenceSegment } from "../processor.type";
import { expressionSchema } from "./expressions";
import {
  effectiveId,
  effectiveKey,
  idSchema,
  type FormIds,
  type FormIssue,
} from "./ids";
import type { PageRepeat } from "./pages";

/*
 * Processors (#9): what the API does with a submission. They live in the
 * definition, server side only, and are never served to the browser.
 *
 * - webhook: posts the submission to an `endpoint`, never a literal `url`
 *   (owner decision on #170, 10 Dec 2026). A secret in a URL's path, as in
 *   Slack- or Teams-style incoming-webhook links, can't be told apart by
 *   name, so the base URL lives only in environment config.
 * - cams: the CAMS connector. It builds the case payload, and owns its
 *   destination, auth and delivery: the URL and API key are looked up by the
 *   form's MDA contact's ministry key, as today, so its config has none.
 * - payment: an EZPay session. It gates the submission until paid.
 * - email: any number, each to one recipient.
 *
 * Rules for all four:
 * - A value that depends on answers is an expression (#68), most often
 *   `{ answer: id }`. The API evaluates it on submit, then checks the result
 *   against `resolvedProcessorSchema` before the processor runs. A literal
 *   must already be what the value resolves to. A bare `{ answer }` email
 *   recipient stays unresolved, as v1 keeps its path: the email handler
 *   reads it when it sends, so the receipt is still told apart, and a blank
 *   optional email fails only that email.
 * - A field that names a page or question takes its id (#64). The API reads
 *   the answer under its page key and question key (#7), so what a processor
 *   sends is keyed by keys, which equal today's step and field ids.
 * - Each environment's definition holds that environment's values (payment
 *   department, code and amount), so nothing is keyed by environment.
 * - Secrets are named, never stored: `secretEnv` names the env var that holds
 *   one, and `endpoint.env` the one that holds a base URL. Both names start
 *   `FORM_WEBHOOK_`, so ops provision form webhooks' env vars under that
 *   prefix, and a definition can't send the API's own (`DB_PASSWORD`,
 *   `MDA_WEBHOOK_DESTINATIONS`) anywhere. Ops set every webhook's host, and
 *   an `apiKey` goes only to its own endpoint (#208): with `apiKey` auth,
 *   `endpoint.env` must be named `FORM_WEBHOOK_<NAME>_URL` and `secretEnv`
 *   exactly `FORM_WEBHOOK_<NAME>_KEY`. So a definition can't send one
 *   endpoint's key to another endpoint's host, as long as ops provision
 *   each key under its own endpoint's name. An `hmac` `secretEnv` isn't
 *   paired: a signature doesn't send its secret, and a definition could
 *   already sign for a host by naming that host's own endpoint. An
 *   endpoint without `apiKey` auth may have any `FORM_WEBHOOK_` name.
 *   An endpoint's `path` stays on its base URL: it can't start
 *   `//` or hold a `.` or `..` segment (`%2e` included), since the runtime
 *   URL check accepts any public host, not only the base URL's. Other
 *   inline secrets, such as a literal `Authorization` header, are #90's to
 *   reject.
 * - Looked up on submit, never copied into a definition: the MDA's
 *   notification address, the CAMS destination and its key (from the shared
 *   MDA contact list, through the form's `form_config` row), and EZPay's
 *   API key for `department`.
 *
 * An email to a bare `{ answer }` recipient (no scope) is the applicant's
 * receipt. Any other recipient gets the MDA notification, with uploads. This
 * is v1's rule by recipient kind. So no other recipient's value holds an
 * answer, directly or through a calculated value's expression or setValue
 * rules (#240, `validateDefinition`): the applicant would choose who gets
 * every answer and file. A lookup keyed by an answer picks a fixed address.
 *
 * From v1 (`processor.type.ts`; `form_config.config.processors` takes the
 * same schema). Paths become ids, and `dynamic()` values become expressions
 * (#68's table).
 *
 * | v1                                            | v2                                              | Today's behaviour |
 * | --------------------------------------------- | ----------------------------------------------- | ----------------- |
 * | email `recipientField: "step.field"`          | `recipient: { answer: field }`                  | Kept |
 * | a `"step.field"` recipient naming no field on that step (3 recipes, all `preview`) | the form's email question, or no email | Changed by owner decision. Today the receipt fails. Two start sending it; `bssee-form-b-defer-examination` asks no email, so it loses the email (v2-processors.spec.ts) |
 * | `config.mdaEmail`                             | `{ context: "departmentEmail" }` (the canvas's) | Kept |
 * | `contactDetails.email`                        | `{ contact: "email" }` (the canvas's)           | Kept |
 * | a fixed address                               | the address                                     | Kept |
 * | `{ schoolEmail: { var } }`                    | a lookup on the school (#68)                    | Kept |
 * | another json-logic recipient that reads an answer, e.g. `{ var: "values.step.field" }` | none                                            | Refused by owner decision (#240): v1 sends the resolved address the MDA notification, so the applicant chooses who gets it. No recipe has one |
 * | `catchment.mdaEmail`                          | none                                            | No recipe uses it since #3962 |
 * | webhook with `mapping`                        | `cams`                                          | Kept |
 * | `mapping.applicant` paths                     | question ids; `name` always a list              | Kept |
 * | `excludeSteps`, `groupByStep`                 | the same, with step ids                         | Kept. A flat mapping that would send a key twice is rejected (`checkCamsFormData`) |
 * | form-level `catchmentRouting` paths           | the connector's `catchmentRouting` question ids | Kept |
 * | `method`, `signatureHeader`, `timeoutMs`, `headers` on a mapped webhook | none: the connector fixes them | Kept where they are v1's defaults, as in the 13 recipes that set them |
 * | `url`, `endpoint`, `auth` on a mapped webhook | none                                            | Kept: v1 ignores them there |
 * | webhook without `mapping`                     | `webhook`                                       | Kept, except: an auth header named `Content-Type` or `X-Idempotency-Key` (any case, padded or not), which replaces that header in v1 (#221); an auth or custom header named `Host`, `Content-Length`, `Transfer-Encoding` or `Connection` (any case), or a custom one named `Content-Type` or `X-Idempotency-Key`, or a header name that isn't an HTTP token, which v1 sends, overrides or fails on at delivery (#227); and a literal header value HTTP can't carry unchanged, which v1's HTTP client sends altered (#225). None has a v2 form |
 * | webhook `url`                                 | an `endpoint` whose env var holds its base URL  | Kept once ops set the env var per environment (#170) |
 * | both `url` and `endpoint`                     | the `endpoint`                                  | Kept: v1 uses the endpoint |
 * | `endpoint.env`, `secretEnv`                   | the same, named `FORM_WEBHOOK_…`; with `apiKey` auth, `FORM_WEBHOOK_<NAME>_URL` and `FORM_WEBHOOK_<NAME>_KEY` (#208) | Kept once ops rename the env var |
 * | `endpoint.path`                               | the same, if it stays on the base URL           | Kept. A path that replaces the host has no v2 form |
 * | inline `secret` (top level or in `auth`), or credentials in `url` | `auth` with a `secretEnv`, to an `endpoint` | Kept once the secret is in an env var |
 * | `url` as json-logic                           | none: an `endpoint`                             | No recipe uses it, and it skipped the static URL check |
 * | payment `customerEmailPath`, `customerNamePath` | `customerEmail`, `customerName` expressions   | Kept |
 * | payment `dynamic()` code, amount, description | expressions                                     | Kept. #68 has no `if`. An equality if-chain is a lookup on `coalesce(answer, "")`: json-logic falls through to its default on a missing answer, but a lookup of a missing value is missing. A whole-number threshold (an age band) is min/max arithmetic (processors.spec.ts) |
 * | payment `allowDebit`, `allowCredit`           | none                                            | Kept: v1 strips them |
 * | `opencrvs`, `spreadsheet`                     | none: four types                                | No recipe uses them |
 *
 * The recipes are checked against this table (v2-processors.spec.ts), but
 * `form_config` rows can't be seen from the repo. Conversion (#118) checks
 * each environment's rows for the v1 shapes with no v2 form: `opencrvs`,
 * `spreadsheet`, a json-logic `url`, `catchment.mdaEmail`, an
 * `endpoint.path` that leaves its base URL, a mapped webhook with delivery
 * settings or headers other than v1's defaults, a webhook whose auth or
 * custom header name is reserved or isn't an HTTP token (`headerName`), and
 * a literal header value HTTP can't carry (`headerValue`). Generic webhooks' env
 * vars are renamed `FORM_WEBHOOK_…`, inline secrets move into one, and
 * every `url` becomes an `endpoint`. None of the 95 recipes has a generic
 * webhook: their 36 mapped webhooks become `cams`, which has no URL.
 */

/** An env var provisioned for form webhooks: a secret or a base URL. */
const formWebhookEnv = z
  .string()
  .regex(/^FORM_WEBHOOK_[A-Z0-9_]+$/, "Must name a FORM_WEBHOOK_ env var");

/**
 * Headers the API or its HTTP client sets on every webhook, lower-cased. A
 * webhook's auth and custom headers can't take these names. An auth header is
 * sent after them, so it would replace one (#221): a signature in
 * `X-Idempotency-Key` changes on every retry, and the receiver could no longer
 * de-duplicate. An API key in `Host` goes out in cleartext as the TLS server
 * name, and the other three break delivery (#227). Compare a name trimmed and
 * lower-cased, as axios sets it.
 */
export const reservedWebhookHeaders: readonly string[] = [
  "content-type",
  "x-idempotency-key",
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
];

/**
 * A webhook header's name: an HTTP token (RFC 9110), so no spaces, colons or
 * non-ASCII, which Node refuses only at delivery (#227), and not reserved, in
 * any letter case.
 */
const headerName = z
  .string()
  .regex(
    /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/,
    "A header name must be letters, digits or !#$%&'*+-.^_`|~, with no spaces or colons",
  )
  .refine(
    (name) => !reservedWebhookHeaders.includes(name.toLowerCase()),
    "A webhook header can't be Content-Type, X-Idempotency-Key, Host, Content-Length, Transfer-Encoding or Connection: the API sets those",
  );

// An expression whose literal, if it is one, already passes `literal`.
const expression = (literal: z.ZodType, message: string) =>
  expressionSchema.refine(
    (value) => typeof value === "object" || literal.safeParse(value).success,
    message,
  );

const departmentEmail = z.strictObject({
  context: z.literal("departmentEmail"),
});
const contactEmail = z.strictObject({ contact: z.literal("email") });
// The applicant's receipt. Left unresolved until the email is sent.
const answerRecipient = z.strictObject({ answer: idSchema });

const camsConfigSchema = z.strictObject({
  // CAMS-issued, e.g. `TEMP_RESTAURANT_PERMIT`.
  programmeCode: z.string().min(1),
  // The submission reference's first two segments (`MOH-TRP-…`).
  mdaCode: referenceSegment.optional(),
  programmeShortCode: referenceSegment.optional(),
  // Questions lifted into the payload's `applicant` and left out of
  // `form_data`. The name joins its parts with spaces, skipping blanks.
  applicant: z.strictObject({
    name: z.array(idSchema).min(1),
    email: idSchema,
    phone: idSchema,
  }),
  // Steps left out of `form_data` and `sections`.
  excludeSteps: z.array(idSchema).optional(),
  // Keep each step's answers under its key in `form_data`, rather than
  // hoisting them to the top level.
  groupByStep: z.boolean().optional(),
  // Routes the case to the polyclinic serving a place: the programme code
  // becomes `<programmeCode>_<polyclinic>`. The coordinates question holds
  // "lat,lon"; the parish is the fallback.
  catchmentRouting: z
    .strictObject({ coordinates: idSchema, parish: idSchema })
    .optional(),
});

// The four types, over the schemas their answer-dependent values take: an
// expression in a definition, its literal once resolved. `address` is any
// recipient but a bare answer.
const processorSchemas = <
  Text extends z.ZodType,
  Amount extends z.ZodType,
  Address extends z.ZodType,
  Header extends z.ZodType,
>(
  text: Text,
  amount: Amount,
  address: Address,
  header: Header,
) =>
  z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("webhook"),
      config: z
        .strictObject({
          // Refused, so a secret in a URL's path stays in env config (#170).
          url: z
            .never({
              error:
                "A webhook takes an endpoint, never a literal url: name its base URL's FORM_WEBHOOK_ env var",
            })
            .optional(),
          // A base URL from an env var, plus an optional path on it.
          endpoint: z.strictObject({
            env: formWebhookEnv,
            path: z
              .string()
              .regex(
                /^(?!\/\/)[\w\-.~%/?&=+]*$/,
                "path must be a relative path on the endpoint",
              )
              .refine(
                (path) => !/(^|\/)(\.|%2e){1,2}(\/|\?|$)/i.test(path),
                "path must not hold a . or .. segment",
              )
              .optional(),
          }),
          method: z.enum(["POST", "PUT", "PATCH"]).optional(),
          headers: z
            .record(headerName, header, {
              // Say why a name is refused, not only "Invalid key in record".
              error: (issue) =>
                issue.code === "invalid_key"
                  ? issue.issues[0]?.message
                  : undefined,
            })
            .optional(),
          auth: z
            .discriminatedUnion("scheme", [
              z.strictObject({
                scheme: z.literal("hmac"),
                secretEnv: formWebhookEnv,
                signatureHeader: headerName.optional(),
              }),
              z.strictObject({
                scheme: z.literal("apiKey"),
                header: headerName,
                secretEnv: formWebhookEnv,
              }),
              z.strictObject({ scheme: z.literal("none") }),
            ])
            .optional(),
          timeoutMs: z.number().int().positive().max(30_000).optional(),
        })
        // An API key goes only to its own endpoint's host (#208).
        .superRefine(({ endpoint, auth }, ctx) => {
          if (auth?.scheme !== "apiKey") return;
          if (!endpoint.env.endsWith("_URL")) {
            ctx.addIssue({
              code: "custom",
              path: ["endpoint", "env"],
              message:
                "An endpoint that gets an API key is named FORM_WEBHOOK_<NAME>_URL, and its key FORM_WEBHOOK_<NAME>_KEY",
            });
            return;
          }
          const key = `${endpoint.env.slice(0, -"_URL".length)}_KEY`;
          if (auth.secretEnv !== key)
            ctx.addIssue({
              code: "custom",
              path: ["auth", "secretEnv"],
              message: `An API key goes only to its own endpoint: with ${endpoint.env}, secretEnv must be ${key}`,
            });
        }),
    }),
    z.strictObject({ type: z.literal("cams"), config: camsConfigSchema }),
    z.strictObject({
      type: z.literal("payment"),
      config: z.strictObject({
        provider: z.literal("ezpay"),
        // Picks the EZPay API key.
        department: z.string().min(1),
        paymentCode: text,
        amount,
        description: text,
        customerEmail: text,
        customerName: text,
      }),
    }),
    z.strictObject({
      type: z.literal("email"),
      config: z.strictObject({
        recipient: z.union([
          answerRecipient,
          address,
          departmentEmail,
          contactEmail,
        ]),
        subject: text.optional(),
        // Names the email to people editing the form; not sent.
        label: z.string().min(1).optional(),
      }),
    }),
  ]);

const nonEmptyText = z.string().min(1);
const nonNegative = z.number().nonnegative();
/**
 * HTTP's header-value rule: tab, visible ASCII and 0x80-0xFF. The HTTP client
 * strips or drops anything else, such as CR, LF or "Ā", so the value would be
 * sent altered. A literal is checked here (#225), an expression's value when
 * the API resolves it.
 */
const headerValueMessage =
  "A header value must be non-empty, with only tab, visible ASCII or characters up to U+00FF";
const headerValue = nonEmptyText.regex(
  /^[\t\x20-\x7e\x80-\xff]*$/,
  headerValueMessage,
);

export const processorSchema = processorSchemas(
  expression(nonEmptyText, "Must be non-empty text"),
  expression(nonNegative, "Must be a number, 0 or more"),
  expression(z.email(), "A fixed recipient must be an email address").refine(
    (value) => typeof value !== "object" || !("answer" in value),
    "An answer recipient takes no scope",
  ),
  expression(headerValue, headerValueMessage),
);
export type Processor = z.infer<typeof processorSchema>;

/**
 * A form's processors: at most one payment (v1 warns and uses the first) and
 * one CAMS connector (two would post two cases).
 */
export const processorsSchema = z
  .array(processorSchema)
  .refine(
    (processors) =>
      ["payment", "cams"].every(
        (type) => processors.filter((p) => p.type === type).length <= 1,
      ),
    "A form has at most one payment and one CAMS connector",
  );

/**
 * A processor once its expressions are evaluated, before it runs. A bare
 * `{ answer }` recipient is still unresolved.
 */
export const resolvedProcessorSchema = processorSchemas(
  nonEmptyText,
  nonNegative,
  nonEmptyText,
  headerValue,
);
export type ResolvedProcessor = z.infer<typeof resolvedProcessorSchema>;

/**
 * The parts of a form `checkCamsFormData` reads, as `FormIds` takes them,
 * with each repeating step's `repeat` (#86).
 */
export type CamsForm = {
  steps: (FormIds["steps"][number] & { repeat?: PageRepeat })[];
};

/**
 * Reports keys a flat CAMS mapping would send twice, each at the step or
 * question that sends it again. Without `groupByStep`,
 * `form_data` hoists every included step's answers to the top level, beside
 * each repeating step's key, so v1 keeps only the last answer for a key that
 * repeats (#9). Keys may repeat across steps (#64), so this is checked
 * against the form. A question with `submit: false` sends nothing (#84), nor
 * does a ref whose overrides set it (#8).
 */
export function checkCamsFormData(
  form: CamsForm,
  processors: Processor[],
): FormIssue[] {
  const issues: FormIssue[] = [];
  for (const { type, config } of processors) {
    if (type !== "cams" || config.groupByStep) continue;
    const excluded = new Set(config.excludeSteps);
    const { name, email, phone } = config.applicant;
    const lifted = new Set([...name, email, phone]);
    const keys = new Set<string>();
    const add = (key: string, path: PropertyKey[]) => {
      if (keys.has(key))
        issues.push({
          path,
          message: `CAMS form_data would hold "${key}" twice; group it by step or give one question another key`,
        });
      keys.add(key);
    };
    form.steps.forEach((step, i) => {
      if (excluded.has(step.id)) return;
      if (step.repeat) add(effectiveKey(step), ["steps", i]);
      else
        step.elements.forEach((element, j) => {
          if (
            element.type === "question" &&
            element.submit !== false &&
            // ponytail: a ref's overrides only. A component that sets
            // `submit: false` itself would need the registry passed in.
            element.overrides?.submit !== false &&
            !lifted.has(effectiveId(element))
          )
            add(effectiveKey(element), ["steps", i, "elements", j]);
        });
    });
  }
  return issues;
}
