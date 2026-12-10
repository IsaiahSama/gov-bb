import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { z } from "zod";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { RegistryService } from "@/registry/registry.service";
import {
  parseDefinition,
  RecipeFileLoaderService,
  type LoadedDefinition,
  type RecipeTextHash,
} from "./recipe-file-loader.service";

/** How long api v1 waits after one read of api_v2's recipes before the next. */
const RECIPES_REFRESH_MS = 60_000;
const RECIPES_REQUEST_TIMEOUT_MS = 5_000;

/**
 * Where api v1's served recipes come from (#3214), by `RECIPE_SOURCE`:
 * `files` reads nothing from api_v2, `shadow` serves the files and compares
 * them with api_v2's stored recipes, `api_v2` serves api_v2's.
 */
export type ApiV2RecipesMode = "files" | "shadow" | "api_v2";

const RECIPE_SOURCES = new Set(["files", "shadow", "api_v2"]);

// api_v2's `GET /form-recipes`. `sha256` is the hash of the recipe's text as
// api_v2 stores it, which is the file's text.
const storedFormRecipes = z.object({
  forms: z.array(
    z.object({
      form_id: z.string().min(1),
      sha256: z.string().min(1),
      recipe: z.unknown(),
    }),
  ),
});

/** How api_v2's stored recipes differ from api v1's files, each list in form id order. */
export interface RecipeFileDifferences {
  /** Forms with a file that api_v2 does not have. */
  missingFromApiV2: string[];
  /** Forms whose stored text is not the file's text. */
  differing: string[];
  /** Forms api_v2 has that have no file. */
  extraInApiV2: string[];
}

/** What `GET /monitoring/recipes` reports. It holds no recipe and no secret. */
export interface ApiV2RecipesStatus {
  mode: ApiV2RecipesMode;
  /** When a read last ended with a set compared or installed, or a 304. */
  lastSuccessfulReadAt: string | null;
  /** The most recent failed read; null once a later read succeeds. */
  lastFailure: { at: string; message: string } | null;
  /** The set being served, in `api_v2` mode; null while the files are served. */
  installed: { forms: number; at: string } | null;
  /** The last comparison, in `shadow` mode; null until one has completed. */
  differences: RecipeFileDifferences | null;
}

const byFormId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Compare each file's text hash with api_v2's stored hash, in both
 * directions. A file whose spacing differs from the stored text differs.
 */
export function compareRecipeTextHashes(
  files: readonly RecipeTextHash[],
  stored: readonly RecipeTextHash[],
): RecipeFileDifferences {
  const storedSha256 = new Map(stored.map((row) => [row.formId, row.sha256]));
  const fileIds = new Set(files.map((file) => file.formId));
  return {
    missingFromApiV2: files
      .filter((file) => !storedSha256.has(file.formId))
      .map((file) => file.formId)
      .sort(byFormId),
    differing: files
      .filter((file) => {
        const sha256 = storedSha256.get(file.formId);
        return sha256 !== undefined && sha256 !== file.sha256;
      })
      .map((file) => file.formId)
      .sort(byFormId),
    extraInApiV2: stored
      .map((row) => row.formId)
      .filter((formId) => !fileIds.has(formId))
      .sort(byFormId),
  };
}

/**
 * Reads api_v2's stored form recipes once a minute (#3214), when
 * `RECIPE_SOURCE` is `shadow` or `api_v2`.
 *
 * It takes a whole set or nothing: every recipe, v1 or v2, gets the checks a
 * file gets (`parseDefinition`), a v1 recipe a trial expansion against this
 * build's registry too, and the first failure rejects the set, so what was
 * served stays. A failed read is recorded and the next one tries again; it
 * never stops the API.
 */
