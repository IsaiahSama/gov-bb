import { z } from "zod";
import type { PublicFormSummary } from "../form-summary.type";
import { calculatedSchema, type Calculated } from "./expressions";
import { checkIdsAndKeys, idSchema } from "./ids";
import { logicSchema, type LogicAction, type LogicRule } from "./logic";
import { pagesSchema, type Page } from "./pages";
import {
  checkCamsFormData,
  processorsSchema,
  type Processor,
} from "./processors";
import { richTextSchema, type RichText } from "./rich-text";

/*
 * The v2 form definition (#88): the one document the engine runs, the API
 * stores and the canvas authors. It nests the other modules: `steps` are
 * #86's pages holding #84's elements, `logic` is #72's, `calculated` #68's
 * and `processors` #9's. Its top level is the canvas's `FormDefinitionV2`
 * (apps/editor_v2/src/forms/formats/native/schema/types.ts) with nested
 * `steps` in place of flat `blocks` (decided on #1) and no
 * `settings.notifications`.
 *
 * - schemaVersion: 2. The API tells v1 from v2 by it (`formSchemaVersion`),
 *   and serves it (#10).
 * - id: the form id, kebab-case like every v2 id. Its value is v1's
 *   `formId`, which URLs, `service_status` rows, analytics and the `forms`
 *   table key on, so conversion keeps it.
 * - title: plain text. description: RichText (#81).
 * - mode: `application` or `calculator`, and the pages agree (`pagesSchema`'s
 *   two orders): only a calculator ends with a result page. The schema holds
 *   both, but the API serves only applications until the forms app renders
 *   result pages (#10).
 * - locale: a BCP 47 tag. Display formats (#81) and dates in messages (#76)
 *   read in it.
 * - timeZone: an IANA zone. `{ context: "today" }` is the date there (#68),
 *   for logic, calculated values and validation (`minAge`, `dateBefore`).
 * - settings.visibility: who can reach the form, as v1's `meta.visibility`:
 *   `public` is served; `preview`, `draft` and `maintenance` only with a
 *   preview token, and `maintenance` is listed as under maintenance.
 * - settings.hiddenAnswers: `retain` or `clear` (#72, logic.ts).
 * - settings.closingDateTime: when applications close, with an explicit
 *   offset, as v1's.
 * - settings.contact: the MDA contact citizens see (the closed page) and
 *   `{ contact: "email" }` sends to (#9). The landing list groups forms by its
 *   title.
 *
 * Checked here, over the whole form: ids and keys (#64's `checkIdsAndKeys`),
 * the CAMS connector's flat keys (#9's `checkCamsFormData`) and `mode`
 * against the pages. Whether what an id names exists, and suits where it is
 * used, is the validator's (#90).
 *
 * From v1 (`serviceContractRecipeSchema`, service-contract.type.ts). Counts
 * are over the 95 recipes.
 *
 * | v1                                         | v2                                               | Today's behaviour |
 * | ------------------------------------------ | ------------------------------------------------ | ----------------- |
 * | (none)                                     | `schemaVersion: 2`                               | New               |
 * | `formId` (95)                              | `id`, the same value. api_v2's import checks `formId` against the file name (`apps/api_v2/src/form-recipes.ts`); it reads `id` for a v2 definition (#96). `PublicFormSummary` keeps `formId` (#10) | Kept |
 * | `title` (95)                               | `title`                                          | Kept |
 * | `description` (84)                         | `description`; plain text is a string            | Kept |
 * | (none)                                     | `mode: "application"`                            | Kept |
 * | (none: the code says en-GB)                | `locale: "en-GB"`. The canvas's default, en-BB, formats dates the same | Kept |
 * | (none: the code says America/Barbados)     | `timeZone: "America/Barbados"`                   | Kept |
 * | `meta.visibility` (37)                     | `settings.visibility`                            | Kept |
 * | no `meta.visibility` (58)                  | `settings.visibility: "preview"`, v1's default   | Kept |
 * | (none)                                     | `settings.hiddenAnswers: "retain"`               | Kept (#72) |
 * | `meta.closingDateTime` (1)                 | `settings.closingDateTime`                       | Kept |
 * | `contactDetails` (4)                       | `settings.contact`                               | Kept |
 * | `steps` (95)                               | `steps` (#86)                                    | #86's |
 * | `behaviours`, `conditional*`               | `logic` (#72)                                    | #72's |
 * | `processors` (93)                          | `processors` (#9)                                | #9's |
 * | `catchmentRouting` (14)                    | the CAMS connector's `catchmentRouting` (#9)     | Kept |
 * | `createdAt`, `updatedAt` (95)              | dropped: nothing reads them, and the database row keeps its own (I3) | Kept |
 * | `version` (0)                              | dropped: retired (#1196)                         | Kept |
 *
 * | Canvas                                     | v2                                               |
 * | ------------------------------------------ | ------------------------------------------------ |
 * | `blocks`: pages, then their elements       | `steps`, each holding its elements (#86)         |
 * | `blocks`: logic blocks                     | `logic`, one list (#72)                          |
 * | `blocks`: calculated blocks                | `calculated` (#68)                               |
 * | `settings.notifications.applicant`, `.department` | an email processor to its recipient, with its subject; none when not `enabled` (C5, #9) |
 * | (none)                                     | `processors` (#9)                                |
 */

