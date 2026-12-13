/**
 * Copies api v1's form recipe files into the `forms` table (#3212):
 * `import-forms` runs it.
 *
 * The files are the one source while only files can change a form, so an
 * import makes the table match them: it adds a new file's recipe, updates a
 * changed one and removes one whose file is gone, in one transaction. Each
 * recipe is stored as the file's text, not as a parsed object written back
 * out, because api v1 runs a field's validation rules in the order the file
 * lists them.
 */

import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { sql } from "drizzle-orm";
import type { Database } from "./db";
import { ContentStoreUnavailable } from "./modules/page";
import { err, ok, type Result } from "./modules/result";
import { forms } from "./schema";

/** The build copies the recipes beside `dist/src`; from source they are read where api v1 keeps them. */
const BUILT_RECIPES_FOLDER = join(__dirname, "..", "form-recipes");
const SOURCE_RECIPES_FOLDER = join(
  __dirname,
  "../../api/src/forms/form-definitions/recipes",
);

/** Where this build's recipe files are. */
export const RECIPES_FOLDER = existsSync(BUILT_RECIPES_FOLDER)
  ? BUILT_RECIPES_FOLDER
  : SOURCE_RECIPES_FOLDER;

/** `forms.form_id`'s length. */
const FORM_ID_MAX_LENGTH = 100;

/** One recipe file: its form id, which is its file name, and its text as written. */
export interface RecipeFile {
  formId: string;
  text: string;
}

/** The forms an import adds, updates and removes, each list in form id order. */
export interface FormRecipeChanges {
  added: string[];
  updated: string[];
  removed: string[];
}

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/** Form ids in one fixed order, whatever the database's collation or a folder's listing. */
const byFormId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Every `.json` file in a recipes folder, in form id order. Throws when there
 * are none: an import of nothing would remove every stored recipe. Throws,
 * naming the file, on one api v1 would refuse to load: text that is not JSON,
 * or a recipe whose `formId` (a v2 definition's `id`) is not its file name.
 * Throws on a form id longer
 * than `forms.form_id`, so a dry run refuses what an import would.
 */
export function readRecipeFiles(folder = RECIPES_FOLDER): RecipeFile[] {
  const names = existsSync(folder)
    ? readdirSync(folder).filter((name) => name.endsWith(".json"))
    : [];
  if (names.length === 0) throw new Error(`No recipe files in ${folder}`);
  return names
    .map((name) => {
      const formId = basename(name, ".json");
      const text = readFileSync(join(folder, name), "utf8");
      let recipe: unknown;
      try {
        recipe = JSON.parse(text);
      } catch (error) {
        throw new Error(
          `${name} is not valid JSON: ${(error as Error).message}`,
          { cause: error },
        );
      }
      // A v2 definition, which carries `schemaVersion`, names its form by `id` (#96).
      const idKey =
        typeof recipe === "object" &&
        recipe !== null &&
        "schemaVersion" in recipe
          ? "id"
          : "formId";
      if ((recipe as Record<string, unknown> | null)?.[idKey] !== formId)
        throw new Error(`${name} does not have the ${idKey} "${formId}"`);
      if (formId.length > FORM_ID_MAX_LENGTH)
        throw new Error(
          `Form id ${formId} is longer than ${FORM_ID_MAX_LENGTH} characters`,
        );
      return { formId, text };
    })
    .sort((a, b) => byFormId(a.formId, b.formId));
}

/** What an import of `files` would change, given each stored recipe's hash. */
export function recipeDifferences(
  files: readonly RecipeFile[],
  stored: readonly { formId: string; sha256: string }[],
): FormRecipeChanges {
  const storedHash = new Map(stored.map((row) => [row.formId, row.sha256]));
  const fileIds = new Set(files.map((file) => file.formId));
  return {
    added: files
      .filter((file) => !storedHash.has(file.formId))
      .map((file) => file.formId)
      .sort(byFormId),
    updated: files
      .filter((file) => {
        const hash = storedHash.get(file.formId);
        return hash !== undefined && hash !== sha256(file.text);
      })
      .map((file) => file.formId)
      .sort(byFormId),
    removed: stored
      .map((row) => row.formId)
      .filter((formId) => !fileIds.has(formId))
      .sort(byFormId),
  };
}

/** Each stored recipe's form id and the hash of its text, in form id order. */
export async function storedRecipeHashes(
  db: Database,
): Promise<{ formId: string; sha256: string }[]> {
  const rows = await db
    .select({ formId: forms.formId, sha256: forms.recipeSha256 })
    .from(forms);
  return rows.sort((a, b) => byFormId(a.formId, b.formId));
}

/** A stored recipe as `GET /form-recipes` returns it. */
export interface StoredFormRecipe {
  formId: string;
  /** The hash of the recipe's text as stored, which is its file's. */
  sha256: string;
  /** The recipe, its keys in the order its file lists them. */
  recipe: unknown;
  /** Whether the form is down for maintenance. */
  underMaintenance: boolean;
}

/** Every stored recipe with its hash, in form id order. */
export async function storedFormRecipes(
  db: Database,
): Promise<Result<StoredFormRecipe[], ContentStoreUnavailable>> {
  try {
    const rows = await db
      .select({
        formId: forms.formId,
        sha256: forms.recipeSha256,
        recipe: forms.recipe,
        underMaintenance: forms.underMaintenance,
      })
      .from(forms);
    return ok(rows.sort((a, b) => byFormId(a.formId, b.formId)));
  } catch (cause) {
    return err(new ContentStoreUnavailable("storedFormRecipes", cause));
  }
}

/**
 * Make the stored recipes match `files`, in one transaction, and say what
 * changed. The transaction names no user, so the `record_change` trigger
 * records each change by `system`.
 */
export async function importFormRecipes(
  db: Database,
  files: readonly RecipeFile[],
): Promise<FormRecipeChanges> {
  if (files.length === 0) throw new Error("No recipe files to import");
  const long = files.find((file) => file.formId.length > FORM_ID_MAX_LENGTH);
  if (long)
    throw new Error(
      `Form id ${long.formId} is longer than ${FORM_ID_MAX_LENGTH} characters`,
    );

  const textOf = new Map(files.map((file) => [file.formId, file.text]));
  return db.transaction(async (tx) => {
    // Two imports at once would each work from the other's stale rows.
    await tx.execute(sql`lock table forms in share row exclusive mode`);
    const changes = recipeDifferences(files, await storedRecipeHashes(tx));

    for (const formId of changes.added) {
      const text = textOf.get(formId)!;
      await tx.execute(
        sql`insert into forms (form_id, recipe, recipe_sha256)
            values (${formId}, ${text}::json, ${sha256(text)})`,
      );
    }
    for (const formId of changes.updated) {
      const text = textOf.get(formId)!;
      // The recipe and its hash only: a form keeps its `under_maintenance`.
      await tx.execute(
        sql`update forms set recipe = ${text}::json, recipe_sha256 = ${sha256(text)}
            where form_id = ${formId}`,
      );
    }
    for (const formId of changes.removed) {
      await tx.execute(sql`delete from forms where form_id = ${formId}`);
    }
    return changes;
  });
}
