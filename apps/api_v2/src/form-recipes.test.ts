/**
 * import-forms (#3212) against real Postgres: the forms table holds each
 * recipe file's text as written, and an import makes the table match the
 * files it is given.
 */

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  importFormRecipes,
  readRecipeFiles,
  recipeDifferences,
  storedRecipeHashes,
  type RecipeFile,
} from "./form-recipes";
import { forms } from "./schema";
import { createTestApp, createTestDb, type TestDb } from "./test-db";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Keys out of alphabetical order and uneven spacing, as a hand-edited file has. */
const PERMIT: RecipeFile = {
  formId: "apply-for-a-permit",
  text: '{\n  "title": "Apply for a permit",\n    "formId": "apply-for-a-permit",\n  "validations": { "required": 1, "minLength": 2, "pattern": 3 }\n}\n',
};
const LICENCE: RecipeFile = {
  formId: "renew-a-licence",
  text: '{"formId":"renew-a-licence","title":"Renew a licence"}\n',
};
/** A v2 definition (#96), which names its form by `id`. */
const DEFINITION: RecipeFile = {
  formId: "apply-for-a-licence",
  text: '{\n  "schemaVersion": 2,\n    "id": "apply-for-a-licence",\n  "title": "Apply for a licence"\n}\n',
};

describe("recipeDifferences", () => {
  it("names what is missing, what differs and what is extra, in form order", () => {
    expect(
      recipeDifferences(
        [PERMIT, LICENCE, { formId: "zoning", text: "{}" }],
        [
          { formId: "zoning", sha256: sha256("{}") },
          { formId: "renew-a-licence", sha256: sha256("{ }") },
          { formId: "an-old-form", sha256: sha256("{}") },
        ],
      ),
    ).toEqual({
      added: ["apply-for-a-permit"],
      updated: ["renew-a-licence"],
      removed: ["an-old-form"],
    });
  });
});

describe("readRecipeFiles", () => {
  let folder: string;

  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), "form-recipes-"));
  });

  afterEach(() => {
    rmSync(folder, { recursive: true });
  });

  it("reads each .json file as written, named by its file, in form id order", () => {
    writeFileSync(join(folder, "renew-a-licence.json"), LICENCE.text);
    writeFileSync(join(folder, "apply-for-a-permit.json"), PERMIT.text);
    // A form id that begins another: by file name, ".json" would sort it last.
    const early: RecipeFile = {
      formId: "renew-a-licence-early",
      text: '{"formId":"renew-a-licence-early"}',
    };
    writeFileSync(join(folder, "renew-a-licence-early.json"), early.text);
    writeFileSync(join(folder, ".gitkeep"), "");

    expect(readRecipeFiles(folder)).toEqual([PERMIT, LICENCE, early]);
  });

  it("refuses a folder with no recipes, and one that isn't there", () => {
    writeFileSync(join(folder, ".gitkeep"), "");

    expect(() => readRecipeFiles(folder)).toThrow(
      `No recipe files in ${folder}`,
    );
    expect(() => readRecipeFiles(join(folder, "missing"))).toThrow(
      `No recipe files in ${join(folder, "missing")}`,
    );
  });

  it("refuses a file that is not JSON, naming it", () => {
    writeFileSync(join(folder, "apply-for-a-permit.json"), PERMIT.text);
    writeFileSync(
      join(folder, "renew-a-licence.json"),
      LICENCE.text.slice(0, -3),
    );

    expect(() => readRecipeFiles(folder)).toThrow(
      /^renew-a-licence\.json is not valid JSON: /,
    );
  });

  it("refuses a recipe whose formId is not its file name", () => {
    const refusal =
      'renew-a-licence.json does not have the formId "renew-a-licence"';

    writeFileSync(join(folder, "renew-a-licence.json"), PERMIT.text);
    expect(() => readRecipeFiles(folder)).toThrow(refusal);

    writeFileSync(join(folder, "renew-a-licence.json"), "[]");
    expect(() => readRecipeFiles(folder)).toThrow(refusal);
  });

  it("names a v2 definition by its id, and refuses one whose id is not its file name (#96)", () => {
    writeFileSync(join(folder, "renew-a-licence.json"), LICENCE.text);
    writeFileSync(join(folder, "apply-for-a-licence.json"), DEFINITION.text);

    expect(readRecipeFiles(folder)).toEqual([DEFINITION, LICENCE]);

    // A v2 definition's formId, if it had one, does not name it.
    writeFileSync(
      join(folder, "renew-a-licence.json"),
      '{"schemaVersion":2,"id":"apply-for-a-licence","formId":"renew-a-licence"}',
    );
    expect(() => readRecipeFiles(folder)).toThrow(
      'renew-a-licence.json does not have the id "renew-a-licence"',
    );
  });

  it("takes a form id as long as the column", () => {
    const fits = "a".repeat(100);
    writeFileSync(join(folder, `${fits}.json`), `{"formId":"${fits}"}`);

    expect(readRecipeFiles(folder).map((file) => file.formId)).toContain(fits);
  });

  it("refuses a form id longer than the column", () => {
    const long = "a".repeat(101);
    writeFileSync(join(folder, `${long}.json`), `{"formId":"${long}"}`);

    expect(() => readRecipeFiles(folder)).toThrow(
      `Form id ${long} is longer than 100 characters`,
    );
  });

  it("finds the recipes api v1 serves", () => {
    const files = readRecipeFiles();

    expect(files.length).toBeGreaterThan(50);
    expect(files.map((file) => file.formId)).toContain("get-birth-certificate");
  });
});

