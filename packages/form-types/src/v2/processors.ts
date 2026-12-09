import { z } from "zod";
import {
  isSafeExternalHttpsUrl,
  referenceSegment,
  SAFE_URL_ERROR,
} from "../processor.type";
import { expressionSchema } from "./expressions";
import { effectiveKey, idSchema, type FormIds } from "./ids";

/*
 * Processors (#9): what the API does with a submission. They live in the
 * definition, server side only, and are never served to the browser.
 *
 * - webhook: posts the submission to a URL.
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
 *   must already be what the value resolves to.
 * - A field that names a page or question takes its id (#64). The API reads
 *   the answer under its page key and question key (#7), so what a processor
 *   sends is keyed by keys, which equal today's step and field ids.
 * - Each environment's definition holds that environment's values (payment
 *   department, code and amount), so nothing is keyed by environment.
 * - Secrets are named, never stored: `secretEnv` names the env var that holds
 *   one. No field takes a secret's value.
 * - Looked up on submit, never copied into a definition: the MDA's
 *   notification address, the CAMS destination and its key (from the shared
 *   MDA contact list, through the form's `form_config` row), and EZPay's
 *   API key for `department`.
 *
 * An email to a bare `{ answer }` recipient is the applicant's receipt. Any
 * other recipient gets the MDA notification, with uploads. This is v1's rule
 * by recipient kind.
 *
 * From v1 (`processor.type.ts`; `form_config.config.processors` takes the
 * same schema). Paths become ids, and `dynamic()` values become expressions
 * (#68's table).
 *
 * | v1                                            | v2                                              | Today's behaviour |
 * | --------------------------------------------- | ----------------------------------------------- | ----------------- |
 * | email `recipientField: "step.field"`          | `recipient: { answer: field }`                  | Kept |
 * | `config.mdaEmail`                             | `{ context: "departmentEmail" }` (the canvas's) | Kept |
 * | `contactDetails.email`                        | `{ contact: "email" }` (the canvas's)           | Kept |
 * | a fixed address                               | the address                                     | Kept |
 * | `{ schoolEmail: { var } }`                    | a lookup on the school (#68)                    | Kept |
 * | `catchment.mdaEmail`                          | none                                            | Unused: CAMS forms may not use it (#3962), and only they route by catchment |
 * | webhook with `mapping`                        | `cams`                                          | Kept |
 * | `mapping.applicant` paths                     | question ids; `name` always a list              | Kept |
 * | `excludeSteps`, `groupByStep`                 | the same, with step ids                         | Kept. A flat mapping that would send a key twice is rejected (`checkCamsFormData`) |
 * | form-level `catchmentRouting` paths           | the connector's `catchmentRouting` question ids | Kept |
 * | `method`, `signatureHeader`, `timeoutMs` on a mapped webhook | none: the connector fixes them | Kept: the 13 recipes that set them restate the defaults |
 * | webhook without `mapping`                     | `webhook`                                       | Kept |
 * | inline `secret` (top level or in `auth`)      | `auth: { scheme: "hmac", secretEnv }`           | Kept once the secret is in that env var |
 * | `url` as json-logic                           | none: a literal `url` or an `endpoint`          | No recipe uses it, and it skipped the static URL check |
 * | payment `customerEmailPath`, `customerNamePath` | `customerEmail`, `customerName` expressions   | Kept |
 * | payment `dynamic()` code, amount, description | expressions                                     | Kept. #68 has no `if`: an equality if-chain is a lookup, and one on a whole-number threshold (an age band) is min/max arithmetic (processors.spec.ts) |
 * | payment `allowDebit`, `allowCredit`           | none                                            | Kept: v1 strips them |
 * | `opencrvs`, `spreadsheet`                     | none: four types                                | No recipe uses them. Conversion (#118) checks each environment's `form_config` |
 */

/** The name of an env var that holds a secret. */
const secretEnv = z.string().min(1);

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
// expression in a definition, its literal once resolved.
const processorSchemas = <
  Text extends z.ZodType,
  Amount extends z.ZodType,
  Address extends z.ZodType,
