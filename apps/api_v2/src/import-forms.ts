/**
 * Form recipes import (#3212): `node dist/src/import-forms.js [--dry-run] [--folder <dir>]`.
 *
 * Runs inside the deployed image with the API's own configuration, as
 * `import-estate` and `import-collections` do, and hands this build's recipe
 * files to `importFormRecipes()`. `--dry-run` reads the stored hashes and
 * prints what an import would change; it writes nothing. Neither mode
 * migrates: the API does that when it starts, so run this once the API of the
 * same build is up.
 */
import { parseArgs } from "node:util";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { parseConfig } from "./config";
import { connect, createPool } from "./db";
import {
  importFormRecipes,
  readRecipeFiles,
  recipeDifferences,
  storedRecipeHashes,
} from "./form-recipes";

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean", default: false },
      // Another folder of recipe files, for the recipes chain check's set
      // that mixes v1 and v2 (#96).
      folder: { type: "string" },
    },
  });
  const parsed = parseConfig(process.env);
  if (!parsed.ok) {
    // Field names only: the supplied values may be secrets.
    console.error(parsed.error.message, parsed.error.fields);
    process.exitCode = 1;
    return;
  }
  const config = parsed.value;

  const created = createPool(config.database, console);
  if (!created.ok) {
    console.error(created.error.message);
    process.exitCode = 1;
    return;
  }
  const pool = created.value;
  try {
    const connected = await connect(pool, config.database);
    if (!connected.ok) {
      console.error(connected.error.message);
      process.exitCode = 1;
      return;
    }
    const db = connected.value;

    const target = await db.execute(
      sql`select current_database() as database, inet_server_addr()::text as host`,
    );
    const { database, host } = z
      .object({ database: z.string(), host: z.string().nullable() })
      .parse(target.rows[0]);
    console.log(`database: ${database} host: ${host ?? "local socket"}`);

    const files = readRecipeFiles(values.folder);
    const changes = values["dry-run"]
      ? recipeDifferences(files, await storedRecipeHashes(db))
      : await importFormRecipes(db, files);
    console.log(
      JSON.stringify({
        mode: values["dry-run"] ? "dry-run" : "import",
        files: files.length,
        ...changes,
      }),
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