describe("importFormRecipes", () => {
  let testDb: TestDb;

  beforeEach(async () => {
    testDb = await createTestDb();
  });

  afterEach(async () => {
    await testDb.close();
  });

  const storedText = async () =>
    (
      await testDb.db.execute<{ form_id: string; text: string }>(
        sql`select form_id, recipe::text as text from forms order by form_id collate "C"`,
      )
    ).rows;
  const formEvents = async () =>
    (
      await testDb.db.execute<{ form_id: string; action: string }>(
        sql`select snapshot->>'form_id' as form_id, action::text as action
            from change_events where entity_kind = 'form' order by event_order`,
      )
    ).rows;
  const versionOf = async (formId: string) =>
    (
      await testDb.db
        .select({ version: forms.version })
        .from(forms)
        .where(eq(forms.formId, formId))
    )[0]?.version;

  it("stores every recipe file byte for byte, and a second import writes nothing", async () => {
    const files = readRecipeFiles();

    const first = await importFormRecipes(testDb.db, files);

    expect(first).toEqual({
      added: files.map((file) => file.formId),
      updated: [],
      removed: [],
    });
    expect(await storedText()).toEqual(
      files.map((file) => ({ form_id: file.formId, text: file.text })),
    );
    expect(await storedRecipeHashes(testDb.db)).toEqual(
      files.map((file) => ({ formId: file.formId, sha256: sha256(file.text) })),
    );
    const events = await formEvents();

    expect(await importFormRecipes(testDb.db, files)).toEqual({
      added: [],
      updated: [],
      removed: [],
    });
    expect(await formEvents()).toEqual(events);
  });

  it("stores a v2 definition byte for byte beside v1 recipes, and a second import writes nothing (#96)", async () => {
    const folder = mkdtempSync(join(tmpdir(), "form-recipes-"));
    try {
      for (const file of [DEFINITION, PERMIT, LICENCE])
        writeFileSync(join(folder, `${file.formId}.json`), file.text);
      const files = readRecipeFiles(folder);

      expect(await importFormRecipes(testDb.db, files)).toEqual({
        added: [DEFINITION.formId, PERMIT.formId, LICENCE.formId],
        updated: [],
        removed: [],
      });
      expect(await storedText()).toEqual(
        [DEFINITION, PERMIT, LICENCE].map((file) => ({
          form_id: file.formId,
          text: file.text,
        })),
      );
      const events = await formEvents();

      expect(await importFormRecipes(testDb.db, files)).toEqual({
        added: [],
        updated: [],
        removed: [],
      });
      expect(await formEvents()).toEqual(events);
    } finally {
      rmSync(folder, { recursive: true });
    }
  });

  it("keeps a recipe's spacing and the order of its keys", async () => {
    await importFormRecipes(testDb.db, [PERMIT]);

    expect(await storedText()).toEqual([
      { form_id: PERMIT.formId, text: PERMIT.text },
    ]);
    const [row] = await testDb.db
      .select({ recipe: forms.recipe })
      .from(forms)
      .where(eq(forms.formId, PERMIT.formId));
    expect(JSON.stringify(row?.recipe)).toBe(
      JSON.stringify(JSON.parse(PERMIT.text)),
    );
  });

  it("updates a changed recipe, gives it a new version and records the change", async () => {
    await importFormRecipes(testDb.db, [PERMIT, LICENCE]);
    const before = await versionOf(LICENCE.formId);
    const reworded = {
      ...LICENCE,
      text: LICENCE.text.replace("Renew", "Extend"),
    };

    expect(await importFormRecipes(testDb.db, [PERMIT, reworded])).toEqual({
      added: [],
      updated: [LICENCE.formId],
      removed: [],
    });

    expect((await storedText())[1]?.text).toBe(reworded.text);
    expect(await versionOf(LICENCE.formId)).toBeGreaterThan(before ?? 0);
    expect(await formEvents()).toEqual([
      { form_id: PERMIT.formId, action: "created" },
      { form_id: LICENCE.formId, action: "created" },
      { form_id: LICENCE.formId, action: "updated" },
    ]);
  });

  // The triggers compare rows as jsonb, which can't see either change in
  // `recipe`; only the new `recipe_sha256` shows them the row changed.
  it.each([
    ["key order", '{"title":"Renew a licence","formId":"renew-a-licence"}\n'],
    ["spacing", JSON.stringify(JSON.parse(LICENCE.text), null, 2)],
  ])(
    "counts a change in %s alone as a change, with a new version and an event",
    async (_, text) => {
      await importFormRecipes(testDb.db, [LICENCE]);
      const before = await versionOf(LICENCE.formId);

      expect(
        await importFormRecipes(testDb.db, [{ ...LICENCE, text }]),
      ).toEqual({ added: [], updated: [LICENCE.formId], removed: [] });

      expect(await versionOf(LICENCE.formId)).toBeGreaterThan(before ?? 0);
      expect(await formEvents()).toEqual([
        { form_id: LICENCE.formId, action: "created" },
        { form_id: LICENCE.formId, action: "updated" },
      ]);
    },
  );

  it("removes a recipe whose file is gone, and records it", async () => {
    await importFormRecipes(testDb.db, [PERMIT, LICENCE]);

    expect(await importFormRecipes(testDb.db, [PERMIT])).toEqual({
      added: [],
      updated: [],
      removed: [LICENCE.formId],
    });

    expect((await storedText()).map((row) => row.form_id)).toEqual([
      PERMIT.formId,
    ]);
    expect((await formEvents()).at(-1)).toEqual({
      form_id: LICENCE.formId,
      action: "deleted",
    });
  });

  it("refuses an empty list and leaves the table as it was", async () => {
    await importFormRecipes(testDb.db, [PERMIT]);

    await expect(importFormRecipes(testDb.db, [])).rejects.toThrow(
      "No recipe files to import",
    );

    expect(await storedText()).toHaveLength(1);
  });

  it("refuses a form id longer than the column, and writes none of the list", async () => {
    const long = "a".repeat(101);

    await expect(
      importFormRecipes(testDb.db, [PERMIT, { formId: long, text: "{}" }]),
    ).rejects.toThrow(`Form id ${long} is longer than 100 characters`);

    expect(await storedText()).toEqual([]);
  });

  it("stores a form id as long as the column", async () => {
    const fits = "a".repeat(100);

    expect(
      await importFormRecipes(testDb.db, [{ formId: fits, text: "{}" }]),
    ).toEqual({ added: [fits], updated: [], removed: [] });
  });

  it("is refused by the database when a recipe is stored under another text's hash", async () => {
    await expect(
      testDb.db.execute(
        sql`insert into forms (form_id, recipe, recipe_sha256)
            values ('mismatch', ${LICENCE.text}::json, ${sha256(PERMIT.text)})`,
      ),
    ).rejects.toMatchObject({
      cause: { constraint: "forms_recipe_sha256_check" },
    });
  });

  // Why the import casts the file's text instead of using Drizzle's writer:
  // the writer re-serialises the object, so the stored text is no longer the
  // file's and its hash is not the file's hash.
  it("would not keep a file's text if it wrote through Drizzle's json column", async () => {
    await expect(
      testDb.db.insert(forms).values({
        formId: PERMIT.formId,
        recipe: JSON.parse(PERMIT.text),
        recipeSha256: sha256(PERMIT.text),
      }),
    ).rejects.toMatchObject({
      cause: { constraint: "forms_recipe_sha256_check" },
    });
  });

  it("leaves GET /site-version as it was, since a recipe changes no page", async () => {
    const app = await createTestApp(testDb.db);
    const version = async () =>
      (await app.inject({ url: "/site-version" })).json().version;
    const before = await version();

    await importFormRecipes(testDb.db, [PERMIT]);

    expect(await version()).toBe(before);
    await app.close();
  });

  it("starts a new form open, and keeps a form's maintenance flag when its recipe changes", async () => {
    const flagOf = async (formId: string) =>
      (
        await testDb.db
          .select({ underMaintenance: forms.underMaintenance })
          .from(forms)
          .where(eq(forms.formId, formId))
      )[0]?.underMaintenance;
    await importFormRecipes(testDb.db, [PERMIT, LICENCE]);

    expect(await flagOf(PERMIT.formId)).toBe(false);
    expect(await flagOf(LICENCE.formId)).toBe(false);

    await testDb.db
      .update(forms)
      .set({ underMaintenance: true })
      .where(eq(forms.formId, LICENCE.formId));
    expect(
      await importFormRecipes(testDb.db, [
        PERMIT,
        { ...LICENCE, text: LICENCE.text.replace("Renew", "Extend") },
      ]),
    ).toEqual({ added: [], updated: [LICENCE.formId], removed: [] });

    expect(await flagOf(LICENCE.formId)).toBe(true);
    expect(await flagOf(PERMIT.formId)).toBe(false);
  });

  it("records a change to the maintenance flag as a form event, and leaves GET /site-version as it was", async () => {
    await importFormRecipes(testDb.db, [LICENCE]);
    const app = await createTestApp(testDb.db);
    const version = async () =>
      (await app.inject({ url: "/site-version" })).json().version;
    const before = await version();

    await testDb.db
      .update(forms)
      .set({ underMaintenance: true })
      .where(eq(forms.formId, LICENCE.formId));

    const [event] = (
      await testDb.db.execute<{ action: string; under_maintenance: boolean }>(
        sql`select action::text as action,
                   (snapshot->>'under_maintenance')::boolean as under_maintenance
            from change_events where entity_kind = 'form'
            order by event_order desc limit 1`,
      )
    ).rows;
    expect(event).toEqual({ action: "updated", under_maintenance: true });
    expect(await version()).toBe(before);
    await app.close();
  });

  it("lets two imports that start together take turns", async () => {
    const files = readRecipeFiles();

    const results = await Promise.all([
      importFormRecipes(testDb.db, files),
      importFormRecipes(testDb.db, files),
    ]);

    expect(
      results.map((changes) => changes.added.length).sort((a, b) => a - b),
    ).toEqual([0, files.length]);
  });
});
