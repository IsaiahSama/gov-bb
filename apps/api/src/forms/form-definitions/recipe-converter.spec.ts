import * as fs from "node:fs";
import * as path from "node:path";
import {
  convertRecipe,
  UnsupportedConstructError,
} from "@govtech-bb/recipe-converter";

// The recipe converter (#31) over the real recipe files: each converts, or is
// refused at a construct a later slice converts (#262-#267). Nothing else
// throws. As slices land, recipes move into `converted`.
const RECIPES_ROOT = path.resolve(__dirname, "recipes");
const files = fs.readdirSync(RECIPES_ROOT).filter((f) => f.endsWith(".json"));

describe("recipe converter over the recipe files", () => {
  it("converts each recipe or refuses it at an unsupported construct", () => {
    const converted: string[] = [];
    for (const file of files) {
      const recipe = JSON.parse(
        fs.readFileSync(path.join(RECIPES_ROOT, file), "utf8"),
      );
      try {
        convertRecipe(recipe);
        converted.push(file);
      } catch (error) {
        expect(error, file).toBeInstanceOf(UnsupportedConstructError);
      }
    }
    // Every recipe uses a construct after slice S1 (#261).
    expect(converted).toEqual([]);
  });
});