// Whether `make` runs without throwing: how Intl checks a tag or a zone.
const runs = (make: () => unknown) => {
  try {
    make();
    return true;
  } catch {
    return false;
  }
};

// Written out, not inferred, so form.d.ts names the types it uses instead of
// spelling out every schema they come from (#10).
export type FormDefinition = {
  schemaVersion: 2;
  id: string;
  title: string;
  description?: RichText;
  mode: "application" | "calculator";
  locale: string;
  timeZone: string;
  settings: {
    visibility: "public" | "preview" | "draft" | "maintenance";
    hiddenAnswers: "retain" | "clear";
    closingDateTime?: string;
    contact?: {
      title?: string;
      telephoneNumber?: string;
      email?: string;
      address?: {
        line1: string;
        line2?: string;
        city: string;
        country?: string;
      };
    };
  };
  steps: Page[];
  logic?: LogicRule[];
  calculated?: Calculated[];
  processors?: Processor[];
};

// Unrefined, so the served form can omit from it: zod can't omit from a
// refined object.
const formShape = z.strictObject({
  schemaVersion: z.literal(2),
  id: idSchema,
  title: z.string().min(1),
  description: richTextSchema.optional(),
  mode: z.enum(["application", "calculator"]),
  locale: z
    .string()
    .refine(
      (tag) => runs(() => new Intl.Locale(tag)),
      "Use a BCP 47 locale such as en-GB",
    ),
  timeZone: z
    .string()
    .refine(
      (zone) => runs(() => new Intl.DateTimeFormat("en", { timeZone: zone })),
      "Use an IANA time zone such as America/Barbados",
    ),
  settings: z.strictObject({
    visibility: z.enum(["public", "preview", "draft", "maintenance"]),
    hiddenAnswers: z.enum(["retain", "clear"]),
    closingDateTime: z.iso.datetime({ offset: true }).optional(),
    contact: z
      .strictObject({
        title: z.string().min(1).optional(),
        telephoneNumber: z.string().min(1).optional(),
        email: z.email().optional(),
        address: z
          .strictObject({
            line1: z.string().min(1),
            line2: z.string().optional(),
            city: z.string().min(1),
            country: z.string().optional(),
          })
          .optional(),
      })
      .optional(),
  }),
  steps: pagesSchema,
  logic: logicSchema.optional(),
  calculated: z.array(calculatedSchema).optional(),
  processors: processorsSchema.optional(),
});

// The checks over the whole form, for the definition and the served form.
const checkForm = (
  form: Pick<FormDefinition, "mode" | "steps" | "calculated" | "processors">,
  ctx: z.RefinementCtx,
) => {
  const { mode, steps, processors = [] } = form;
  for (const { path, message } of [
    ...((mode === "calculator") === (steps.at(-1)?.role === "result")
      ? []
      : [
          {
            path: ["mode"],
            message:
              "A calculator's pages end with a result page, and only a calculator's do",
          },
        ]),
    ...checkIdsAndKeys(form),
    ...checkCamsFormData(form, processors),
  ])
    ctx.addIssue({ code: "custom", message, path });
};

export const formDefinitionSchema: z.ZodType<FormDefinition> =
  formShape.superRefine(checkForm);

/**
 * The definition's shape without the checks over the whole form, whose
 * issues each sit at a path. The definition validator (#90) parses with it,
 * so those issues don't stop its own checks.
 */
export const formShapeSchema: z.ZodType<FormDefinition> = formShape;

// The annotations check one way; these check both, optional keys included.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
    ? true
    : false;
type Flat<T> = { [K in keyof T]: T[K] };
true satisfies Same<z.output<typeof formShape>, FormDefinition>;

