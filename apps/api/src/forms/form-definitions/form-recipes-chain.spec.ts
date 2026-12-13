/**
 * The whole chain a recipe travels once api v1 reads from api_v2 (#3216),
 * with nothing stubbed between the files and the form api v1 resolves:
 *
 *   recipe files → api_v2's built `import-forms` → Postgres → the built
 *   api_v2 server's `GET /form-recipes` → `ApiV2RecipesService` (real fetch)
 *   → `RecipeFileLoaderService.replaceAll` → `FormDefinitionsService`
 *
 * It compares that with what `FormDefinitionsService` resolves from the
 * files, for every form. The script's set mixes v1 recipes and a v2
 * definition (#96).
 *
 * It needs a running api_v2 that has imported this checkout's recipes, so
 * it is skipped unless `FORM_RECIPES_CHAIN_URL` is set. CI sets it up in the
 * Test job and fails if this was skipped. Locally, with a Postgres on
 * localhost:5432:
 *
 *   bash .github/scripts/form-recipes-chain.sh
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { Logger } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { Client } from "pg";
import { v2, type Processor } from "@govtech-bb/form-types";
import { ServiceStatus } from "@/database/entities/service-status.entity";
import { RegistryService } from "@/registry/registry.service";
import type { ServiceStatusService } from "@/services/service-status.service";
import type { FormConfigService } from "../form-config/form-config.service";
import { ApiV2RecipesService } from "./api-v2-recipes.service";
import { FormDefinitionsService } from "./form-definitions.service";
import { RecipeFileLoaderService } from "./recipe-file-loader.service";

const CHAIN_URL = process.env.FORM_RECIPES_CHAIN_URL;
const CHAIN_SECRET = process.env.FORM_RECIPES_CHAIN_SECRET ?? "";
// The database the api_v2 under test reads, for the control at the end.
const CHAIN_DATABASE_URL = process.env.FORM_RECIPES_CHAIN_DATABASE_URL ?? "";

// The files api_v2 imported: the script's set that mixes v1 and v2 (#96).
const RECIPES_ROOT =
  process.env.FORM_RECIPES_CHAIN_FOLDER ?? path.join(__dirname, "recipes");
const INSTALL_TIMEOUT_MS = 30_000;
/** After every recipe's closing date, so a form with one is closed. */
const LONG_AFTER_ANY_CLOSING_DATE = new Date("2100-01-01T00:00:00Z");

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const byFormId = (a: { formId: string }, b: { formId: string }) =>
  a.formId < b.formId ? -1 : a.formId > b.formId ? 1 : 0;

type RecipeSourceMode = "files" | "api_v2";

interface FormSettings {
  visibility?: string;
  closingDateTime?: string;
}

/** A v1 recipe keeps these under `meta`, a v2 definition under `settings` (#96). */
interface RecipeFile {
  formId: string;
  text: string;
  recipe: { title: string; meta?: FormSettings; settings?: FormSettings };
}

const settingsOf = ({ recipe }: RecipeFile) =>
  v2.formSchemaVersion(recipe) === 2 ? recipe.settings : recipe.meta;

async function readRecipeFiles(): Promise<RecipeFile[]> {
  const names = (await fs.readdir(RECIPES_ROOT)).filter((name) =>
    name.endsWith(".json"),
  );
  const files = await Promise.all(
    names.map(async (name) => {
      const text = await fs.readFile(path.join(RECIPES_ROOT, name), "utf8");
      return {
        formId: name.replace(/\.json$/, ""),
        text,
        recipe: JSON.parse(text),
      };
    }),
  );
  return files.sort(byFormId);
}

/**
 * What is not under test, fixed and the same on both sides: each form's
 * `service_status`, its `form_config` processors and a registry with no
 * custom components. The statuses are chosen
 * from the files so the public, maintenance and closed lists each hold a
 * form and the comparison of them is not of empty lists.
 */
