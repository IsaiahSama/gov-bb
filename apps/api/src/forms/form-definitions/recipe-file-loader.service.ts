import {
  Injectable,
  Logger,
  Optional,
  type OnModuleInit,
  type OnModuleDestroy,
} from "@nestjs/common";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { watch, type FSWatcher } from "node:fs";
import * as path from "node:path";
import {
  checkCatchmentRoutingHasMapping,
  serviceContractRecipeSchema,
  getRecipeVisibility,
  v2,
  type PublicFormSummary,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";

// Resolved relative to this file so the loader works in both the source tree
// (dev: apps/api/src/forms/form-definitions/recipes/) and the compiled tree
// (prod: /app/dist/src/forms/form-definitions/recipes/, once the Dockerfile
// copies the .json recipes alongside the compiled .js — tsc doesn't bundle
// non-`.ts` assets).
const DEFAULT_RECIPES_ROOT = path.resolve(__dirname, "recipes");

/**
 * CWE-22 guard. `fs.readdir` already returns leaf names on POSIX, but every
 * directory or file entry the loader consumes is run through this before
 * being fed to `path.join`, so a future input source (env-configured root,
 * operator-editable manifest, etc.) reaching the same code path cannot
 * smuggle traversal segments. Exported for direct unit-testing.
 */
export function isLeafName(name: string): boolean {
  if (name === "" || name === "." || name === "..") return false;
  return path.basename(name) === name;
}

// Debounce window for coalescing the burst of fs events a single recipe
// edit produces (the nx asset watcher re-copies the file, which fires
// multiple change events) into one reload.
const WATCH_DEBOUNCE_MS = 250;

/**
 * A recipe that declares `catchmentRouting` must also carry a mapped webhook:
 * CatchmentRoutingService composes the per-polyclinic CMS programme code from
 * `mapping.programmeCode`, so without one every submission resolves no code,
 * the MDA email finds no recipient, and the case is dropped rather than
 * misrouted. That failure is per-submission and silent from the outside — this
 * turns it into a boot-time rejection of the recipe instead. The rule itself is
 * shared with `pnpm validate-recipes` and the builder's Deploy gate (#2877) so
 * a recipe this would reject is caught before it reaches the API.
 */
function assertCatchmentRoutingHasProgrammeCode(
  recipe: ServiceContractRecipe,
  source: string,
): void {
  const errors = checkCatchmentRoutingHasMapping(recipe);
  if (errors.length === 0) return;
  throw new Error(`Recipe ${source}: ${errors.join("; ")}`);
}

/**
 * The checks a recipe gets before api v1 serves it, whether it came from a
 * file or from api_v2 (#3214): the recipe schema, a `formId` equal to the name
 * it is stored under, and the catchment-routing rule above. `source` says
 * where it came from, for the error. Throws on the first failure.
 */
export function parseRecipe(
  value: unknown,
  formId: string,
  source = `"${formId}"`,
): ServiceContractRecipe {
  const result = serviceContractRecipeSchema.safeParse(value);
  if (!result.success) {
    throw new Error(
      `Recipe ${source} failed validation: ${result.error.message}`,
    );
  }
  const recipe = result.data;
  if (recipe.formId !== formId) {
    throw new Error(
      `Recipe ${source}: name "${formId}" does not match recipe.formId "${recipe.formId}"`,
    );
  }
  assertCatchmentRoutingHasProgrammeCode(recipe, source);
  return recipe;
}

/** A loaded form: a v1 recipe or a v2 definition (#49). */
export type LoadedDefinition = ServiceContractRecipe | v2.FormDefinition;

/**
 * The checks a v2 definition gets before api v1 loads it (#49): the v2
 * schema, whose refinements check ids and keys and the CAMS connector's keys,
 * an `id` equal to the name it is stored under, nothing the API doesn't
 * serve yet (`checkServable`, #10), and the definition validator against
 * this build's v2 registry (#151), whose every issue the error names by code
 * and path. v1's catchment-routing check has nothing to add: v2 routing sits
 * on the CAMS connector, whose schema requires the programme code. Throws on
 * the first failed check.
 */
export function parseV2Definition(
  value: unknown,
  formId: string,
  source = `"${formId}"`,
): v2.FormDefinition {
  const result = v2.formDefinitionSchema.safeParse(value);
  if (!result.success) {
    throw new Error(
      `Definition ${source} failed validation: ${result.error.message}`,
    );
  }
  const definition = result.data;
  if (definition.id !== formId) {
    throw new Error(
      `Definition ${source}: name "${formId}" does not match definition.id "${definition.id}"`,
    );
  }
  const unservable = v2.checkServable(definition);
  if (unservable.length > 0) {
    throw new Error(`Definition ${source}: ${unservable.join("; ")}`);
  }
  const issues = v2.validateDefinition(value, REGISTRY_COMPONENTS_V2);
  if (issues.length > 0) {
    throw new Error(
      `Definition ${source}: ${issues
        .map(
          ({ code, path, message }) =>
            `${code} at ${path.join(".")}: ${message}`,
        )
        .join("; ")}`,
    );
  }
  return definition;
}

/**
 * Parse a stored form as the format it is in (`formSchemaVersion`), with that
 * format's checks: `parseRecipe` for v1, `parseV2Definition` for v2.
 */
export function parseDefinition(
  value: unknown,
  formId: string,
  source?: string,
): LoadedDefinition {
  return v2.formSchemaVersion(value) === 2
    ? parseV2Definition(value, formId, source)
    : parseRecipe(value, formId, source);
}

/** A form's id and the SHA-256 of its recipe file's text, as written. */
export interface RecipeTextHash {
  formId: string;
  sha256: string;
}

@Injectable()
export class RecipeFileLoaderService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RecipeFileLoaderService.name);
  private readonly recipesRoot: string;
  // formId → recipe, built from the flat `recipes/{formId}.json` files. Recipe
  // versioning was removed (#1196): there is one canonical file per form and no
  // legacy versioned fallback (the Phase 2 decommission deleted it). A file
  // holds a v1 recipe or a v2 definition (#49).
  private recipes = new Map<string, LoadedDefinition>();
  // formId → SHA-256 of the file's text, for the comparison with api_v2's
  // stored recipes (#3214). It describes the files, whatever `recipes` holds.
  private fileSha256 = new Map<string, string>();

  // Dev-only hot-reload watcher (see startWatching). Undefined outside
  // development or if the watch fails to attach.
  private watcher?: FSWatcher;
  private reloadTimer?: NodeJS.Timeout;

  // `@Optional()` tells NestJS DI to inject `undefined` when no provider is
  // registered for the string parameter. Tests bypass DI and pass a root
  // explicitly. Production resolves to DEFAULT_RECIPES_ROOT.
  constructor(@Optional() recipesRoot?: string) {
    this.recipesRoot = recipesRoot ?? DEFAULT_RECIPES_ROOT;
  }

  async onModuleInit(): Promise<void> {
    await this.loadAll();
    this.startWatching();
  }

  onModuleDestroy(): void {
    this.stopWatching();
  }

  /**
   * Stop reloading on file changes. ApiV2RecipesService calls this when the
   * recipes come from api_v2, so a file edit cannot replace an installed set.
   */
  stopWatching(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = undefined;
    this.watcher?.close();
    this.watcher = undefined;
  }

  /**
   * In development, watch the recipes directory and re-run `loadAll()` when a
   * recipe file changes, so edits are picked up without restarting the API.
   *
   * `loadAll` reads from `recipesRoot`, which in `nx run api:dev` is the
   * compiled `dist/.../recipes` tree. With the nx daemon enabled (the local
   * default), `@nx/js:tsc`'s asset watcher re-copies edited `src` recipes into
   * that tree — this watcher then reloads them. The running process otherwise
   * only reads recipes once at boot, so without this you must restart the API
   * to see recipe changes.
   *
   * Gated to NODE_ENV=development (matching FormDefinitionsService's dev-only
   * escape hatches) so production never attaches a filesystem watcher.
   */
  private startWatching(): void {
    if (process.env.NODE_ENV !== "development") return;

    try {
      this.watcher = watch(
        this.recipesRoot,
        { recursive: true },
        (_event, filename) => {
          this.handleWatchEvent(typeof filename === "string" ? filename : null);
        },
      );
      this.logger.log(`Watching ${this.recipesRoot} for recipe changes`);
    } catch (err) {
      // A missing directory or platform without recursive watch support is
      // non-fatal — the loader still serves the recipes read at boot.
      this.logger.warn(
        `Could not watch recipes directory ${this.recipesRoot}: ${(err as Error).message}`,
      );
    }
  }

  /**
   * Filter watch events down to recipe files, then debounce a reload. Split
   * out from the watch callback so the filtering is unit-testable.
   */
  private handleWatchEvent(filename: string | null): void {
    if (filename && !filename.endsWith(".json")) return;
    this.scheduleReload();
  }

  private scheduleReload(): void {
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      this.loadAll().catch((err) =>
        this.logger.error(
          `Recipe hot-reload failed: ${(err as Error).message}`,
        ),
      );
    }, WATCH_DEBOUNCE_MS);
  }

  async loadAll(): Promise<void> {
    const next = new Map<string, LoadedDefinition>();
    const nextSha256 = new Map<string, string>();

    let entries: import("node:fs").Dirent[];
    try {
      entries = await fs.readdir(this.recipesRoot, { withFileTypes: true });
    } catch (err) {
      // Missing root: treat as no recipes. Other errors propagate.
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        this.recipes = next;
        this.fileSha256 = nextSha256;
        return;
      }
      throw err;
    }

    const flatFiles = entries
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name);

    // Each form is a flat `recipes/{formId}.json` file, keyed by its file name
    // (minus .json). The parse refuses a form whose own id (a v1 `formId`, a
    // v2 `id`) isn't that name.
    for (const file of flatFiles) {
      if (!isLeafName(file)) {
        this.logger.error(
          `Refusing recipe file entry "${file}" under ${this.recipesRoot} — not a leaf name`,
        );
        continue;
      }
      const filePath = path.join(this.recipesRoot, file);
      const formId = file.replace(/\.json$/, "");
      try {
        const { recipe, sha256 } = await this.parseRecipeFile(filePath, formId);
        next.set(formId, recipe);
        nextSha256.set(formId, sha256);
      } catch (err) {
        const e = err as Error;
        this.logger.error(
          `Failed to load recipe ${filePath}: ${e.name}: ${e.message}`,
        );
      }
    }

    this.recipes = next;
    this.fileSha256 = nextSha256;
    this.logger.log(`Loaded ${next.size} forms from ${this.recipesRoot}`);
  }

  /**
   * Read, JSON-parse and check a recipe file (`parseDefinition`), and hash its
   * text. Throws with a descriptive message on any failure. Loads the
   * canonical flat `recipes/{formId}.json` (#1196: the versioned directory
   * path was removed).
   */
  private async parseRecipeFile(
    filePath: string,
    formId: string,
  ): Promise<{ recipe: LoadedDefinition; sha256: string }> {
    const raw = await fs.readFile(filePath, "utf8");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      throw new Error(
        `Failed to parse recipe ${filePath}: ${(err as Error).message}`,
        { cause: err },
      );
    }
    return {
      recipe: parseDefinition(parsed, formId, filePath),
      sha256: createHash("sha256").update(raw).digest("hex"),
    };
  }

  /** Each loaded file's form id and the hash of its text, as last read from disk. */
  fileHashes(): RecipeTextHash[] {
    return [...this.fileSha256].map(([formId, sha256]) => ({ formId, sha256 }));
  }

  /**
   * Serve `recipes` in place of what was loaded. The caller has already put
   * each one through `parseDefinition`.
   */
  replaceAll(recipes: ReadonlyMap<string, LoadedDefinition>): void {
    this.recipes = new Map(recipes);
  }

  /**
   * List every loaded form, each always carrying its recipe `visibility`
   * (#1896). The public/authoring split and the maintenance list are no
   * longer this loader's job — FormDefinitionsService applies one shared gate
   * (recipe visibility overridden by any `service_status` row) over these raw
   * (formId, visibility) pairs, for both the public list (#1646/#1835) and
   * the maintenance list (#1694). A v2 definition's entry comes from its own
   * fields (`toFormSummary`, #49).
   */
  findAll(): PublicFormSummary[] {
    const out: PublicFormSummary[] = [];
    for (const [formId, recipe] of this.recipes) {
      if ("schemaVersion" in recipe) {
        out.push(v2.toFormSummary(recipe));
        continue;
      }
      out.push({
        formId,
        title: recipe.title,
        // #1196: version is retired; the list keeps the field as a frozen ""
        // breadcrumb so the public list contract is unchanged.
        version: recipe.version ?? "",
        // Category is the contact-details title (e.g. the owning
        // ministry/department). Omitted when the recipe has no
        // contactDetails so the landing page can fall back to "Unknown".
        ...(recipe.contactDetails?.title && {
          category: recipe.contactDetails.title,
        }),
        visibility: getRecipeVisibility(recipe),
        // Carry the application deadline (#1936) so findClosedFormIds can tell
        // which public forms have passed it. Omitted when the recipe has none.
        ...(recipe.meta?.closingDateTime && {
          closingDateTime: recipe.meta.closingDateTime,
        }),
      });
    }
    return out;
  }

  /**
   * The v1 recipe stored as `formId`. A v2 definition resolves to null, so
   * every reader of a v1 recipe (drafts, submissions, files, emails) treats
   * it as missing until it reads v2 (#57). The contract endpoint reads v2
   * through `findV2ByFormId` (#55).
   */
  findByFormId({ formId }: { formId: string }): ServiceContractRecipe | null {
    const recipe = this.recipes.get(formId);
    return recipe && !("schemaVersion" in recipe) ? recipe : null;
  }

  /** The v2 definition stored as `formId`; null for a v1 recipe or none. */
  findV2ByFormId({ formId }: { formId: string }): v2.FormDefinition | null {
    const definition = this.recipes.get(formId);
    return definition && "schemaVersion" in definition ? definition : null;
  }
}
