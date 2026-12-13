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

// The script compares a file's bytes with `serializeRecipe`, for v1 and v2
// alike, and `--write` writes that text.
describe("serializeRecipe on a v2 definition", () => {
  it("reports a file out of v2 key order and rewrites it to a fixed point", () => {
    const { schemaVersion, ...rest } = form([page("you", [text("name")])]);
    const raw = JSON.stringify({ ...rest, schemaVersion }, null, 2) + "\n";
    const canonical = serializeRecipe(JSON.parse(raw));

    expect(canonical).not.toBe(raw);
    expect(Object.keys(JSON.parse(canonical))[0]).toBe("schemaVersion");
    expect(serializeRecipe(JSON.parse(canonical))).toBe(canonical);
  });
});
