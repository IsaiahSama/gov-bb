import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { vi, type Mock } from "vitest";
import { EmailBodyBuilder } from "@/email/email-body.builder";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { RegistryService } from "@/registry/registry.service";
import {
  ApiV2RecipesService,
  compareRecipeTextHashes,
} from "./api-v2-recipes.service";
import { FormDefinitionsService } from "./form-definitions.service";
import { RecipeFileLoaderService } from "./recipe-file-loader.service";
import { V2_ID, v2Definition } from "./__fixtures__/v2-definition";

// Spied, not replaced, to see which definitions the v2 path hydrates.
vi.mock("@/registry/hydrate-definition", { spy: true });

const FIXTURES_ROOT = path.join(__dirname, "__fixtures__");
const REAL_RECIPES_ROOT = path.join(__dirname, "recipes");
const REFRESH_MS = 60_000;

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** A ConfigService stub; unset keys fall back to the caller's default. */
const configWith = (values: Record<string, string>) =>
  ({
    get: (key: string, fallback?: string) => values[key] ?? fallback,
  }) as never as ConfigService;

const remote = (mode: "shadow" | "api_v2") =>
  configWith({
    RECIPE_SOURCE: mode,
    FORM_RECIPES_URL: "https://api-v2.example.invalid/v2/",
    FORM_RECIPES_SECRET: "recipes-key",
  });

/** The real registry over a database with no custom components. */
const registryWithBuiltins = () =>
  new RegistryService({ find: async () => [] } as never);

interface StoredRecipe {
  form_id: string;
  sha256: string;
  recipe: unknown;
}

const answer = (forms: StoredRecipe[], etag = '"one"') =>
  new Response(JSON.stringify({ forms }), {
    status: 200,
    headers: { "content-type": "application/json", etag },
  });
const notChanged = (etag = '"one"') =>
  new Response(null, { status: 304, headers: { etag } });

describe("compareRecipeTextHashes", () => {
  it("names what api_v2 lacks, what differs and what it has extra, each in form order", () => {
    expect(
      compareRecipeTextHashes(
        [
          { formId: "b-form", sha256: "bbb" },
          { formId: "a-form", sha256: "aaa" },
          { formId: "c-form", sha256: "ccc" },
        ],
        [
          { formId: "c-form", sha256: "ccc" },
          { formId: "b-form", sha256: "changed" },
          { formId: "z-form", sha256: "zzz" },
        ],
      ),
    ).toEqual({
      missingFromApiV2: ["a-form"],
      differing: ["b-form"],
      extraInApiV2: ["z-form"],
    });
  });
});

