/**
 * GET /form-recipes (#3213) against real Postgres: api v1's read of every
 * stored recipe, which only the form recipes token opens.
 */

import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  importFormRecipes,
  readRecipeFiles,
  type RecipeFile,
} from "./form-recipes";
import { Redacted } from "./modules/redacted";
import { FORM_RECIPES_TOKEN } from "./routes/form-recipes";
import { PREVIEW_TOKEN } from "./routes/site";
import { forms } from "./schema";
import { createTestApp, createTestDb, type TestDb } from "./test-db";

const SECRET = "form-recipes-test-secret";
const PREVIEW_SECRET = "preview-test-secret";
const WITH_KEY = { [FORM_RECIPES_TOKEN]: SECRET };

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Rule keys out of alphabetical order, as a recipe file lists them. */
const PERMIT: RecipeFile = {
  formId: "apply-for-a-permit",
  text: '{\n  "formId": "apply-for-a-permit",\n  "validations": { "required": 1, "minLength": 2, "pattern": 3 }\n}\n',
};
const LICENCE: RecipeFile = {
  formId: "renew-a-licence",
  text: '{"formId":"renew-a-licence","title":"Renew a licence"}\n',
};

interface FormRecipesBody {
  forms: {
    form_id: string;
    sha256: string;
    recipe: unknown;
    under_maintenance: boolean;
  }[];
}

