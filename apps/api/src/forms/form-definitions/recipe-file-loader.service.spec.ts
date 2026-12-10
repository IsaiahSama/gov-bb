import type { MockInstance } from "vitest";
import * as path from "node:path";
import * as fs from "node:fs/promises";
import * as os from "node:os";

// node:fs exports are non-configurable (no vi.spyOn), and whether fs.watch
// throws on a missing dir varies by platform and node version — so route
// watch through a partial mock the unwatchable-dir test can override.
let mockWatchOverride: (() => never) | undefined;
vi.mock("node:fs", async () => {
  const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
  return {
    ...actual,
    watch: (...args: unknown[]) =>
      mockWatchOverride
        ? mockWatchOverride()
        : (actual.watch as (...a: unknown[]) => unknown)(...args),
  };
});
import { Logger } from "@nestjs/common";
import { createHash } from "node:crypto";
import {
  RecipeFileLoaderService,
  isLeafName,
  parseDefinition,
  parseRecipe,
} from "./recipe-file-loader.service";
import { V2_ID, v2Definition } from "./__fixtures__/v2-definition";

const FIXTURES_ROOT = path.join(__dirname, "__fixtures__");

/**
 * Build a temporary recipes-root tree of flat canonical files
 *   recipes/{formId}.json
 * by copying named fixtures into it. The recipe's `formId` is set to the
 * layout key and any `version` field is stripped, to mimic a real canonical
 * file (#1196: recipe versioning was removed — there is one flat file per
 * form and no versioned dirs). Returns the root path; the caller is
 * responsible for cleaning it up.
 */
async function buildTempRecipesRoot(
  layout: Record<string, string>,
): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
  for (const [formId, fixtureName] of Object.entries(layout)) {
    const src = path.join(FIXTURES_ROOT, fixtureName);
    const { version: _version, ...contents } = JSON.parse(
      await fs.readFile(src, "utf8"),
    );
    const recipe = { ...contents, formId };
    await fs.writeFile(
      path.join(root, `${formId}.json`),
      JSON.stringify(recipe, null, 2) + "\n",
    );
  }
  return root;
}

/**
 * Write a flat canonical recipe `recipes/{formId}.json` (#1196) into `root`,
 * based on the valid-recipe fixture, with `version` stripped to mimic a real
 * canonical file. `overrides` lets a test set a distinguishing field.
 */
async function writeFlatRecipe(
  root: string,
  formId: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  const base = JSON.parse(
    await fs.readFile(path.join(FIXTURES_ROOT, "valid-recipe.json"), "utf8"),
  );
  const { version: _version, ...withoutVersion } = base;
  const recipe = { ...withoutVersion, formId, ...overrides };
  await fs.writeFile(
    path.join(root, `${formId}.json`),
    JSON.stringify(recipe, null, 2) + "\n",
  );
}

