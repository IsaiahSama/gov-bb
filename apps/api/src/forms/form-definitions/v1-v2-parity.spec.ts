/**
 * Each recipe against its v2 conversion (#406, split from #32): what api v1
 * serves for the v1 recipe and for the conversion, to the readers that
 * aren't the renderer. Landing, analytics and feature flagging read the form
 * list, `/maintenance`, `/closed` and the preview gate's 200 or 404.
 *
 * The v1 side is the recipe files; the v2 side is each recipe converted by
 * `@govtech-bb/recipe-converter` and installed with `replaceAll`. Each sits
 * behind its own `FormDefinitionsService`, with `service_status` and
 * `form_config` stubbed the same on both.
 *
 * Every recipe by default. `PARITY_FORMS=a,b` runs only the forms it names.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { Logger, NotFoundException } from "@nestjs/common";
import type { ServiceContractRecipe } from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { ServiceStatus } from "@/database/entities/service-status.entity";
import { RegistryService } from "@/registry/registry.service";
import type { ServiceStatusService } from "@/services/service-status.service";
import type { FormConfigService } from "../form-config/form-config.service";
import { FormDefinitionsService } from "./form-definitions.service";
import {
  parseV2Definition,
  RecipeFileLoaderService,
} from "./recipe-file-loader.service";

const RECIPES_ROOT = path.join(__dirname, "recipes");
/** After every recipe's closing date, so a form with one is closed. */
const LONG_AFTER_ANY_CLOSING_DATE = new Date("2100-01-01T00:00:00Z");

const ALL_FORMS = fs
  .readdirSync(RECIPES_ROOT)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.replace(/\.json$/, ""))
  .sort();

/** The forms `list` names (comma-separated), or every recipe without one. */
function formsNamed(list: string | undefined): string[] {
  if (!list) return ALL_FORMS;
  const named = list.split(",").map((name) => name.trim());
  const unknown = named.filter((name) => !ALL_FORMS.includes(name));
  if (unknown.length > 0) {
    throw new Error(`PARITY_FORMS names no recipe: ${unknown.join(", ")}`);
  }
  return named;
}

const FORMS = formsNamed(process.env.PARITY_FORMS);

/**
 * Form id → why its conversion is accepted to be served differently. Such a
 * form is left out of the comparison. None so far.
 */
const ACCEPTED_DIFFERENCES: Record<string, string> = {};

/** Every form has this `service_status` row, or none when null. */
const STATUSES = [
  ["no status row", null],
  ["enabled", ServiceStatus.ENABLED],
  ["disabled", ServiceStatus.DISABLED],
  ["form_disabled", ServiceStatus.FORM_DISABLED],
] as const;

/** A form's contract the way one side serves it; null where it 404s. */
type Contract = (
  formId: string,
  bypassVisibility: boolean,
) => Promise<{ requiresPayment?: boolean } | null>;

interface Side {
  forms: FormDefinitionsService;
  contract: Contract;
}

/**
 * The v1 and v2 `FormDefinitionsService` over the same stubs: every form has
 * `status`'s row (none when null), and no `form_config` processors.
 */
function sides(
  v1Loader: RecipeFileLoaderService,
  v2Loader: RecipeFileLoaderService,
  status: ServiceStatus | null,
): { v1: Side; v2: Side } {
  const serviceStatus = {
    list: async () => (status ? FORMS.map((slug) => ({ slug, status })) : []),
    getStatus: async () => status,
  } as never as ServiceStatusService;
  const formConfig = {
    resolveProcessors: async () => [],
  } as never as FormConfigService;
  const service = (loader: RecipeFileLoaderService) =>
    new FormDefinitionsService(
      new RegistryService({ find: async () => [] } as never),
      loader,
      formConfig,
      serviceStatus,
    );
  const v1 = service(v1Loader);
  const v2 = service(v2Loader);
  return {
    // v1 throws its 404; v2 returns null and the controller 404s.
    v1: {
      forms: v1,
      contract: (formId, bypassVisibility) =>
        v1.findByFormId({ formId, bypassVisibility }).catch((error) => {
          if (error instanceof NotFoundException) return null;
          throw error;
        }),
    },
    v2: {
      forms: v2,
      contract: async (formId, bypassVisibility) =>
        (await v2.findV2ByFormId({ formId, bypassVisibility }))?.served ?? null,
    },
  };
}

/** What the readers that aren't the renderer get for `formId`. */
async function served({ forms, contract }: Side, formId: string) {
  return {
    entry: (await forms.findAll(true)).find((e) => e.formId === formId),
    isPublic: (await forms.findAll(false)).some((e) => e.formId === formId),
    underMaintenance: (await forms.findMaintenanceFormIds()).includes(formId),
    closed: (
      await forms.findClosedFormIds(LONG_AFTER_ANY_CLOSING_DATE)
    ).includes(formId),
    previewGatePasses: (await contract(formId, false)) !== null,
    requiresPayment: (await contract(formId, true))?.requiresPayment,
  };
}

describe("each recipe against its v2 conversion, as served (#406)", () => {
  const v1Loader = new RecipeFileLoaderService(RECIPES_ROOT);
  // Never reads the files: it serves only the conversions installed below.
  const v2Loader = new RecipeFileLoaderService();

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "debug").mockImplementation(() => {});
    await v1Loader.loadAll();
    v2Loader.replaceAll(
      new Map(
        FORMS.map((formId) => {
          const recipe = JSON.parse(
            fs.readFileSync(path.join(RECIPES_ROOT, `${formId}.json`), "utf8"),
          ) as ServiceContractRecipe;
          return [
            formId,
            parseV2Definition(convertRecipe(recipe).definition, formId),
          ];
        }),
      ),
    );
  });

  afterAll(() => vi.restoreAllMocks());

  it("refuses a PARITY_FORMS name that is no recipe", () => {
    expect(() =>
      formsNamed(`${ALL_FORMS[0]}, no-such-form`),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: PARITY_FORMS names no recipe: no-such-form]`,
    );
    expect(formsNamed(` ${ALL_FORMS[1]},${ALL_FORMS[0]}`)).toEqual([
      ALL_FORMS[1],
      ALL_FORMS[0],
    ]);
  });

  it.each(STATUSES)(
    "serves each form the same with %s",
    async (_label, status) => {
      const { v1, v2 } = sides(v1Loader, v2Loader, status);
      const differences = [];
      for (const formId of FORMS) {
        if (formId in ACCEPTED_DIFFERENCES) continue;
        const fromV1 = await served(v1, formId);
        const fromV2 = await served(v2, formId);
        // As JSON, so a list entry's key out of order counts.
        if (JSON.stringify(fromV1) !== JSON.stringify(fromV2)) {
          differences.push({ formId, fromV1, fromV2 });
        }
      }
      expect(differences).toEqual([]);
    },
  );
});
