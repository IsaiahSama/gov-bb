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
      'recipes/a-form.json: unknown-component at steps.0.elements.0.ref (you.nope): The registry has no "components/nope"',
    ]);
  });

  // v1's field guards on v2 (#94). The file, override-key and ref guards
  // are validateDefinition's; these prove the script reports them.
  it("fails a file question with no fileTypes rule, naming its page and question", () => {
    expect(
      checkV2Definition(
        form([
          page("you", [text("name")]),
          page("docs", [
            text("name-2"),
            { type: "question", id: "upload", kind: "file", label: "Upload" },
          ]),
        ]),
        "a-form",
        where,
      ),
    ).toEqual([
      "recipes/a-form.json: file-types-missing at steps.1.elements.1 (docs.upload): A file question says which types it takes: give it a fileTypes rule",
    ]);
  });

  it("fails an unknown override key", () => {
    const [error] = checkV2Definition(
      form([
        page("you", [
          {
            type: "question",
            ref: "components/first-name",
            overrides: { fieldId: "given-name" },
          },
        ]),
      ]),
      "a-form",
      where,
    );
    expect(error).toMatch(/schema validation failed/);
    expect(error).toContain('Unrecognized key: \\"fieldId\\"');
  });

  describe("required messages", () => {
    const required = (id: string, message: unknown, value = true) => ({
      ...text(id),
      required: { value, message },
    });
    const check = (...pages: unknown[]) =>
      checkV2Definition(form(pages), "a-form", where);

    it("passes specific messages, a component's own, and a duplicate across pages", () => {
      expect(
        check(
          page("you", [
            required("name", "Enter your name"),
            { type: "question", ref: "components/first-name" },
            required("nickname", "This field is required", false),
            required("age", ["Enter the age of ", { answer: "name" }]),
          ]),
          page("them", [required("their-name", "Enter your name")]),
        ),
      ).toEqual([]);
    });

    it("fails a blank message", () => {
      expect(check(page("you", [required("name", "  ")]))).toEqual([
        "recipes/a-form.json: you.name has a blank required.message, so the applicant sees an error with no text — add a message naming what to enter",
      ]);
    });

    it("fails a generic message, inline or set on a ref", () => {
      expect(
        check(
          page("you", [
            required("name", [{ text: "Select an option." }]),
            {
              type: "question",
              ref: "components/first-name",
              overrides: { required: { message: "This field is required" } },
            },
          ]),
        ),
      ).toEqual([
        'recipes/a-form.json: you.name uses the generic "Select an option." as its required.message — replace it with a message naming the question',
        'recipes/a-form.json: you.first-name (components/first-name) uses the generic "This field is required" as its required.message — replace it with a message naming the question',
      ]);
    });

    // first-name's message is its component's own, so it counts only once
    // the ref is merged.
    it("fails two required questions on one page with the same message, after overrides", () => {
      expect(
        check(
          page("you", [
            { type: "question", ref: "components/first-name" },
            {
              type: "question",
              ref: "components/last-name",
              overrides: { required: { message: "first name is required." } },
            },
          ]),
        ),
      ).toEqual([
        'recipes/a-form.json: page you — first-name and last-name both use "First name is required" as required.message, so the error summary shows identical links; give each a message naming its question',
      ]);
    });

    // A missing message is the schema's (validation.spec.ts, "v2
    // requiredRuleSchema"), and on a ref the merge's.
    it("fails a required question with no message", () => {
      const [inline] = check(
        page("you", [{ ...text("name"), required: { value: true } }]),
      );
      expect(inline).toMatch(/schema validation failed/);
      expect(
        check(
          page("you", [
            {
              type: "question",
              ref: "components/town",
              overrides: { required: { value: true } },
            },
          ]),
        ),
      ).toEqual([
        "recipes/a-form.json: invalid-override at steps.0.elements.0.overrides.required.message (you.town): Invalid input",
      ]);
    });
  });

  // v1's processor guards on v2 (#95): `checkWebhookRecipe` and
  // `checkCatchmentRoutingHasMapping`. Each is the v2 schema's or
  // validateDefinition's; these prove the script reports them.
  describe("the CAMS connector", () => {
    const camsConfig = {
      programmeCode: "A_PROGRAMME",
      applicant: { name: ["name"], email: "email", phone: "phone" },
    };
    const check = (config: object) =>
      checkV2Definition(
        form(
          [
            page("you", [text("name"), text("email"), text("phone")]),
            page("declaration", [text("agree")]),
          ],
          { processors: [{ type: "cams", config }] },
        ),
        "a-form",
        where,
      );

    it("passes a connector that names real questions and pages", () => {
      expect(check({ ...camsConfig, excludeSteps: ["declaration"] })).toEqual(
        [],
      );
    });

    // The schema's `programmeCode: z.string().min(1)` (processors.ts).
    it.each([
      ["no", { applicant: camsConfig.applicant }],
      ["an empty", { ...camsConfig, programmeCode: "" }],
    ])("fails %s programme code", (_, config) => {
      const [error, ...rest] = check(config);
      expect(rest).toEqual([]);
      expect(error).toMatch(/schema validation failed/);
      expect(error).toContain('"programmeCode"');
    });

    // The connector's config is strict: its destination and key are looked
    // up by the MDA (processors.spec.ts, "rejects …").
    it.each([
      ["url", "https://a.example.com"],
      ["endpoint", { env: "FORM_WEBHOOK_CAMS_URL" }],
      ["auth", { scheme: "none" }],
    ])("fails a connector that carries %s", (key, value) => {
      const [error, ...rest] = check({ ...camsConfig, [key]: value });
      expect(rest).toEqual([]);
      expect(error).toMatch(/schema validation failed/);
      expect(error).toContain(`Unrecognized key: \\"${key}\\"`);
    });

    // validateDefinition's `unknown-reference` (validate-definition.spec.ts,
    // "reports the ids a CAMS connector names that don't resolve").
    it("fails an applicant answer or excluded page that doesn't exist, naming it", () => {
      expect(
        check({
          ...camsConfig,
          applicant: {
            name: ["name", "surname"],
            email: "e-mail",
            phone: "you",
          },
          excludeSteps: ["declarations"],
        }),
      ).toEqual([
        'recipes/a-form.json: unknown-reference at processors.0.config.applicant.name.1: "surname" names no question',
        'recipes/a-form.json: unknown-reference at processors.0.config.applicant.email: "e-mail" names no question',
        'recipes/a-form.json: unknown-reference at processors.0.config.applicant.phone: "you" names no question',
        'recipes/a-form.json: unknown-reference at processors.0.config.excludeSteps.0: "declarations" names no page',
      ]);
    });

    // v1's `checkCatchmentRoutingHasMapping` can't fail in v2: routing is
    // the connector's own (form.spec.ts, "form-level catchment routing").
    it("fails catchment routing that names a missing question", () => {
      expect(
        check({
          ...camsConfig,
          catchmentRouting: { coordinates: "coordinates", parish: "parish" },
        }),
      ).toEqual([
        'recipes/a-form.json: unknown-reference at processors.0.config.catchmentRouting.coordinates: "coordinates" names no question',
        'recipes/a-form.json: unknown-reference at processors.0.config.catchmentRouting.parish: "parish" names no question',
      ]);
    });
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