/** Poll `predicate` until it returns true or `timeoutMs` elapses. */
async function waitFor(
  predicate: () => boolean,
  timeoutMs = 3000,
  intervalMs = 25,
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error("waitFor timed out");
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

describe("RecipeFileLoaderService", () => {
  let tempRoots: string[];
  let loaders: RecipeFileLoaderService[];
  let errorSpy: MockInstance;

  beforeEach(() => {
    tempRoots = [];
    loaders = [];
    errorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    // Tear down any watchers started via onModuleInit so they don't leak
    // between tests.
    for (const l of loaders) l.onModuleDestroy();
    errorSpy.mockRestore();
    for (const r of tempRoots) {
      await fs.rm(r, { recursive: true, force: true });
    }
  });

  async function newRoot(layout: Record<string, string>): Promise<string> {
    const r = await buildTempRecipesRoot(layout);
    tempRoots.push(r);
    return r;
  }

  describe("loadAll", () => {
    it("loads a single valid recipe", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll()).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "",
          visibility: "public",
        },
      ]);
    });

    it("loads multiple forms and lists them via findAll", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
        "drivers-licence": "other-form.json",
      });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      const all = loader.findAll();
      expect(all).toHaveLength(2);
      expect(all).toEqual(
        expect.arrayContaining([
          {
            formId: "passport-renewal",
            title: "Passport Renewal",
            version: "",
            visibility: "public",
          },
          {
            formId: "drivers-licence",
            title: "Drivers Licence",
            version: "",
            visibility: "public",
          },
        ]),
      );
    });

    it("surfaces contactDetails.title as the form category", async () => {
      const root = await newRoot({
        "passport-renewal": "recipe-with-contact.json",
      });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll()).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "",
          category: "Immigration Department",
          visibility: "public",
        },
      ]);
    });

    it("omits category when the recipe has no contactDetails", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll()[0]).not.toHaveProperty("category");
    });

    it("skips a recipe that fails zod validation and logs the cause", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      // Empty title fails the recipe schema (#1196: version is now optional,
      // so the invalid-recipe fixture is no longer the source of invalidity).
      await writeFlatRecipe(root, "broken-form", { title: "" });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll()).toEqual([]);
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toMatch(/broken-form/);
    });

    it("loads the good recipe and skips the bad one when both are present", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      // Empty title fails the recipe schema (see the zod-validation test).
      await writeFlatRecipe(root, "broken-form", { title: "" });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll()).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "",
          visibility: "public",
        },
      ]);
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toMatch(/broken-form/);
    });

    it("treats an empty recipes root as no forms", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll()).toEqual([]);
    });
  });

  describe("default recipesRoot", () => {
    it("resolves the default recipes root relative to the compiled module (not process.cwd)", () => {
      // No-arg construction → falls back to DEFAULT_RECIPES_ROOT, which the
      // service resolves via `path.resolve(__dirname, "recipes")`. In the
      // source tree that's apps/api/src/forms/form-definitions/recipes;
      // in the Docker prod build it resolves to
      // /app/dist/src/forms/form-definitions/recipes. Either way it must
      // sit beside the service file, so we anchor the assertion on the
      // service's own __dirname rather than on process.cwd().
      const loader = new RecipeFileLoaderService();
      const expected = path.resolve(__dirname, "recipes");

      // `recipesRoot` is private — reach into it for the assertion.
      const actual = (loader as unknown as { recipesRoot: string }).recipesRoot;

      expect(actual).toBe(expected);
      // Defensive: not derived from process.cwd() (the old behavior).
      expect(actual).not.toBe(path.resolve(process.cwd(), "recipes"));
    });
  });

  describe("findByFormId", () => {
    it("returns the recipe for a known formId", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      const recipe = loader.findByFormId({ formId: "passport-renewal" });

      expect(recipe?.formId).toBe("passport-renewal");
      expect(recipe?.title).toBe("Passport Renewal");
    });

    it("returns null for an unknown formId", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findByFormId({ formId: "ghost" })).toBeNull();
    });
  });

  // #1896: the loader no longer filters by visibility or exposes a dedicated
  // maintenance-only accessor — findAll always returns every loaded recipe,
  // each stamped with its own recipe visibility, and FormDefinitionsService
  // applies one shared gate (recipe visibility overridden by any
  // `service_status` row) for both the public list (#1646/#1835) and the
  // maintenance list (#1694) on top of these raw (formId, visibility) pairs.
  describe("findAll stamps every recipe's visibility, unfiltered (#1896)", () => {
    it("includes maintenance, preview and public recipes, each with its own visibility", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      await writeFlatRecipe(root, "public-form");
      await writeFlatRecipe(root, "preview-form", {
        meta: { visibility: "preview" },
      });
      await writeFlatRecipe(root, "maintenance-form", {
        meta: { visibility: "maintenance" },
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      const byId = new Map(
        loader.findAll().map((f) => [f.formId, f.visibility]),
      );
      expect(byId.get("public-form")).toBe("public");
      expect(byId.get("preview-form")).toBe("preview");
      expect(byId.get("maintenance-form")).toBe("maintenance");
      expect(byId.size).toBe(3);
    });

    it("treats a recipe with no meta as preview", async () => {
      const root = await newRoot({});
      // `meta: undefined` overrides the helper's public default, so the written
      // file carries no `meta` at all — exercising the metaless default.
      await writeFlatRecipe(root, "legacy-form", { meta: undefined });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findAll()).toEqual([
        {
          formId: "legacy-form",
          title: "Passport Renewal",
          version: "",
          visibility: "preview",
        },
      ]);
    });
  });

  // #1196: flat `recipes/{formId}.json` is the canonical (and only) store —
  // recipe versioning was removed, and the versioned `recipes/{formId}/{v}.json`
  // dirs were deleted entirely (no legacy fallback).
  describe("canonical flat recipes (#1196)", () => {
    it("lists a canonical form via findAll with an empty version", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      await writeFlatRecipe(root, "passport-renewal");
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findAll()).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "", // canonical files carry no version
          visibility: "public",
        },
      ]);
    });

    it("rejects a flat file whose name does not match its formId", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      // File named wrong-name.json but recipe.formId is passport-renewal.
      await writeFlatRecipe(root, "passport-renewal");
      await fs.rename(
        path.join(root, "passport-renewal.json"),
        path.join(root, "wrong-name.json"),
      );
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findAll()).toEqual([]);
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toMatch(/wrong-name/);
    });

    // #2329: catchment routing composes the per-polyclinic CMS programme code
    // from the recipe's own webhook mapping.programmeCode. A recipe that
    // declares catchmentRouting without one used to boot fine and then fail
    // the polyclinic email silently on every submission — this makes it a
    // boot-time rejection instead.
    it("rejects a recipe that declares catchmentRouting but no webhook mapping.programmeCode", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      await writeFlatRecipe(root, "catchment-form", {
        catchmentRouting: {
          coordinatesField: "details.coordinates",
          parishField: "details.parish",
        },
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findAll()).toEqual([]);
      const logged = errorSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toMatch(/catchmentRouting/);
    });

    it("loads a recipe that declares catchmentRouting alongside a mapped webhook", async () => {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), "recipes-test-"));
      tempRoots.push(root);
      await writeFlatRecipe(root, "catchment-form", {
        catchmentRouting: {
          coordinatesField: "details.coordinates",
          parishField: "details.parish",
        },
        processors: [
          {
            type: "webhook",
            config: {
              mapping: {
                programmeCode: "SOME_CODE",
                applicant: {
                  name: "details.name",
                  email: "details.email",
                  phone: "details.phone",
                },
              },
            },
          },
        ],
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findByFormId({ formId: "catchment-form" })).not.toBeNull();
    });
  });

  describe("dev hot-reload watching", () => {
    const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

    afterEach(() => {
      process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    });

    function watcherOf(loader: RecipeFileLoaderService): unknown {
      return (loader as unknown as { watcher: unknown }).watcher;
    }

    it("starts a watcher and reloads when a recipe changes (development)", async () => {
      process.env.NODE_ENV = "development";
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);
      loaders.push(loader);

      await loader.onModuleInit();
      expect(watcherOf(loader)).toBeDefined();
      expect(
        loader.findByFormId({ formId: "passport-renewal" }),
      ).not.toBeNull();
      expect(loader.findByFormId({ formId: "drivers-licence" })).toBeNull();

      // Drop a new canonical recipe into the watched tree; the watcher should
      // pick it up and reload without another explicit loadAll() call.
      await writeFlatRecipe(root, "drivers-licence");

      await waitFor(
        () => loader.findByFormId({ formId: "drivers-licence" }) !== null,
      );
      expect(loader.findByFormId({ formId: "drivers-licence" })?.formId).toBe(
        "drivers-licence",
      );
    });

    it("does not start a watcher outside development", async () => {
      process.env.NODE_ENV = "test";
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);
      loaders.push(loader);

      await loader.onModuleInit();

      expect(watcherOf(loader)).toBeUndefined();
    });

    it("warns and does not throw when the recipes dir cannot be watched", async () => {
      process.env.NODE_ENV = "development";
      const warnSpy = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      mockWatchOverride = () => {
        throw new Error("ENOENT: no such file or directory");
      };
      const loader = new RecipeFileLoaderService(
        path.join(os.tmpdir(), "recipes-does-not-exist-xyz"),
      );
      loaders.push(loader);

      try {
        await expect(loader.onModuleInit()).resolves.not.toThrow();
        expect(watcherOf(loader)).toBeUndefined();
        expect(warnSpy).toHaveBeenCalled();
      } finally {
        mockWatchOverride = undefined;
        warnSpy.mockRestore();
      }
    });

    it("onModuleDestroy is safe when no watcher was started", () => {
      const loader = new RecipeFileLoaderService("/unused");
      expect(() => loader.onModuleDestroy()).not.toThrow();
    });

    it("ignores non-.json change events", () => {
      const root = "/unused";
      const loader = new RecipeFileLoaderService(root);
      const scheduleSpy = vi.spyOn(
        loader as unknown as { scheduleReload: () => void },
        "scheduleReload",
      );

      const handle = (
        loader as unknown as {
          handleWatchEvent: (f: string | null) => void;
        }
      ).handleWatchEvent.bind(loader);

      handle("notes.txt");
      expect(scheduleSpy).not.toHaveBeenCalled();

      handle("passport-renewal.json");
      handle(null);
      expect(scheduleSpy).toHaveBeenCalledTimes(2);
    });
  });

  // CWE-22 defense-in-depth. `fs.readdir` already returns leaf names, but the
  // loader pipes every entry through `isLeafName` before constructing a path,
  // so any future input source that reaches the same code path (an env-
  // configured root, an operator-editable manifest, etc.) cannot smuggle
  // traversal segments through `path.join`. This unit-tests the guard
  // directly; integration follows by the loader applying it on every entry.
  // The #1646/#1835 visibility gate (public-only default, includeNonPublic
  // authoring mode) moved up into FormDefinitionsService (#1896) — see
  // "findAll stamps every recipe's visibility, unfiltered" above. The loader
  // itself no longer filters or gates; it stays the raw (formId, visibility)
  // source for both the public list and the preview/draft single-form path.
  describe("findByFormId resolves any visibility (gate is applied by the service, not the loader)", () => {
    it("still resolves a non-public recipe via findByFormId", async () => {
      const root = await newRoot({});
      await writeFlatRecipe(root, "preview-form", {
        meta: { visibility: "preview" },
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.findByFormId({ formId: "preview-form" })).not.toBeNull();
    });
  });

  describe("fileHashes and replaceAll (#3214)", () => {
    it("keeps the SHA-256 of each file's text as written", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
        "drivers-licence": "valid-recipe.json",
      });
      const text = await fs.readFile(
        path.join(root, "passport-renewal.json"),
        "utf8",
      );
      // The same recipe with different spacing is a different text.
      await fs.writeFile(
        path.join(root, "drivers-licence.json"),
        JSON.stringify(
          JSON.parse(
            await fs.readFile(path.join(root, "drivers-licence.json"), "utf8"),
          ),
        ),
      );
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      const hashes = new Map(
        loader.fileHashes().map((file) => [file.formId, file.sha256]),
      );
      expect([...hashes.keys()].sort()).toEqual([
        "drivers-licence",
        "passport-renewal",
      ]);
      expect(hashes.get("passport-renewal")).toBe(
        createHash("sha256").update(text).digest("hex"),
      );
      expect(hashes.get("drivers-licence")).not.toBe(
        hashes.get("passport-renewal"),
      );
    });

    it("has no hash for a file it refused, or for a missing root", async () => {
      const root = await newRoot({ "passport-renewal": "valid-recipe.json" });
      await writeFlatRecipe(root, "broken-form", { title: "" });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();

      expect(loader.fileHashes().map((file) => file.formId)).toEqual([
        "passport-renewal",
      ]);

      const missing = new RecipeFileLoaderService(
        path.join(os.tmpdir(), "recipes-does-not-exist-xyz"),
      );
      await missing.loadAll();
      expect(missing.fileHashes()).toEqual([]);
    });

    it("serves an installed set in place of the files, and still describes the files", async () => {
      const root = await newRoot({
        "passport-renewal": "valid-recipe.json",
        "drivers-licence": "valid-recipe.json",
      });
      const loader = new RecipeFileLoaderService(root);
      await loader.loadAll();
      const fileHashes = loader.fileHashes();
      const installed = new Map([
        [
          "passport-renewal",
          {
            ...loader.findByFormId({ formId: "passport-renewal" })!,
            title: "Installed",
          },
        ],
      ]);

      loader.replaceAll(installed);
      installed.clear();

      expect(loader.findAll().map((form) => [form.formId, form.title])).toEqual(
        [["passport-renewal", "Installed"]],
      );
      expect(loader.findByFormId({ formId: "drivers-licence" })).toBeNull();
      expect(loader.fileHashes()).toEqual(fileHashes);
    });
  });

  describe("stopWatching (#3214)", () => {
    const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

    afterEach(() => {
      process.env.NODE_ENV = ORIGINAL_NODE_ENV;
    });

    it("closes the watcher and drops a pending reload, so an installed set stays", async () => {
      process.env.NODE_ENV = "development";
      const root = await newRoot({ "passport-renewal": "valid-recipe.json" });
      const loader = new RecipeFileLoaderService(root);
      loaders.push(loader);
      await loader.onModuleInit();
      const loadAll = vi.spyOn(loader, "loadAll");
      // A change the watcher has seen but not yet reloaded.
      (
        loader as unknown as { handleWatchEvent: (f: string | null) => void }
      ).handleWatchEvent("passport-renewal.json");

      loader.stopWatching();
      loader.replaceAll(new Map());
      await writeFlatRecipe(root, "drivers-licence");
      await new Promise((resolve) => setTimeout(resolve, 400));

      expect(
        (loader as unknown as { watcher: unknown }).watcher,
      ).toBeUndefined();
      expect(loadAll).not.toHaveBeenCalled();
      expect(loader.findAll()).toEqual([]);
    });
  });

  describe("parseRecipe (#3214)", () => {
    const validRecipe = async (overrides: Record<string, unknown> = {}) => {
      const { version: _version, ...base } = JSON.parse(
        await fs.readFile(
          path.join(FIXTURES_ROOT, "valid-recipe.json"),
          "utf8",
        ),
      );
      return { ...base, ...overrides };
    };

    it("returns a recipe that passes, named in errors by its form id unless told its source", async () => {
      const recipe = await validRecipe();

      expect(parseRecipe(recipe, "passport-renewal").formId).toBe(
        "passport-renewal",
      );
      expect(() =>
        parseRecipe({ title: "No form id" }, "passport-renewal"),
      ).toThrow(/Recipe "passport-renewal" failed validation/);
      expect(() =>
        parseRecipe({}, "passport-renewal", "passport-renewal from api_v2"),
      ).toThrow(/Recipe passport-renewal from api_v2 failed validation/);
    });

    it("refuses a recipe stored under a name that isn't its formId", async () => {
      const recipe = await validRecipe();

      expect(() => parseRecipe(recipe, "drivers-licence")).toThrow(
        'name "drivers-licence" does not match recipe.formId "passport-renewal"',
      );
    });

    it("refuses catchmentRouting with no webhook mapping.programmeCode", async () => {
      const recipe = await validRecipe({
        catchmentRouting: {
          coordinatesField: "details.coordinates",
          parishField: "details.parish",
        },
      });

      expect(() => parseRecipe(recipe, "passport-renewal")).toThrow(
        /catchmentRouting/,
      );
    });
  });

  describe("v1 and v2 side by side (#49)", () => {
    /** The worked example, changed by `edit`, written as `name`.json. */
    async function writeV2(
      root: string,
      name: string,
      edit: (definition: Record<string, any>) => void = () => {},
    ): Promise<void> {
      const definition = await v2Definition();
      edit(definition);
      await fs.writeFile(
        path.join(root, `${name}.json`),
        JSON.stringify(definition),
      );
    }

    it("loads a v2 file beside a v1 one, lists it from its settings and hashes it", async () => {
      const root = await newRoot({ "passport-renewal": "valid-recipe.json" });
      await writeV2(root, V2_ID, (definition) => {
        definition.settings = {
          ...definition.settings,
          visibility: "maintenance",
          closingDateTime: "2027-01-31T23:59:00-04:00",
          contact: { title: "Environmental Health" },
        };
      });
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(
        loader.findAll().sort((a, b) => a.formId.localeCompare(b.formId)),
      ).toEqual([
        {
          formId: V2_ID,
          title:
            "Apply to Environmental Health for an offensive matter licence to move sewage and other harmful waste",
          version: "",
          category: "Environmental Health",
          visibility: "maintenance",
          closingDateTime: "2027-01-31T23:59:00-04:00",
        },
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "",
          visibility: "public",
        },
      ]);
      expect(
        loader
          .fileHashes()
          .map((file) => file.formId)
          .sort(),
      ).toEqual([V2_ID, "passport-renewal"]);
      expect(errorSpy).not.toHaveBeenCalled();
    });

    it("resolves no recipe for a v2 form, so nothing reads it as v1 until #57", async () => {
      const root = await newRoot({ "passport-renewal": "valid-recipe.json" });
      await writeV2(root, V2_ID);
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findAll().map((form) => form.formId)).toContain(V2_ID);
      expect(loader.findByFormId({ formId: V2_ID })).toBeNull();
      expect(loader.findByFormId({ formId: "passport-renewal" })?.formId).toBe(
        "passport-renewal",
      );
      expect(loader.findV2ByFormId({ formId: "passport-renewal" })).toBeNull();
      expect(loader.findV2ByFormId({ formId: V2_ID })?.id).toBe(V2_ID);
      expect(loader.findV2ByFormId({ formId: "ghost" })).toBeNull();
    });

    it("resolves a v2 form through findV2ByFormId, and never a v1 recipe (#55)", async () => {
      const root = await newRoot({ "passport-renewal": "valid-recipe.json" });
      await writeV2(root, V2_ID);
      const loader = new RecipeFileLoaderService(root);

      await loader.loadAll();

      expect(loader.findV2ByFormId({ formId: V2_ID })?.id).toBe(V2_ID);
      expect(loader.findV2ByFormId({ formId: "passport-renewal" })).toBeNull();
      expect(loader.findV2ByFormId({ formId: "ghost" })).toBeNull();
    });

    it.each<
      [string, string, (definition: Record<string, any>) => void, RegExp]
    >([
      [
        "a wrong schemaVersion",
        V2_ID,
        (d) => (d.schemaVersion = 3),
        /failed validation/,
      ],
      [
        "two pages with one id",
        V2_ID,
        (d) => (d.steps[1].id = d.steps[0].id),
        /failed validation/,
      ],
      [
        "an id that isn't its name",
        "another-form",
        () => {},
        /name "another-form" does not match definition.id/,
      ],
      [
        // v1's catchment boot check, which v2 keeps in the CAMS schema.
        "catchment routing and no programme code",
        V2_ID,
        (d) => delete d.processors[1].config.programmeCode,
        /failed validation[\s\S]*programmeCode/,
      ],
      [
        // Incomplete routing (#82): each is an answer the routing reads.
        "catchment routing and no parish",
        V2_ID,
        (d) => delete d.processors[1].config.catchmentRouting.parish,
        /failed validation[\s\S]*parish/,
      ],
      [
        "catchment routing from a question it doesn't have",
        V2_ID,
        (d) => (d.processors[1].config.catchmentRouting.coordinates = "nobody"),
        /unknown-reference at processors\.1\.config\.catchmentRouting\.coordinates/,
      ],
      [
        // Its parish moved onto business-details, which starts hidden.
        "catchment routing from a parish an applicant may not see",
        V2_ID,
        (d) => d.steps[3].elements.push(...d.steps[4].elements.splice(2, 1)),
        /catchment-target at processors\.1\.config\.catchmentRouting\.parish/,
      ],
      [
        "a rule action the API doesn't serve yet",
        V2_ID,
        (d) =>
          d.logic[0].actions.push({
            type: "goTo",
            from: "applying-for",
            target: "check-your-answers",
          }),
        /uses goTo, which the API doesn't serve yet/,
      ],
      [
        // The definition validator (#151) logs each issue's code and path.
        "a condition on a question it doesn't have",
        V2_ID,
        (d) => (d.logic[0].when.conditions[0].question = "nobody"),
        /unknown-reference at logic\.0\.when\.conditions\.0/,
      ],
      [
        "an override for a rule its component lacks",
        V2_ID,
        (d) =>
          (d.steps[1].elements[4].overrides.validation = {
            minLength: { message: "Too short" },
          }),
        /override-unknown-id at steps\.1\.elements\.4\.overrides\.validation\.minLength/,
      ],
      [
        "two validator issues, each logged",
        V2_ID,
        (d) => {
          d.logic[0].when.conditions[0].question = "nobody";
          d.steps[1].elements[4].overrides.validation = {
            minLength: { message: "Too short" },
          };
        },
        /override-unknown-id at steps\.1\.elements\.4\S*: [^;]+; unknown-reference at logic\.0\.when\.conditions\.0/,
      ],
    ])(
      "refuses a v2 file with %s, and still loads the v1 one",
      async (_name, name, edit, message) => {
        const root = await newRoot({ "passport-renewal": "valid-recipe.json" });
        await writeV2(root, name, edit);
        const loader = new RecipeFileLoaderService(root);

        await loader.loadAll();

        expect(loader.findAll().map((form) => form.formId)).toEqual([
          "passport-renewal",
        ]);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringMatching(message));
      },
    );

    it("parses a document as the format its schemaVersion says", async () => {
      const { version: _version, ...recipe } = JSON.parse(
        await fs.readFile(
          path.join(FIXTURES_ROOT, "valid-recipe.json"),
          "utf8",
        ),
      );
      const definition = await v2Definition();

      expect(parseDefinition(recipe, "passport-renewal")).toEqual(
        parseRecipe(recipe, "passport-renewal"),
      );
      expect(parseDefinition(definition, V2_ID)).toMatchObject({
        schemaVersion: 2,
        id: V2_ID,
      });
      // Any schemaVersion reads as v2, so a v1 recipe carrying one is refused
      // rather than read as v1 with the key dropped.
      expect(() =>
        parseDefinition({ ...recipe, schemaVersion: 1 }, "passport-renewal"),
      ).toThrow(/Definition "passport-renewal" failed validation/);
      expect(() => parseDefinition({}, V2_ID, `${V2_ID} from api_v2`)).toThrow(
        `Recipe ${V2_ID} from api_v2 failed validation`,
      );
    });
  });

  describe("isLeafName", () => {
    it.each<[string, boolean]>([
      ["passport-renewal", true],
      ["1.0.0.json", true],
      ["weird but legal name", true],
      ["", false],
      [".", false],
      ["..", false],
      ["../escape", false],
      ["../etc/passwd", false],
      ["foo/bar", false],
      ["/abs/path", false],
      ["nested/sub", false],
    ])("isLeafName(%j) === %j", (name, expected) => {
      expect(isLeafName(name)).toBe(expected);
    });
  });
});
