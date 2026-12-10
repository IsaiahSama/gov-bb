import { z } from "zod";
import { calculatedSchema } from "./expressions";
import { checkIdsAndKeys, idSchema } from "./ids";
import { logicSchema } from "./logic";
import { pagesSchema } from "./pages";
import { checkCamsFormData, processorsSchema } from "./processors";
import { richTextSchema } from "./rich-text";

/*
 * The v2 form definition (#88): the one document the engine runs, the API
 * stores and the canvas authors. It nests the other modules: `steps` are
 * #86's pages holding #84's elements, `logic` is #72's, `calculated` #68's
 * and `processors` #9's. Its top level is the canvas's `FormDefinitionV2`
 * (apps/editor_v2/src/forms/formats/native/schema/types.ts) with nested
 * `steps` in place of flat `blocks` (decided on #1) and no
 * `settings.notifications`.
 *
 * - schemaVersion: 2. The API tells v1 from v2 by it, and serves it (#10).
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

export const formDefinitionSchema = z
  .strictObject({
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
  })
  .refine(
    ({ mode, steps }) =>
      (mode === "calculator") === (steps.at(-1)?.role === "result"),
    "A calculator's pages end with a result page, and only a calculator's do",
  )
  .superRefine((form, ctx) => {
    for (const message of [
      ...checkIdsAndKeys(form),
      ...checkCamsFormData(form, form.processors ?? []),
    ])
      ctx.addIssue({ code: "custom", message });
  });
export type FormDefinition = z.infer<typeof formDefinitionSchema>;