/*
 * The served form (#10): what `GET /form-definitions/:formId` sends the
 * browser (#55), and what the forms app parses.
 *
 * - The definition without its server-only parts. Every other key is served,
 *   so nothing the renderer reads is dropped by mistake, as v1's allow-list
 *   dropped `hideReferenceNumber`. form.spec.ts lists every top-level and
 *   `settings` key as served or server-only, so a new one fails there until
 *   it is put on one list.
 *   - processors: CAMS codes, `FORM_WEBHOOK_` env names, the payment
 *     department and catchment routing all sit there (#9).
 *   - settings.visibility: v1 never served it, the browser doesn't need it,
 *     and it can be out of date: a `service_status` row of `enabled` makes a
 *     `preview` form public. The API's visibility gate reads it (#49, #55).
 * - requiresPayment: whether the form takes a payment, which the chat
 *   assistant's handoff reads without seeing the processor, as v1's (#965).
 * - category: the slug of the service page that links the form, which the
 *   API adds from its services index, as v1's. None when no page links it.
 * - schemaVersion stays, so a reader tells a v2 contract from a v1 one (I1,
 *   I6).
 * - Strict, like the definition. v1's served schema tolerates bad rule
 *   values because it serves recipe steps as written; a v2 form is served
 *   only from a definition that parsed (#49), so no bad value reaches it.
 * - The schema holds every action, role and mode, but the API serves only
 *   applications whose rules use setVisible, setRequired, setLabel, setHint
 *   and setTitle (decided on #10). `checkServable` reports the rest, so the
 *   loader refuses the form until the forms app renders it (#49, #55).
 */
export type ServedForm = Omit<FormDefinition, "processors" | "settings"> & {
  settings: Omit<FormDefinition["settings"], "visibility">;
  requiresPayment: boolean;
  category?: string;
};

const servedSettings = formShape.shape.settings.omit({ visibility: true });
const servedShape = formShape.omit({ processors: true }).extend({
  settings: servedSettings,
  requiresPayment: z.boolean(),
  category: z.string().optional(),
});
true satisfies Same<z.output<typeof servedShape>, Flat<ServedForm>>;

export const servedFormSchema: z.ZodType<ServedForm> =
  servedShape.superRefine(checkForm);

// The served shape, dropping what it doesn't hold instead of refusing it.
const toServedShape = servedShape
  .extend({ settings: servedSettings.strip() })
  .strip();

/**
 * The served form of a parsed definition. The served schema picks what is
 * kept, so a key it doesn't hold never reaches the browser. The API adds
 * `category`. A parse takes about 0.5 ms, so #49 and #55 should build it
 * once per loaded definition, not per request.
 */
export const toServed = (definition: FormDefinition): ServedForm =>
  toServedShape.parse({
    ...definition,
    requiresPayment:
      definition.processors?.some(({ type }) => type === "payment") ?? false,
  });

const servedActions = new Set<LogicAction["type"]>([
  "setVisible",
  "setRequired",
  "setLabel",
  "setHint",
  "setTitle",
]);

/**
 * Reports what a form uses that the API doesn't serve yet: a calculator (and
 * so its result page) or a rule action beyond the five it serves (#10). It
 * reads rules with a scope and rules turned off (`enabled: false`) too: the
 * served form carries every rule as written.
 */
export function checkServable({
  mode,
  logic = [],
}: Pick<FormDefinition, "mode" | "logic">): string[] {
  return [
    ...(mode === "calculator"
      ? ["The API doesn't serve calculators or result pages yet"]
      : []),
    ...logic.flatMap(({ id, actions }) =>
      actions
        .filter(({ type }) => !servedActions.has(type))
        .map(
          ({ type }) =>
            `Rule "${id}" uses ${type}, which the API doesn't serve yet`,
        ),
    ),
  ];
}

/**
 * The format a stored definition or a served contract is in (I1): a v2 one
 * carries `schemaVersion`, a v1 one has none. Anything that carries one reads
 * as v2, so v2's parse reports a number other than 2. A submission stores it
 * as `meta.formSchemaVersion` (#47), apart from the audit trail's own
 * `schemaVersion`.
 */
export const formSchemaVersion = (definition: unknown): 1 | 2 =>
  typeof definition === "object" &&
  definition !== null &&
  "schemaVersion" in definition
    ? 2
    : 1;

/**
 * A v2 form's entry in the form list. `PublicFormSummary` keeps v1's shape
 * (I2), so `id` becomes `formId`, and `version` stays the retired "".
 */
export const toFormSummary = ({
  id,
  title,
  settings,
}: FormDefinition): PublicFormSummary => ({
  formId: id,
  title,
  version: "",
  ...(settings.contact?.title && { category: settings.contact.title }),
  visibility: settings.visibility,
  ...(settings.closingDateTime && {
    closingDateTime: settings.closingDateTime,
  }),
});
