#!/usr/bin/env node
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { checkAdrs } from "./adr-guards";

// Writes docs/decisions/README.md from the ADRs' titles and status lines.
// With --check it writes nothing and fails if an ADR has no valid status or
// the README is out of date (CI: Validate Content).
//
// Resolved from this file, not process.cwd(): a root resolved against the
// wrong cwd finds nothing, and a guard that finds nothing passes (#504).
const DECISIONS_ROOT = path.resolve(__dirname, "../docs/decisions");
const README = path.join(DECISIONS_ROOT, "README.md");

async function main(): Promise<void> {
  const check = process.argv.includes("--check");
  const names = (await fs.readdir(DECISIONS_ROOT))
    .filter((f) => f.endsWith(".md") && f !== "README.md")
    .sort();
  const files = await Promise.all(
    names.map(async (name) => ({
      name,
      text: await fs.readFile(path.join(DECISIONS_ROOT, name), "utf8"),
    })),
  );
  const readme = check
    ? await fs.readFile(README, "utf8").catch(() => "")
    : undefined;

  const { index, errors } = checkAdrs(files, readme);
  if (errors.length > 0) {
    console.error(`Found ${errors.length} ADR error(s):`);
    for (const e of errors) console.error(`  - ${e}`);
    process.exit(1);
  }
  if (!check) await fs.writeFile(README, index);
  console.log(`${check ? "Checked" : "Indexed"} ${files.length} ADR(s). OK.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
