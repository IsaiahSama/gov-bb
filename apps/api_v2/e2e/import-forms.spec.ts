import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readRecipeFiles } from "../src/form-recipes";
import {
  DB,
  HAS_DATABASE,
  createScratchDatabase,
  databaseQuery,
  dropScratchDatabase,
  runToExit,
  startServer,
  type Server,
} from "./support";

/**
 * The built `import-forms` (#3212) against a database the built server has
 * migrated, with the recipe files the build copied into `dist/form-recipes`,
 * and the server's `GET /form-recipes` (#3213) over what it stored.
 */
const SECRET = "e2e-form-recipes-secret";

describe.skipIf(!HAS_DATABASE)("import-forms", () => {
  let server: Server;
  let database: string;
  // api v1's files: what the build should have copied.
  const files = readRecipeFiles();
  const formIds = files.map((file) => file.formId);

  beforeAll(async () => {
    database = await createScratchDatabase();
    server = await startServer({
      DB_NAME: database,
      FORM_RECIPES_SECRET: SECRET,
    });
  }, 60_000);

  afterAll(async () => {
    await server?.stop();
    if (database) await dropScratchDatabase(database);
  });

  const run = (args: string[] = []) =>
    runToExit(
      {
        DB_HOST: DB.host,
        DB_PORT: String(DB.port),
        DB_USERNAME: DB.user,
        DB_PASSWORD: DB.password,
        DB_NAME: database,
      },
      { script: "import-forms.js", args },
    );
  const stored = () =>
    databaseQuery(
      database,
      `select form_id, recipe::text as text from forms order by form_id collate "C"`,
    );
  const report = (mode: string, changes: Record<string, string[]>) =>
    JSON.stringify({ mode, files: files.length, ...changes });

  it("says in a dry run what it would add, and writes nothing", async () => {
    const dry = await run(["--dry-run"]);

    expect(dry.code, dry.output).toBe(0);
    expect(dry.output).toMatch(
      new RegExp(`^database: ${database} host: `, "m"),
    );
    expect(dry.output).toContain(
      report("dry-run", { added: formIds, updated: [], removed: [] }),
    );
    expect(await stored()).toEqual([]);
  });

  it("stores the build's recipes byte for byte, then finds nothing to write", async () => {
    const first = await run();

    expect(first.code, first.output).toBe(0);
    expect(first.output).toContain(
      report("import", { added: formIds, updated: [], removed: [] }),
    );
    expect(await stored()).toEqual(
      files.map((file) => ({ form_id: file.formId, text: file.text })),
    );

    const second = await run();

    expect(second.code, second.output).toBe(0);
    expect(second.output).toContain(
      report("import", { added: [], updated: [], removed: [] }),
    );
  });

  it("puts back a recipe that was changed and removes one with no file", async () => {
    const changed = formIds[0]!;
    const emptied = "{}";
    await databaseQuery(
      database,
      "update forms set recipe = $1::json, recipe_sha256 = $2 where form_id = $3",
      [emptied, createHash("sha256").update(emptied).digest("hex"), changed],
    );
    await databaseQuery(
      database,
      "insert into forms (form_id, recipe, recipe_sha256) values ('retired-form', $1::json, $2)",
      [emptied, createHash("sha256").update(emptied).digest("hex")],
    );
    const differences = {
      added: [],
      updated: [changed],
      removed: ["retired-form"],
    };

    const dry = await run(["--dry-run"]);

    expect(dry.code, dry.output).toBe(0);
    expect(dry.output).toContain(report("dry-run", differences));
    expect(await stored()).toHaveLength(files.length + 1);

    const restored = await run();

    expect(restored.code, restored.output).toBe(0);
    expect(restored.output).toContain(report("import", differences));
    expect(await stored()).toEqual(
      files.map((file) => ({ form_id: file.formId, text: file.text })),
    );
  });

  it("serves what it stored to FORM_RECIPES_SECRET alone", async () => {
    const read = (headers: Record<string, string>) =>
      fetch(`${server.url}/form-recipes`, { headers });

    expect((await read({})).status).toBe(401);
    expect((await read({ "x-form-recipes-token": "wrong" })).status).toBe(401);

    const response = await read({ "x-form-recipes-token": SECRET });

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { forms } = (await response.json()) as {
      forms: { form_id: string; recipe: unknown }[];
    };
    expect(forms.map((form) => JSON.stringify(form.recipe))).toEqual(
      files.map((file) => JSON.stringify(JSON.parse(file.text))),
    );
    expect(
      (
        await read({
          "x-form-recipes-token": SECRET,
          "if-none-match": response.headers.get("etag") ?? "",
        })
      ).status,
    ).toBe(304);
  });
});
