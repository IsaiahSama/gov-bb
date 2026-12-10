import * as fs from "node:fs/promises";
import * as path from "node:path";

/** The id of #5's worked example (#88), a v2 definition. */
export const V2_ID = "apply-for-offensive-matter-licence";

// From form-types' own fixtures, so the specs test the same document.
const V2_FIXTURE = path.join(
  path.dirname(require.resolve("@govtech-bb/form-types/package.json")),
  `src/v2/fixtures/${V2_ID}.json`,
);

/**
 * #5's worked example, read afresh so a test may change it, with `changes`
 * spread over its top level. Shared by the form-definitions specs.
 */
export const v2Definition = async (changes: Record<string, unknown> = {}) => ({
  ...JSON.parse(await fs.readFile(V2_FIXTURE, "utf8")),
  ...changes,
});