>(
  text: Text,
  amount: Amount,
  address: Address,
) =>
  z.discriminatedUnion("type", [
    z.strictObject({
      type: z.literal("webhook"),
      config: z
        .strictObject({
          url: z
            .url()
            .refine(isSafeExternalHttpsUrl, `url ${SAFE_URL_ERROR}`)
            .optional(),
          // A base URL from an env var, plus an optional path.
          endpoint: z
            .strictObject({
              env: z.string().min(1),
              path: z.string().optional(),
            })
            .optional(),
          method: z.enum(["POST", "PUT", "PATCH"]).optional(),
          headers: z.record(z.string().min(1), text).optional(),
          auth: z
            .discriminatedUnion("scheme", [
              z.strictObject({
                scheme: z.literal("hmac"),
                secretEnv,
                signatureHeader: z.string().min(1).optional(),
              }),
              z.strictObject({
                scheme: z.literal("apiKey"),
                header: z.string().min(1),
                secretEnv,
              }),
              z.strictObject({ scheme: z.literal("none") }),
            ])
            .optional(),
          timeoutMs: z.number().int().positive().max(30_000).optional(),
        })
        .refine(
          ({ url, endpoint }) =>
            (url === undefined) !== (endpoint === undefined),
          "A webhook needs a url or an endpoint, not both",
        ),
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
        recipient: z.union([address, departmentEmail, contactEmail]),
        subject: text.optional(),
        // Names the email to people editing the form; not sent.
        label: z.string().min(1).optional(),
      }),
    }),
  ]);

const nonEmptyText = z.string().min(1);
const nonNegative = z.number().nonnegative();

export const processorSchema = processorSchemas(
  expression(nonEmptyText, "Must be non-empty text"),
  expression(nonNegative, "Must be a number, 0 or more"),
  expression(z.email(), "A fixed recipient must be an email address"),
);
export type Processor = z.infer<typeof processorSchema>;

/** A form's processors: at most one payment and one CAMS connector. */
export const processorsSchema = z
  .array(processorSchema)
  .refine(
    (processors) =>
      ["payment", "cams"].every(
        (type) => processors.filter((p) => p.type === type).length <= 1,
      ),
    "A form has at most one payment and one CAMS connector",
  );

/** A processor once its expressions are evaluated, before it runs. */
export const resolvedProcessorSchema = processorSchemas(
  nonEmptyText,
  nonNegative,
  nonEmptyText,
);
export type ResolvedProcessor = z.infer<typeof resolvedProcessorSchema>;

/**
 * The parts of a form `checkCamsFormData` reads, as `FormIds` takes them. A
 * step with a `repeat` repeats (#86 defines it).
 */
export type CamsForm = {
  steps: (FormIds["steps"][number] & { repeat?: object })[];
};

/**
 * Reports keys a flat CAMS mapping would send twice. Without `groupByStep`,
 * `form_data` hoists every included step's answers to the top level, beside
 * each repeating step's key, so v1 keeps only the last answer for a key that
 * repeats (#9). Keys may repeat across steps (#64), so this is checked
 * against the form.
 */
export function checkCamsFormData(
  form: CamsForm,
  processors: Processor[],
): string[] {
  const errors: string[] = [];
  for (const { type, config } of processors) {
    if (type !== "cams" || config.groupByStep) continue;
    const excluded = new Set(config.excludeSteps);
    const { name, email, phone } = config.applicant;
    const lifted = new Set([...name, email, phone]);
    const keys = new Set<string>();
    const add = (key: string) => {
      if (keys.has(key))
        errors.push(
          `CAMS form_data would hold "${key}" twice; group it by step or give one question another key`,
        );
      keys.add(key);
    };
    for (const step of form.steps) {
      if (excluded.has(step.id)) continue;
      if (step.repeat) add(effectiveKey(step));
      else
        for (const element of step.elements)
          if (element.type === "question" && !lifted.has(element.id))
            add(effectiveKey(element));
    }
  }
  return errors;
}
