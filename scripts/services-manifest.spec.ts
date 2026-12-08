// Validates every service manifest under `services/` against
// `serviceManifestSchema` (packages/form-types). `services/e2e-j3-publish-check`
// (#3946) is the first file under `services/` and was only hand-checked; without
// this, a manifest that drifts from the schema fails nowhere until PR 2's nightly
// run, as a zod error inside `loadServiceSource`. This catches it in PR CI and
// covers every later manifest too.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { serviceManifestSchema } from "@govtech-bb/form-types";

// Resolve from this file (not process.cwd()) so the result is the same wherever
// the suite is invoked — mirroring scripts/validate-recipes.ts.
const SERVICES_ROOT = path.resolve(__dirname, "../services");

const manifests = readdirSync(SERVICES_ROOT)
  .filter((file) => file.endsWith(".json"))
  .map((file) => ({
    file,
    raw: JSON.parse(readFileSync(path.join(SERVICES_ROOT, file), "utf8")),
  }));

describe("service manifests under services/", () => {
  it("there is at least one manifest to check", () => {
    expect(manifests.length).toBeGreaterThan(0);
  });

  it.each(manifests)(
    "$file is valid against serviceManifestSchema",
    ({ raw }) => {
      const result = serviceManifestSchema.safeParse(raw);
      expect(
        result.success,
        result.success ? "" : JSON.stringify(result.error.issues, null, 2),
      ).toBe(true);
    },
  );

  it.each(manifests)("$file is named <serviceId>.json", ({ file, raw }) => {
    // publishServiceVersion writes `services/${serviceId}.json`, so the id and
    // the filename must agree or the manifest is read under the wrong id.
    expect(`${(raw as { serviceId?: string }).serviceId}.json`).toBe(file);
  });
});