function standIns(files: readonly RecipeFile[]) {
  const visibilityOf = (file: RecipeFile) =>
    settingsOf(file)?.visibility ?? "preview";
  const publicForm = files.find((file) => visibilityOf(file) === "public");
  const previewForm = files.find((file) => visibilityOf(file) === "preview");
  const closingForm = files.find((file) => settingsOf(file)?.closingDateTime);
  if (!publicForm || !previewForm || !closingForm) {
    throw new Error(
      "The recipe files no longer have a public form, a preview form and one with a closing date; pick other forms for this spec's stand-ins.",
    );
  }
  const statuses = new Map<string, ServiceStatus>([
    [publicForm.formId, ServiceStatus.FORM_DISABLED],
    [previewForm.formId, ServiceStatus.ENABLED],
    [closingForm.formId, ServiceStatus.ENABLED],
  ]);
  const paymentForm = publicForm.formId;

  const serviceStatus = {
    list: async () => [...statuses].map(([slug, status]) => ({ slug, status })),
    getStatus: async (slug: string) => statuses.get(slug) ?? null,
  } as never as ServiceStatusService;
  const formConfig = {
    resolveProcessors: async (formId: string) =>
      formId === paymentForm
        ? [{ type: "payment", config: {} } as never as Processor]
        : [],
  } as never as FormConfigService;
  const registry = () => new RegistryService({ find: async () => [] } as never);

  return { serviceStatus, formConfig, registry };
}

const configFor = (mode: RecipeSourceMode) => {
  const values: Record<string, string> = {
    RECIPE_SOURCE: mode,
    FORM_RECIPES_URL: CHAIN_URL ?? "",
    FORM_RECIPES_SECRET: CHAIN_SECRET,
  };
  return {
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  } as never as ConfigService;
};

interface RecipeSide {
  forms: FormDefinitionsService;
  apiV2Recipes?: ApiV2RecipesService;
}