@Injectable()
export class ApiV2RecipesService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(ApiV2RecipesService.name);
  private readonly mode: ApiV2RecipesMode;
  private readonly formRecipesUrl: string;
  private readonly formRecipesSecret: string;
  // The ETag of the last set that was compared or installed. A rejected set
  // leaves it as it was, so that set is asked for again.
  private etag?: string;
  private timer?: NodeJS.Timeout;
  private destroyed = false;
  private lastSuccessfulReadAt: Date | null = null;
  private lastFailure: { at: Date; message: string } | null = null;
  private installed: { forms: number; at: Date } | null = null;
  private differences: RecipeFileDifferences | null = null;

  constructor(
    private readonly recipeFileLoader: RecipeFileLoaderService,
    private readonly registryService: RegistryService,
    config: ConfigService,
    private readonly events: EventEmitter2,
  ) {
    const source = config.get<string>("RECIPE_SOURCE", "files");
    // Warn, not refuse: a stale value must not stop an API that can serve.
    if (!RECIPE_SOURCES.has(source)) {
      this.logger.warn(
        `RECIPE_SOURCE=${source} is not files, shadow, api_v2, db or both; falling back to "files".`,
      );
    }
    this.mode = source === "shadow" || source === "api_v2" ? source : "files";
    this.formRecipesUrl = config
      .get<string>("FORM_RECIPES_URL", "")
      .replace(/\/+$/, "");
    this.formRecipesSecret = config.get<string>("FORM_RECIPES_SECRET", "");
  }

  // Not onModuleInit: Nest runs a module's init hooks together, so the file
  // loader's map is only certain to be complete once they have all finished.
  // A read that landed before the files did would be overwritten by them.
  onApplicationBootstrap(): void {
    if (this.mode === "files") return;
    this.recipeFileLoader.stopWatching();
    void this.tick();
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  status(): ApiV2RecipesStatus {
    return {
      mode: this.mode,
      lastSuccessfulReadAt: this.lastSuccessfulReadAt?.toISOString() ?? null,
      lastFailure: this.lastFailure && {
        at: this.lastFailure.at.toISOString(),
        message: this.lastFailure.message,
      },
      installed: this.installed && {
        forms: this.installed.forms,
        at: this.installed.at.toISOString(),
      },
      differences: this.differences,
    };
  }

  /**
   * One read, then the next a minute after it ends, so two never overlap. It
   * never rejects: a failed read must not take down an API that is serving.
   */
  private async tick(): Promise<void> {
    try {
      await this.read();
      this.lastSuccessfulReadAt = new Date();
      this.lastFailure = null;
    } catch (err) {
      // fetch reports every network failure as "fetch failed", with the
      // reason (a refused connection, a redirect) in `cause`. When every
      // address of a host name refuses, that reason has only a `code`.
      const cause =
        err instanceof Error && err.cause instanceof Error
          ? err.cause.message || (err.cause as NodeJS.ErrnoException).code
          : undefined;
      const message =
        err instanceof Error
          ? cause
            ? `${err.message}: ${cause}`
            : err.message
          : String(err);
      this.lastFailure = { at: new Date(), message };
      this.logger.error(`Form recipes not read from api_v2: ${message}`);
    } finally {
      if (!this.destroyed) {
        this.timer = setTimeout(() => void this.tick(), RECIPES_REFRESH_MS);
      }
    }
  }

  private async read(): Promise<void> {
    const response = await fetch(`${this.formRecipesUrl}/form-recipes`, {
      headers: {
        "x-form-recipes-token": this.formRecipesSecret,
        ...(this.etag ? { "if-none-match": this.etag } : {}),
      },
      signal: AbortSignal.timeout(RECIPES_REQUEST_TIMEOUT_MS),
      // fetch would send the key on to wherever a redirect points.
      redirect: "error",
    });
    if (response.status === 304 && this.etag) return;
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`api_v2 answered ${response.status}`);
    }

    const { forms } = storedFormRecipes.parse(await response.json());
    if (forms.length === 0) throw new Error("api_v2 returned no recipes");

    const candidate = new Map<string, LoadedDefinition>();
    for (const { form_id: formId, recipe } of forms) {
      if (candidate.has(formId)) {
        throw new Error(`api_v2 returned ${formId} twice`);
      }
      const parsed = parseDefinition(recipe, formId, `${formId} from api_v2`);
      // A recipe that names a component this build lacks must not replace
      // one that works. Each format hydrates with its own path (#53).
      if ("schemaVersion" in parsed) hydrateDefinition(parsed);
      else await this.registryService.hydrateForm(parsed);
      candidate.set(formId, parsed);
    }

    if (this.mode === "shadow") {
      this.differences = compareRecipeTextHashes(
        this.recipeFileLoader.fileHashes(),
        forms.map((form) => ({ formId: form.form_id, sha256: form.sha256 })),
      );
    } else {
      this.recipeFileLoader.replaceAll(candidate);
      this.installed = { forms: candidate.size, at: new Date() };
      // Contracts built from the previous set are stale (EmailBodyBuilder).
      this.events.emit("form-recipes.installed");
    }
    this.etag = response.headers.get("etag") ?? undefined;
  }
}