describe("ApiV2RecipesService", () => {
  let tempRoots: string[];
  let services: ApiV2RecipesService[];
  let fetchMock: Mock<typeof fetch>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    tempRoots = [];
    services = [];
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);
    errorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
  });

  afterEach(async () => {
    for (const service of services) service.onModuleDestroy();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const root of tempRoots) {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  /** The text of a recipe file for `formId`, from the valid fixture. */
  async function recipeText(
    formId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    const { version: _version, ...base } = JSON.parse(
      await fs.readFile(path.join(FIXTURES_ROOT, "valid-recipe.json"), "utf8"),
    );
    return JSON.stringify({ ...base, formId, ...overrides }, null, 2) + "\n";
  }

  /** A loader over a temporary recipes root holding `texts`, already loaded. */
  async function loaderOver(
    texts: Record<string, string>,
  ): Promise<RecipeFileLoaderService> {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "api-v2-recipes-"));
    tempRoots.push(root);
    for (const [formId, text] of Object.entries(texts)) {
      await fs.writeFile(path.join(root, `${formId}.json`), text);
    }
    const loader = new RecipeFileLoaderService(root);
    await loader.loadAll();
    return loader;
  }

  const stored = (formId: string, text: string): StoredRecipe => ({
    form_id: formId,
    sha256: sha256(text),
    recipe: JSON.parse(text),
  });

  function serviceOver(
    loader: RecipeFileLoaderService,
    config: ConfigService,
    registry: RegistryService = registryWithBuiltins(),
  ): ApiV2RecipesService {
    const service = new ApiV2RecipesService(
      loader,
      registry,
      config,
      new EventEmitter2(),
    );
    services.push(service);
    return service;
  }

  /** Start the service and let its first read finish. */
  async function started(service: ApiV2RecipesService): Promise<void> {
    vi.useFakeTimers();
    service.onApplicationBootstrap();
    await vi.advanceTimersByTimeAsync(0);
  }

  const nextRead = () => vi.advanceTimersByTimeAsync(REFRESH_MS);

  const titlesServed = (loader: RecipeFileLoaderService) =>
    Object.fromEntries(
      loader.findAll().map((form) => [form.formId, form.title]),
    );

  describe("in files mode", () => {
    it("makes no request and reports its mode", async () => {
      const loader = await loaderOver({ permit: await recipeText("permit") });
      const service = serviceOver(loader, configWith({}));

      await started(service);
      await nextRead();

      expect(fetchMock).not.toHaveBeenCalled();
      expect(service.status()).toEqual({
        mode: "files",
        lastSuccessfulReadAt: null,
        lastFailure: null,
        installed: null,
        differences: null,
      });
    });

    it("warns about a value it doesn't know, and serves the files", async () => {
      const warn = vi
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => {});
      const loader = await loaderOver({ permit: await recipeText("permit") });
      for (const known of ["files", "shadow", "api_v2"]) {
        serviceOver(loader, configWith({ RECIPE_SOURCE: known }));
      }
      serviceOver(loader, configWith({}));
      expect(warn).not.toHaveBeenCalled();

      const service = serviceOver(
        loader,
        configWith({ RECIPE_SOURCE: "api-v2" }),
      );
      await started(service);

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("RECIPE_SOURCE=api-v2"),
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(service.status().mode).toBe("files");
    });
  });

  describe("the request", () => {
    it("asks api_v2 with the recipes key and a time limit, follows no redirect, and sends the ETag once it has used a set", async () => {
      const text = await recipeText("permit");
      const loader = await loaderOver({ permit: text });
      const service = serviceOver(loader, remote("api_v2"));
      fetchMock
        .mockResolvedValueOnce(answer([stored("permit", text)], '"first"'))
        .mockResolvedValueOnce(notChanged('"first"'));

      await started(service);
      await nextRead();

      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe("https://api-v2.example.invalid/v2/form-recipes");
      expect(new Headers(init?.headers).get("x-form-recipes-token")).toBe(
        "recipes-key",
      );
      expect(new Headers(init?.headers).has("if-none-match")).toBe(false);
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      // A redirect would carry the key to wherever it points.
      expect(init?.redirect).toBe("error");
      expect(
        new Headers(fetchMock.mock.calls[1]![1]?.headers).get("if-none-match"),
      ).toBe('"first"');
    });
  });

  describe("the loop", () => {
    it("keeps serving the files when the first read fails, then succeeds on the next", async () => {
      const text = await recipeText("permit", { title: "From the file" });
      const loader = await loaderOver({ permit: text });
      const service = serviceOver(loader, remote("api_v2"));
      const fromApiV2 = await recipeText("permit", { title: "From api_v2" });
      fetchMock
        .mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
        .mockResolvedValueOnce(answer([stored("permit", fromApiV2)]));
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);

      try {
        await started(service);

        expect(titlesServed(loader)).toEqual({ permit: "From the file" });
        expect(service.status()).toMatchObject({
          lastSuccessfulReadAt: null,
          lastFailure: { message: "connect ECONNREFUSED" },
          installed: null,
        });
        expect(errorSpy).toHaveBeenCalledWith(
          expect.stringContaining("connect ECONNREFUSED"),
        );

        await nextRead();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(titlesServed(loader)).toEqual({ permit: "From api_v2" });
        expect(service.status()).toMatchObject({
          installed: { forms: 1 },
        });
        expect(service.status().lastSuccessfulReadAt).not.toBeNull();
        expect(unhandled).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    });

    it("gives up on a read after five seconds, keeps the files and reads again", async () => {
      const loader = await loaderOver({ permit: await recipeText("permit") });
      const service = serviceOver(loader, remote("api_v2"));
      const deadline = new AbortController();
      const timeout = vi
        .spyOn(AbortSignal, "timeout")
        .mockReturnValue(deadline.signal);
      fetchMock.mockImplementation(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal!.reason),
            ),
          ),
      );

      await started(service);
      expect(timeout).toHaveBeenCalledWith(5_000);
      deadline.abort(new DOMException("timed out", "TimeoutError"));
      await vi.advanceTimersByTimeAsync(0);

      expect(service.status()).toMatchObject({
        lastFailure: { message: "timed out" },
        installed: null,
      });
      await nextRead();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("reads once a minute, one read at a time", async () => {
      const text = await recipeText("permit");
      const loader = await loaderOver({ permit: text });
      const service = serviceOver(loader, remote("api_v2"));
      fetchMock.mockImplementation(async () =>
        answer([stored("permit", text)]),
      );

      await started(service);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(REFRESH_MS - 1);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("schedules nothing more once the module is destroyed, even mid-read", async () => {
      const text = await recipeText("permit");
      const loader = await loaderOver({ permit: text });
      const service = serviceOver(loader, remote("api_v2"));
      let finishRead!: (response: Response) => void;
      fetchMock.mockReturnValueOnce(
        new Promise<Response>((resolve) => {
          finishRead = resolve;
        }),
      );

      await started(service);
      service.onModuleDestroy();
      finishRead(answer([stored("permit", text)]));
      await vi.advanceTimersByTimeAsync(REFRESH_MS * 3);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("a whole checked set or nothing", () => {
    /** Reads `first`, then a good set; says what was served after each. */
    async function afterRejected(first: () => Promise<Response> | Response) {
      const good = await recipeText("permit", { title: "From api_v2" });
      const loader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
        licence: await recipeText("licence", { title: "Licence file" }),
      });
      const service = serviceOver(loader, remote("api_v2"));
      fetchMock
        .mockImplementationOnce(async () => first())
        .mockResolvedValueOnce(answer([stored("permit", good)], '"good"'));

      await started(service);
      const servedAfterRejected = titlesServed(loader);
      const statusAfterRejected = service.status();
      await nextRead();

      return {
        servedAfterRejected,
        statusAfterRejected,
        secondRequest: new Headers(fetchMock.mock.calls[1]![1]?.headers),
        servedAfterGood: titlesServed(loader),
      };
    }
    const FILES = { permit: "From the file", licence: "Licence file" };

    it("installs nothing when one recipe fails its checks, and asks for the full set again", async () => {
      const good = await recipeText("permit", { title: "From api_v2" });
      const bad = await recipeText("licence", { title: "" });

      const result = await afterRejected(() =>
        answer([stored("permit", good), stored("licence", bad)], '"bad"'),
      );

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected).toMatchObject({
        installed: null,
        lastSuccessfulReadAt: null,
      });
      expect(result.statusAfterRejected.lastFailure?.message).toMatch(
        /licence/,
      );
      expect(result.secondRequest.has("if-none-match")).toBe(false);
      expect(result.servedAfterGood).toEqual({ permit: "From api_v2" });
    });

    it("installs nothing when a recipe is stored under another form's name", async () => {
      const text = await recipeText("permit");

      const result = await afterRejected(() =>
        answer([{ ...stored("permit", text), form_id: "licence" }]),
      );

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected.lastFailure?.message).toMatch(
        /does not match/,
      );
    });

    it("installs nothing when a recipe names a registry component this build lacks", async () => {
      const unknownRef = await recipeText("licence", {
        steps: [
          {
            stepId: "details",
            title: "Details",
            elements: [{ ref: "components/not-in-this-build" }],
          },
        ],
      });
      const good = await recipeText("permit");

      const result = await afterRejected(() =>
        answer([stored("permit", good), stored("licence", unknownRef)]),
      );

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected.lastFailure?.message).toMatch(
        /not-in-this-build/,
      );
      expect(result.secondRequest.has("if-none-match")).toBe(false);
    });

    it.each([
      ["a refused key", () => new Response("{}", { status: 401 }), /401/],
      [
        "a timeout",
        () => Promise.reject(new DOMException("timed out", "TimeoutError")),
        /timed out/,
      ],
      [
        "a body that isn't JSON",
        () => new Response("<html>", { status: 200 }),
        /JSON|Unexpected/i,
      ],
      [
        "a body that isn't a recipe set",
        () => new Response(JSON.stringify({ pages: [] }), { status: 200 }),
        /forms/,
      ],
      [
        "a redirect",
        () =>
          Promise.reject(
            new TypeError("fetch failed", {
              cause: new Error("unexpected redirect"),
            }),
          ),
        /fetch failed: unexpected redirect/,
      ],
      [
        // As Node reports it when a host name's addresses all refuse.
        "a refusal from every address",
        () =>
          Promise.reject(
            new TypeError("fetch failed", {
              cause: Object.assign(new AggregateError([], ""), {
                code: "ECONNREFUSED",
              }),
            }),
          ),
        /^fetch failed: ECONNREFUSED$/,
      ],
      ["an empty list", () => answer([]), /no recipes/],
      ["a 304 before any set was used", () => notChanged(), /304/],
    ])("keeps what was served after %s", async (_name, first, message) => {
      const result = await afterRejected(first);

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected.installed).toBeNull();
      expect(result.statusAfterRejected.lastFailure?.message).toMatch(message);
      expect(result.servedAfterGood).toEqual({ permit: "From api_v2" });
    });

    it("keeps what was served after the same form twice", async () => {
      const text = await recipeText("permit");

      const result = await afterRejected(() =>
        answer([stored("permit", text), stored("permit", text)]),
      );

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected.lastFailure?.message).toMatch(/twice/);
    });

    it("keeps what was served when the registry can't be read", async () => {
      const text = await recipeText("permit", { title: "From api_v2" });
      const loader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
      });
      const registry = {
        hydrateForm: vi.fn().mockRejectedValue(new Error("database is down")),
      } as never as RegistryService;
      const service = serviceOver(loader, remote("api_v2"), registry);
      fetchMock.mockResolvedValueOnce(answer([stored("permit", text)]));

      await started(service);

      expect(titlesServed(loader)).toEqual({ permit: "From the file" });
      expect(service.status().lastFailure?.message).toBe("database is down");
    });

    it("installs nothing when a v2 definition fails its checks (#49)", async () => {
      const good = await recipeText("permit");
      const malformed = JSON.stringify(
        await v2Definition({ settings: { visibility: "public" } }),
      );

      const result = await afterRejected(() =>
        answer([stored("permit", good), stored(V2_ID, malformed)]),
      );

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected.lastFailure?.message).toContain(
        `Definition ${V2_ID} from api_v2 failed validation`,
      );
      expect(result.secondRequest.has("if-none-match")).toBe(false);
      expect(result.servedAfterGood).toEqual({ permit: "From api_v2" });
    });

    it("installs nothing when a v2 definition fails the definition validator (#151)", async () => {
      const good = await recipeText("permit");
      const definition = await v2Definition();
      definition.logic[0].when.conditions[0].question = "nobody";

      const result = await afterRejected(() =>
        answer([
          stored("permit", good),
          stored(V2_ID, JSON.stringify(definition)),
        ]),
      );

      expect(result.servedAfterRejected).toEqual(FILES);
      expect(result.statusAfterRejected.lastFailure?.message).toContain(
        `Definition ${V2_ID} from api_v2: unknown-reference at logic.0.when.conditions.0`,
      );
    });
  });

  describe("in api_v2 mode", () => {
    it("installs a set that mixes v1 and v2 definitions, trial-hydrating each with its own path (#49, #53)", async () => {
      const loader = await loaderOver({ permit: await recipeText("permit") });
      const registry = registryWithBuiltins();
      const hydrateForm = vi.spyOn(registry, "hydrateForm");
      vi.mocked(hydrateDefinition).mockClear();
      const service = serviceOver(loader, remote("api_v2"), registry);
      const v1 = await recipeText("permit", { title: "From api_v2" });
      const definition = await v2Definition();
      fetchMock.mockResolvedValueOnce(
        answer([
          stored("permit", v1),
          stored(V2_ID, JSON.stringify(definition)),
        ]),
      );

      await started(service);

      expect(titlesServed(loader)).toEqual({
        permit: "From api_v2",
        [V2_ID]: definition.title,
      });
      expect(service.status()).toMatchObject({
        installed: { forms: 2 },
        lastFailure: null,
      });
      // Only v1's path reads the custom components.
      expect(hydrateForm).toHaveBeenCalledTimes(1);
      expect(hydrateForm.mock.calls[0]![0]).toMatchObject({ formId: "permit" });
      expect(hydrateDefinition).toHaveBeenCalledTimes(1);
      expect(vi.mocked(hydrateDefinition).mock.calls[0]![0]).toMatchObject({
        id: V2_ID,
      });
    });

    it("serves the set from api_v2, without a form the set no longer has", async () => {
      const loader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
        retired: await recipeText("retired"),
      });
      const service = serviceOver(loader, remote("api_v2"));
      const fromApiV2 = await recipeText("permit", { title: "From api_v2" });
      const added = await recipeText("new-form", { title: "New" });
      fetchMock.mockResolvedValueOnce(
        answer([stored("permit", fromApiV2), stored("new-form", added)]),
      );

      await started(service);

      expect(titlesServed(loader)).toEqual({
        permit: "From api_v2",
        "new-form": "New",
      });
      expect(loader.findByFormId({ formId: "retired" })).toBeNull();
      expect(service.status()).toMatchObject({
        mode: "api_v2",
        installed: { forms: 2 },
        lastFailure: null,
        differences: null,
      });
    });

    it("keeps the installed set when api_v2 says nothing changed, and when it later fails", async () => {
      const loader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
      });
      const service = serviceOver(loader, remote("api_v2"));
      const fromApiV2 = await recipeText("permit", { title: "From api_v2" });
      fetchMock
        .mockResolvedValueOnce(answer([stored("permit", fromApiV2)]))
        .mockResolvedValueOnce(notChanged())
        .mockRejectedValueOnce(new Error("socket hang up"));

      await started(service);
      const installedAt = service.status().installed?.at;
      await nextRead();
      await nextRead();

      expect(titlesServed(loader)).toEqual({ permit: "From api_v2" });
      expect(service.status()).toMatchObject({
        installed: { forms: 1, at: installedAt },
        lastFailure: { message: "socket hang up" },
      });
    });

    it("stops the development file watcher, so a file edit can't replace the set", async () => {
      const loader = await loaderOver({ permit: await recipeText("permit") });
      const stopWatching = vi.spyOn(loader, "stopWatching");
      fetchMock.mockResolvedValue(notChanged());

      await started(serviceOver(loader, remote("api_v2")));

      expect(stopWatching).toHaveBeenCalledTimes(1);
    });

    it("installs after a slow file load, which can't then overwrite it", async () => {
      const fromApiV2 = await recipeText("permit", { title: "From api_v2" });
      fetchMock.mockImplementation(async () =>
        answer([stored("permit", fromApiV2)]),
      );
      const fileLoader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
      });
      const loadFiles = fileLoader.loadAll.bind(fileLoader);
      vi.spyOn(fileLoader, "loadAll").mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
        await loadFiles();
      });
      const moduleRef = await Test.createTestingModule({
        imports: [EventEmitterModule.forRoot()],
        providers: [
          ApiV2RecipesService,
          { provide: RecipeFileLoaderService, useValue: fileLoader },
          { provide: RegistryService, useValue: registryWithBuiltins() },
          { provide: ConfigService, useValue: remote("api_v2") },
        ],
      }).compile();
      const service = moduleRef.get(ApiV2RecipesService);
      services.push(service);

      await moduleRef.init();
      await vi.waitFor(() => expect(service.status().installed).not.toBeNull());
      await new Promise((resolve) => setTimeout(resolve, 200));

      expect(titlesServed(fileLoader)).toEqual({ permit: "From api_v2" });
      await moduleRef.close();
    });

    /**
     * The email builder beside a started service over `loader`. Its stand-in
     * FormDefinitionsService reads the loader, then waits for `afterRead`, as
     * the real one waits for the database.
     */
    async function emailsOver(
      loader: RecipeFileLoaderService,
      afterRead: () => Promise<void> = async () => {},
    ) {
      const moduleRef = await Test.createTestingModule({
        imports: [EventEmitterModule.forRoot()],
        providers: [
          ApiV2RecipesService,
          EmailBodyBuilder,
          { provide: RecipeFileLoaderService, useValue: loader },
          { provide: RegistryService, useValue: registryWithBuiltins() },
          { provide: ConfigService, useValue: remote("api_v2") },
          {
            provide: FormDefinitionsService,
            useValue: {
              findByFormId: async ({ formId }: { formId: string }) => {
                const recipe = loader.findByFormId({ formId });
                await afterRead();
                return recipe;
              },
            },
          },
        ],
      }).compile();
      services.push(moduleRef.get(ApiV2RecipesService));

      vi.useFakeTimers();
      await moduleRef.init();
      await vi.advanceTimersByTimeAsync(0);
      return { moduleRef, emails: moduleRef.get(EmailBodyBuilder) };
    }

    it("makes the email builder read a form again once it installs a set", async () => {
      const loader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
      });
      const fromApiV2 = await recipeText("permit", { title: "From api_v2" });
      fetchMock
        .mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
        .mockResolvedValueOnce(answer([stored("permit", fromApiV2)]));
      const { moduleRef, emails } = await emailsOver(loader);

      expect((await emails.resolveContract("permit")).title).toBe(
        "From the file",
      );

      await nextRead();

      expect((await emails.resolveContract("permit")).title).toBe(
        "From api_v2",
      );
      await moduleRef.close();
    });

    it("doesn't let an email that read a form before an install keep it", async () => {
      const loader = await loaderOver({
        permit: await recipeText("permit", { title: "From the file" }),
      });
      const fromApiV2 = await recipeText("permit", { title: "From api_v2" });
      fetchMock
        .mockRejectedValueOnce(new Error("connect ECONNREFUSED"))
        .mockResolvedValueOnce(answer([stored("permit", fromApiV2)]));
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      const { moduleRef, emails } = await emailsOver(loader, () => released);

      const reading = emails.resolveContract("permit");
      await nextRead();
      release();

      // That email's submission came before the install, so it keeps what it read.
      expect((await reading).title).toBe("From the file");
      expect((await emails.resolveContract("permit")).title).toBe(
        "From api_v2",
      );
      await moduleRef.close();
    });
  });

  describe("in shadow mode", () => {
    it("reports what differs and never changes what is served", async () => {
      const permit = await recipeText("permit", { title: "From the file" });
      const loader = await loaderOver({
        permit,
        licence: await recipeText("licence"),
        "files-only": await recipeText("files-only"),
      });
      const service = serviceOver(loader, remote("shadow"));
      const served = titlesServed(loader);
      // The same recipe with different spacing, a changed one and an extra.
      const respaced = JSON.stringify(JSON.parse(permit));
      fetchMock.mockResolvedValueOnce(
        answer([
          stored("permit", respaced),
          stored("licence", await recipeText("licence", { title: "Changed" })),
          stored("api-v2-only", await recipeText("api-v2-only")),
        ]),
      );

      await started(service);

      expect(service.status()).toMatchObject({
        mode: "shadow",
        installed: null,
        lastFailure: null,
        differences: {
          missingFromApiV2: ["files-only"],
          differing: ["licence", "permit"],
          extraInApiV2: ["api-v2-only"],
        },
      });
      expect(service.status().lastSuccessfulReadAt).not.toBeNull();
      expect(titlesServed(loader)).toEqual(served);
    });

    it("keeps the report through a 304 and through a failed read", async () => {
      const permit = await recipeText("permit");
      const loader = await loaderOver({ permit });
      const service = serviceOver(loader, remote("shadow"));
      fetchMock
        .mockResolvedValueOnce(
          answer([
            stored("permit", permit),
            stored("extra", await recipeText("extra")),
          ]),
        )
        .mockResolvedValueOnce(notChanged())
        .mockRejectedValueOnce(new Error("socket hang up"));
      const differences = {
        missingFromApiV2: [],
        differing: [],
        extraInApiV2: ["extra"],
      };

      await started(service);
      expect(service.status().differences).toEqual(differences);

      await nextRead();
      expect(
        new Headers(fetchMock.mock.calls[1]![1]?.headers).get("if-none-match"),
      ).toBe('"one"');
      expect(service.status().differences).toEqual(differences);

      await nextRead();
      expect(service.status()).toMatchObject({
        differences,
        lastFailure: { message: "socket hang up" },
      });
    });

    it("reports no differences for a set that fails its checks, only the failure", async () => {
      const loader = await loaderOver({ permit: await recipeText("permit") });
      const service = serviceOver(loader, remote("shadow"));
      fetchMock.mockResolvedValueOnce(
        answer([stored("permit", await recipeText("permit", { title: "" }))]),
      );

      await started(service);

      expect(service.status()).toMatchObject({
        differences: null,
        lastSuccessfulReadAt: null,
      });
      expect(service.status().lastFailure?.message).toMatch(/permit/);
    });
  });

  describe("against api v1's real recipe files", () => {
    /** Every recipe file as api_v2 would return it. */
    async function everyRecipeAsStored(): Promise<StoredRecipe[]> {
      const names = (await fs.readdir(REAL_RECIPES_ROOT)).filter((name) =>
        name.endsWith(".json"),
      );
      return Promise.all(
        names.map(async (name) =>
          stored(
            name.replace(/\.json$/, ""),
            await fs.readFile(path.join(REAL_RECIPES_ROOT, name), "utf8"),
          ),
        ),
      );
    }

    it("serves every form from api_v2 exactly as it does from its file", async () => {
      const fromFiles = new RecipeFileLoaderService(REAL_RECIPES_ROOT);
      await fromFiles.loadAll();
      const loader = new RecipeFileLoaderService(REAL_RECIPES_ROOT);
      await loader.loadAll();
      const service = serviceOver(loader, remote("api_v2"));
      const forms = await everyRecipeAsStored();
      fetchMock.mockResolvedValueOnce(answer(forms));

      await started(service);

      expect(service.status()).toMatchObject({
        installed: { forms: forms.length },
        lastFailure: null,
      });
      expect(forms.length).toBeGreaterThan(50);
      for (const { form_id: formId } of forms) {
        expect(JSON.stringify(loader.findByFormId({ formId })), formId).toBe(
          JSON.stringify(fromFiles.findByFormId({ formId })),
        );
      }
      expect(JSON.stringify(loader.findAll())).toBe(
        JSON.stringify(
          forms.map(({ form_id: formId }) =>
            fromFiles.findAll().find((form) => form.formId === formId),
          ),
        ),
      );
    });

    it("reports no differences in shadow", async () => {
      const loader = new RecipeFileLoaderService(REAL_RECIPES_ROOT);
      await loader.loadAll();
      const service = serviceOver(loader, remote("shadow"));
      fetchMock.mockResolvedValueOnce(answer(await everyRecipeAsStored()));

      await started(service);

      expect(service.status()).toMatchObject({
        lastFailure: null,
        differences: { missingFromApiV2: [], differing: [], extraInApiV2: [] },
      });
    });
  });
});
