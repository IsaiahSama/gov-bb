import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { serializeRecipe } from "@govtech-bb/form-types";
import { checkV2Definition } from "./v2-definition-guards";

const text = (id: string) => ({
  type: "question",
  id,
  kind: "text",
  label: "A question",
});
const page = (id: string, elements: unknown[]) => ({
  id,
  role: "questions",
  title: "A page",
  elements,
});

// The smallest application around `pages`: the review page and the
// confirmation page follow them.
const form = (pages: unknown[], rest: object = {}) => ({
  schemaVersion: 2,
  id: "a-form",
  title: "A form",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    ...pages,
    {
      id: "check-your-answers",
      role: "review",
      title: "Check your answers",
      elements: [],
    },
    {
      id: "submission-confirmation",
      role: "confirmation",
      title: "Submitted",
      elements: [],
    },
  ],
  ...rest,
});

const where = "recipes/a-form.json";

describe("checkV2Definition", () => {
  it("passes a valid definition stored under its id", () => {
    expect(
      checkV2Definition(form([page("you", [text("name")])]), "a-form", where),
    ).toEqual([]);
  });

  it("fails a file that breaks the v2 schema", () => {
    const [error, ...rest] = checkV2Definition(
      form([page("you", [text("name")])], { mode: "survey" }),
      "a-form",
      where,
    );
    expect(rest).toEqual([]);
    expect(error).toMatch(/^recipes\/a-form\.json: schema validation failed/);
  });

  it("fails a definition whose id is not its file name", () => {
    expect(
      checkV2Definition(form([page("you", [text("name")])]), "b-form", where),
    ).toEqual([
      'recipes/a-form.json: filename "b-form" does not match definition.id "a-form"',
    ]);
  });

  // ADR 0020: the v2 schema rejects it (`checkIdsAndKeys`), so the script
  // needs no check of its own.
  it("fails an id used twice in the form, on different pages", () => {
    const [error] = checkV2Definition(
      form([page("you", [text("name")]), page("them", [text("name")])]),
      "a-form",
      where,
    );
    expect(error).toContain('duplicate id \\"name\\"');
  });

  it("fails a component ref the v2 registry doesn't hold", () => {
    expect(
      checkV2Definition(
        form([page("you", [{ type: "question", ref: "components/nope" }])]),
        "a-form",
        where,
      ),
    ).toEqual([
      'recipes/a-form.json: unknown-component at steps.0.elements.0.ref: The registry has no "components/nope"',
    ]);
  });
});

// validate-recipes itself, on a folder of its own (`RECIPES_ROOT`).
describe("validate-recipes on v1 and v2 files", () => {
  const tsx = path.resolve(__dirname, "../node_modules/.bin/tsx");
  const script = path.resolve(__dirname, "validate-recipes.ts");
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) fs.rmSync(dir, { recursive: true });
  });

  // A folder holding `files`, name to text.
  const folder = (files: Record<string, string>) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "validate-recipes-93-"));
    dirs.push(dir);
    for (const [name, text] of Object.entries(files))
      fs.writeFileSync(path.join(dir, name), text);
    return dir;
  };
  const run = (dir: string, ...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(tsx, [script, ...args], {
      env: { ...process.env, RECIPES_ROOT: dir },
      encoding: "utf8",
    });
    return { status, output: stdout + stderr };
  };

  const v1 = serializeRecipe({
    formId: "a-recipe",
    title: "A recipe",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    steps: [{ stepId: "you", title: "You", elements: [] }],
  });
  const definition = form([page("you", [text("name")])]);
  // Out of v2 key order: `schemaVersion` comes first.
  const { schemaVersion, ...rest } = definition;
  const outOfOrder = JSON.stringify({ ...rest, schemaVersion }, null, 2) + "\n";

  it("counts each format, reports a v2 file out of order, and --write fixes it", () => {
    const dir = folder({ "a-recipe.json": v1, "a-form.json": outOfOrder });

    const first = run(dir);
    expect(first.status).toBe(0);
    expect(first.output).toContain(
      "1 recipe file(s) are not in canonical form",
    );
    expect(first.output).toMatch(/- \S*a-form\.json/);
    expect(first.output).toContain(
      "Validated 1 v1 recipe file(s) and 1 v2 definition file(s). OK.",
    );

    expect(run(dir, "--write").status).toBe(0);
    expect(fs.readFileSync(path.join(dir, "a-form.json"), "utf8")).toBe(
      serializeRecipe(definition),
    );

    const again = run(dir);
    expect(again.status).toBe(0);
    expect(again.output).not.toContain("not in canonical form");
  }, 30_000);

  it("fails a v2 file with an id used twice", () => {
    const twice = form([
      page("you", [text("name")]),
      page("them", [text("name")]),
    ]);
    const { status, output } = run(
      folder({ "a-form.json": serializeRecipe(twice) }),
    );
    expect(status).toBe(1);
    expect(output).toContain('duplicate id \\"name\\"');
  }, 30_000);

  it("fails a v2 file stored under another name", () => {
    const { status, output } = run(
      folder({ "b-form.json": serializeRecipe(definition) }),
    );
    expect(status).toBe(1);
    expect(output).toContain(
      'filename "b-form" does not match definition.id "a-form"',
    );
  }, 30_000);
});