describe("GET /form-recipes", () => {
  let testDb: TestDb;
  let app: FastifyInstance;

  beforeEach(async () => {
    testDb = await createTestDb();
    app = await createTestApp(testDb.db, {
      formRecipesSecret: new Redacted(SECRET),
      previewSecret: new Redacted(PREVIEW_SECRET),
    });
  });

  afterEach(async () => {
    await app.close();
    await testDb.close();
  });

  const read = (headers: Record<string, string> = WITH_KEY) =>
    app.inject({ url: "/form-recipes", headers });

  describe("without the form recipes token", () => {
    /** Without and with a condition every tag satisfies, which must not earn a 304. */
    const conditions: Record<string, string>[] = [{}, { "if-none-match": "*" }];
    const refused: [string, Record<string, string>][] = [
      ["no token", {}],
      ["a wrong token", { [FORM_RECIPES_TOKEN]: "not-the-secret" }],
      ["an empty token", { [FORM_RECIPES_TOKEN]: "" }],
      ["the preview token on its own", { [PREVIEW_TOKEN]: PREVIEW_SECRET }],
      [
        "the preview token in the form recipes header",
        { [FORM_RECIPES_TOKEN]: PREVIEW_SECRET },
      ],
    ];

    it.each(refused)(
      "answers 401 to %s, before reading anything",
      async (_name, headers) => {
        await importFormRecipes(testDb.db, [PERMIT]);
        // Were the table read before the token is checked, this would be a 500.
        await testDb.db.execute(sql`drop table forms`);

        for (const condition of conditions) {
          const response = await read({ ...headers, ...condition });

          expect(response.statusCode).toBe(401);
          expect(response.json()).toEqual({
            error: "invalid_form_recipes_token",
          });
          expect(response.headers["cache-control"]).toBe("no-store");
          expect(response.headers.etag).toBeUndefined();
        }
      },
    );

    it("answers 401 to every token when no secret is configured", async () => {
      const unconfigured = await createTestApp(testDb.db);
      await testDb.db.execute(sql`drop table forms`);

      for (const condition of conditions) {
        const headers = { ...WITH_KEY, ...condition };
        const response = await unconfigured.inject({
          url: "/form-recipes",
          headers,
        });

        expect(response.statusCode).toBe(401);
        expect(response.json()).toEqual({
          error: "invalid_form_recipes_token",
        });
      }
      await unconfigured.close();
    });
  });

  it("returns every recipe as its file has it, with the file's hash, in form id order", async () => {
    const files = readRecipeFiles();
    await importFormRecipes(testDb.db, files);

    const response = await read();

    expect(response.statusCode).toBe(200);
    expect(response.headers["cache-control"]).toBe("no-store");
    const { forms } = response.json<FormRecipesBody>();
    expect(
      forms.map((form) => ({ form_id: form.form_id, sha256: form.sha256 })),
    ).toEqual(
      files.map((file) => ({
        form_id: file.formId,
        sha256: sha256(file.text),
      })),
    );
    // Serialised, so a recipe whose keys came back in another order differs.
    expect(forms.map((form) => JSON.stringify(form.recipe))).toEqual(
      files.map((file) => JSON.stringify(JSON.parse(file.text))),
    );
  });

  it("orders form ids by code unit, whatever the database's collation", async () => {
    // In a linguistic collation "renew-a-licence-early" sorts before "renew-a-licence2".
    const ids = ["renew-a-licence2", "Zoning", "renew-a-licence-early"];
    await importFormRecipes(testDb.db, [
      LICENCE,
      ...ids.map((formId) => ({ formId, text: "{}" })),
    ]);

    const { forms } = (await read()).json<FormRecipesBody>();

    expect(forms.map((form) => form.form_id)).toEqual([
      "Zoning",
      "renew-a-licence",
      "renew-a-licence-early",
      "renew-a-licence2",
    ]);
  });

  it("keeps form id order after the first form's recipe changes", async () => {
    await importFormRecipes(testDb.db, [PERMIT, LICENCE]);
    // An update writes the row again at the end of the table.
    await importFormRecipes(testDb.db, [
      {
        ...PERMIT,
        text: PERMIT.text.replace('"required": 1', '"required": 2'),
      },
      LICENCE,
    ]);

    const { forms } = (await read()).json<FormRecipesBody>();

    expect(forms.map((form) => form.form_id)).toEqual([
      "apply-for-a-permit",
      "renew-a-licence",
    ]);
  });

  // The control for the comparison above: the same recipe with two rule keys
  // the other way round is a different recipe to api v1, which runs the rules
  // in key order, and only the serialised comparison sees it.
  it("keeps the order of a recipe's keys, which deep equality alone would not show", async () => {
    const reversed = PERMIT.text.replace(
      '"minLength": 2, "pattern": 3',
      '"pattern": 3, "minLength": 2',
    );
    await importFormRecipes(testDb.db, [{ ...PERMIT, text: reversed }]);

    const [form] = (await read()).json<FormRecipesBody>().forms;

    expect(form?.recipe).toEqual(JSON.parse(PERMIT.text));
    expect(JSON.stringify(form?.recipe)).not.toBe(
      JSON.stringify(JSON.parse(PERMIT.text)),
    );
    expect(JSON.stringify(form?.recipe)).toBe(
      JSON.stringify(JSON.parse(reversed)),
    );
  });

  it("answers 304 to the tag it gave, until a recipe changes", async () => {
    await importFormRecipes(testDb.db, [PERMIT, LICENCE]);
    const first = await read();
    const etag = String(first.headers.etag);

    expect(etag).toBe(
      `"${createHash("sha256").update(first.body).digest("base64url")}"`,
    );

    const unchanged = await read({ ...WITH_KEY, "if-none-match": etag });

    expect(unchanged.statusCode).toBe(304);
    expect(unchanged.body).toBe("");
    expect(unchanged.headers.etag).toBe(etag);
    expect(unchanged.headers["cache-control"]).toBe("no-store");

    await importFormRecipes(testDb.db, [
      PERMIT,
      { ...LICENCE, text: LICENCE.text.replace("Renew", "Extend") },
    ]);
    const changed = await read({ ...WITH_KEY, "if-none-match": etag });

    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(etag);
    expect(changed.json<FormRecipesBody>().forms[1]?.recipe).toEqual({
      formId: "renew-a-licence",
      title: "Extend a licence",
    });
  });

  it("says whether each form is under maintenance, and gives a new tag when that changes", async () => {
    await importFormRecipes(testDb.db, [PERMIT, LICENCE]);
    const first = await read();

    expect(
      first
        .json<FormRecipesBody>()
        .forms.map(({ form_id, under_maintenance }) => ({
          form_id,
          under_maintenance,
        })),
    ).toEqual([
      { form_id: PERMIT.formId, under_maintenance: false },
      { form_id: LICENCE.formId, under_maintenance: false },
    ]);

    await testDb.db
      .update(forms)
      .set({ underMaintenance: true })
      .where(eq(forms.formId, LICENCE.formId));
    const changed = await read({
      ...WITH_KEY,
      "if-none-match": String(first.headers.etag),
    });

    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(first.headers.etag);
    expect(
      changed
        .json<FormRecipesBody>()
        .forms.map((form) => form.under_maintenance),
    ).toEqual([false, true]);
  });

  it("answers an empty table with an empty list and a tag of its own", async () => {
    const empty = await read();

    expect(empty.statusCode).toBe(200);
    expect(empty.json()).toEqual({ forms: [] });

    await importFormRecipes(testDb.db, [PERMIT]);

    expect((await read()).headers.etag).not.toBe(empty.headers.etag);
    expect(
      (await read({ ...WITH_KEY, "if-none-match": String(empty.headers.etag) }))
        .statusCode,
    ).toBe(200);
  });

  it("answers 500 without detail when the table cannot be read", async () => {
    await testDb.db.execute(sql`drop table forms`);

    const response = await read();

    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: "internal_error" });
    expect(response.headers.etag).toBeUndefined();
  });
});