/** `FormDefinitionsService` over the recipe files, or over what api_v2 returns. */
async function recipeSide(
  mode: RecipeSourceMode,
  files: readonly RecipeFile[],
): Promise<RecipeSide> {
  const { serviceStatus, formConfig, registry } = standIns(files);
  const loader = new RecipeFileLoaderService(RECIPES_ROOT);
  await loader.loadAll();
  const registryService = registry();
  const config = configFor(mode);
  const forms = new FormDefinitionsService(
    registryService,
    loader,
    formConfig,
    serviceStatus,
  );
  if (mode === "files") return { forms };

  const apiV2Recipes = new ApiV2RecipesService(
    loader,
    registryService,
    config,
    new EventEmitter2(),
  );
  apiV2Recipes.onApplicationBootstrap();
  // Until a set is installed this side serves the files too, and files
  // compared with files would pass whatever api_v2 holds.
  const deadline = Date.now() + INSTALL_TIMEOUT_MS;
  while (!apiV2Recipes.status().installed) {
    if (Date.now() > deadline) {
      apiV2Recipes.onModuleDestroy();
      throw new Error(
        `api v1 installed no recipes from ${CHAIN_URL} in ${INSTALL_TIMEOUT_MS / 1000}s. Its status: ${JSON.stringify(
          apiV2Recipes.status(),
        )}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { forms, apiV2Recipes };
}

/**
 * Every form whose resolved contract differs between two sides, named with
 * the view that differs: the one the citizen's browser gets, and the one a
 * submission is processed with. Serialised, so key order counts: api v1 runs
 * a field's validation rules in it.
 */
async function resolvedFormDifferences(
  fromFiles: FormDefinitionsService,
  fromApiV2: FormDefinitionsService,
  formIds: readonly string[],
): Promise<string[]> {
  const differences: string[] = [];
  for (const formId of formIds) {
    for (const includeProcessors of [false, true]) {
      const resolve = async (side: FormDefinitionsService) =>
        JSON.stringify(
          await side
            .findByFormId({ formId, bypassVisibility: true, includeProcessors })
            .catch((error: Error) => ({ refused: error.message })),
        );
      if ((await resolve(fromFiles)) !== (await resolve(fromApiV2))) {
        differences.push(
          `${formId} (${includeProcessors ? "submission" : "citizen"} view)`,
        );
      }
    }
  }
  return differences;
}

describe.skipIf(!CHAIN_URL)(
  "form recipes, from the files through api_v2 to api v1",
  () => {
    let files: RecipeFile[];
    let formIds: string[];
    let fromFiles: RecipeSide;
    let fromApiV2: RecipeSide;
    const started: RecipeSide[] = [];

    beforeAll(async () => {
      vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
      vi.spyOn(Logger.prototype, "debug").mockImplementation(() => {});
      files = await readRecipeFiles();
      formIds = files.map((file) => file.formId);
      fromFiles = await recipeSide("files", files);
      fromApiV2 = await recipeSide("api_v2", files);
      started.push(fromApiV2);
    }, 60_000);

    afterAll(() => {
      for (const side of started) side.apiV2Recipes?.onModuleDestroy();
      vi.restoreAllMocks();
    });

    it("reads a set that mixes v1 recipes and v2 definitions (#96)", () => {
      expect(
        new Set(files.map(({ recipe }) => v2.formSchemaVersion(recipe))),
      ).toEqual(new Set([1, 2]));
    });

    it("installs one recipe for each recipe file", async () => {
      expect(formIds.length).toBeGreaterThan(0);
      expect(fromApiV2.apiV2Recipes?.status()).toMatchObject({
        mode: "api_v2",
        installed: { forms: formIds.length },
        lastFailure: null,
      });
      expect(
        (await fromApiV2.forms.findAll(true)).map((form) => form.formId).sort(),
      ).toEqual([...formIds].sort());
    });

    it("resolves every form the same as from its file, for the citizen and for a submission", async () => {
      expect(
        await resolvedFormDifferences(
          fromFiles.forms,
          fromApiV2.forms,
          formIds,
        ),
      ).toEqual([]);
    }, 120_000);

    it("lists the same forms as public, under maintenance and closed", async () => {
      // A folder's listing and api_v2 order forms differently, and neither
      // order is promised, so each list is compared in form id order.
      const lists = async ({ forms }: RecipeSide) => ({
        everyForm: (await forms.findAll(true)).sort(byFormId),
        publicForms: (await forms.findAll(false)).sort(byFormId),
        underMaintenance: (await forms.findMaintenanceFormIds()).sort(),
        closed: (
          await forms.findClosedFormIds(LONG_AFTER_ANY_CLOSING_DATE)
        ).sort(),
      });
      const listsFromFiles = await lists(fromFiles);

      expect(JSON.stringify(await lists(fromApiV2))).toBe(
        JSON.stringify(listsFromFiles),
      );
      expect(listsFromFiles.publicForms.length).toBeGreaterThan(0);
      expect(listsFromFiles.underMaintenance.length).toBeGreaterThan(0);
      expect(listsFromFiles.closed.length).toBeGreaterThan(0);
    });

    // The control: proof that this spec reads api_v2 and would notice a
    // recipe that differs. A title changed in the database alone must reach
    // the form api v1 resolves, and the comparison above must name the form.
    it.skipIf(!CHAIN_DATABASE_URL)(
      "serves a title changed only in api_v2's database, and reports that form",
      async () => {
        const changed = files[0]!;
        const title = changed.recipe.title;
        const retitled = `${title} (changed in the database)`;
        const text = changed.text.replace(
          JSON.stringify(title),
          JSON.stringify(retitled),
        );
        expect(JSON.parse(text).title).toBe(retitled);

        const database = new Client({ connectionString: CHAIN_DATABASE_URL });
        await database.connect();
        const store = (recipeText: string) =>
          database.query(
            "update forms set recipe = $1::json, recipe_sha256 = $2 where form_id = $3",
            [recipeText, sha256(recipeText), changed.formId],
          );
        try {
          expect((await store(text)).rowCount).toBe(1);

          const afterChange = await recipeSide("api_v2", files);
          started.push(afterChange);
          const resolvedTitle = async ({ forms }: RecipeSide) =>
            (
              await forms.findByFormId({
                formId: changed.formId,
                bypassVisibility: true,
              })
            ).title;

          expect(await resolvedTitle(afterChange)).toBe(retitled);
          expect(await resolvedTitle(fromFiles)).toBe(title);
          expect(
            await resolvedFormDifferences(
              fromFiles.forms,
              afterChange.forms,
              formIds,
            ),
          ).toEqual([
            `${changed.formId} (citizen view)`,
            `${changed.formId} (submission view)`,
          ]);
        } finally {
          // Put the file's text back, so the spec can run again against the
          // same server.
          await store(changed.text);
          await database.end();
        }
      },
      120_000,
    );
  },
);
