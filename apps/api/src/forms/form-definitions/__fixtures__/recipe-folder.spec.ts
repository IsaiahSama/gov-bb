import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { readRecipeFolder } from "./recipe-folder";

it("splits a folder into v1 recipes and v2 definitions", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "recipe-folder-"));
  try {
    fs.writeFileSync(
      path.join(dir, "a.json"),
      JSON.stringify({ formId: "a", steps: [] }),
    );
    fs.writeFileSync(
      path.join(dir, "b.json"),
      JSON.stringify({ schemaVersion: 2, id: "b", steps: [] }),
    );
    fs.writeFileSync(path.join(dir, ".gitkeep"), "");

    const { v1, v2 } = readRecipeFolder(dir);
    expect(v1.map(({ formId }) => formId)).toEqual(["a"]);
    expect(v2.map(({ formId }) => formId)).toEqual(["b"]);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
});
