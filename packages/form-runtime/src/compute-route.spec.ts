import {
  type LogicContext,
  Missing,
  computeRoute,
  evaluateLogic,
  reviewItems,
} from "./index";

type Definition = Parameters<typeof evaluateLogic>[0];
type Form = { steps: unknown[]; logic?: unknown[] };

const question = (id: string, fields: object = {}) => ({
  type: "question",
  id,
  label: id,
  kind: "text",
  ...fields,
});
const page = (id: string, elements: unknown[] = [], fields: object = {}) => ({
  id,
  title: id,
  role: "questions",
  elements,
  ...fields,
});
const repeating = (id: string, elements: unknown[]) =>
  page(id, elements, { repeat: { min: 1, addLabel: "Add another?" } });
const content = (id: string) => ({
  type: "content",
  id,
  kind: "paragraph",
  content: id,
});
const choice = (id: string, values: string[], fields: object = {}) =>
  question(id, {
    kind: "choice",
    options: values.map((value) => ({ id: value, label: value, value })),
    config: { selection: "single", presentation: "radio" },
    ...fields,
  });
// The pages after the questions, as conversion writes them.
const ENDING = [
  page("check-your-answers", [], { role: "review" }),
  page("declaration", [choice("confirm", ["yes"])], { role: "declaration" }),
  page("submission-confirmation", [], { role: "confirmation" }),
];

const eq = (id: string, value: unknown) => ({
  op: "eq",
  left: { answer: id },
  right: value,
});
const rule = (id: string, when: unknown, ...actions: unknown[]) => ({
  id,
  when,
  actions,
});
const show = (...targets: unknown[]) => ({
  type: "setVisible",
  targets,
  value: true,
});
const hide = (...targets: unknown[]) => ({
  type: "setVisible",
  targets,
  value: false,
});
const set = (type: string, target: string, value: unknown) => ({
  type,
  target,
  value,
});

const logicOf = (
  form: Form,
  raw: Record<string, unknown>,
  context: LogicContext = {},
) =>
  evaluateLogic({ timeZone: "America/Barbados", ...form } as Definition, raw, {
    today: "2026-10-04",
    ...context,
  });
const route = (form: Form, raw: Record<string, unknown> = {}) =>
  computeRoute(form as Definition, logicOf(form, raw));
const review = (
  form: Form,
  raw: Record<string, unknown> = {},
  context: LogicContext = {},
) => reviewItems(form as Definition, logicOf(form, raw, context), context);

describe("computeRoute", () => {
  it("lists the shown pages in order, each with the questions shown on it: what the audit trail records as active", () => {
    const form = {
      steps: [
        page("intro", [content("welcome")]),
        page("about", [question("name"), question("nickname")]),
        page("work", [question("employer")], { visible: false }),
        page("contact", [question("email")]),
        ...ENDING,
      ],
      logic: [
        rule("no-nickname", eq("name", "Ada"), hide("nickname")),
        rule("employed", eq("name", "Bo"), show("work")),
      ],
    };
    expect(route(form, { about: { name: "Ada" } })).toEqual([
      { page: "intro", questions: [] },
      { page: "about", questions: ["name"] },
      { page: "contact", questions: ["email"] },
      { page: "check-your-answers", questions: [] },
      { page: "declaration", questions: ["confirm"] },
      { page: "submission-confirmation", questions: [] },
    ]);
    expect(route(form, { about: { name: "Bo" } }).slice(1, 4)).toEqual([
      { page: "about", questions: ["name", "nickname"] },
      { page: "work", questions: ["employer"] },
      { page: "contact", questions: ["email"] },
    ]);
  });

  it("places a component ref with no id under its component's name, on the route and in the review", () => {
    const registry = {
      "components/email": { label: "Email", kind: "email" as const },
    };
    const form = {
      steps: [
        page("p1", [{ type: "question", ref: "components/email" }]),
        ...ENDING,
      ],
    };
    const logic = logicOf(
      form,
      { p1: { email: "ada@example.com" } },
      {
        registry,
      },
    );
    expect(computeRoute(form as Definition, logic)[0]).toEqual({
      page: "p1",
      questions: ["email"],
    });
    expect(reviewItems(form as Definition, logic, { registry })[0]).toEqual({
      page: "p1",
      title: "p1",
      items: [{ question: "email", label: "Email", answer: "ada@example.com" }],
    });
  });

  it("skips the pages a goTo jumps over: a jump leads only forward, so the route keeps the form's order", () => {
    const form = {
      steps: [
        page("p1", [question("path")]),
        page("p2"),
        page("p3"),
        page("p4"),
        ...ENDING,
      ],
      logic: [
        rule("short", eq("path", "short"), {
          type: "goTo",
          from: "p1",
          target: "p4",
        }),
      ],
    };
    const pages = (path?: string) =>
      route(form, { p1: { path } }).map(({ page }) => page);
    expect(pages("short").slice(0, 3)).toEqual([
      "p1",
      "p4",
      "check-your-answers",
    ]);
    expect(pages("long").slice(0, 4)).toEqual(["p1", "p2", "p3", "p4"]);
    expect(pages().slice(0, 4)).toEqual(["p1", "p2", "p3", "p4"]);
  });

  it("keeps a page whose Continue is off: completion turns Continue off and on, not the route", () => {
    const form = {
      steps: [page("p1", [question("eligible")]), page("p2"), ...ENDING],
      logic: [
        rule("stop", eq("eligible", "no"), {
          type: "setCompletionEnabled",
          target: "p1",
          value: false,
        }),
      ],
    };
    for (const [eligible, on] of [
      ["no", false],
      ["yes", true],
    ] as const) {
      const raw = { p1: { eligible } };
      const logic = logicOf(form, raw);
      expect(logic.completion.p1).toBe(on);
      expect(computeRoute(form as Definition, logic)).toHaveLength(5);
    }
  });

  it("lists a repeating page once per entry, in order, each with its own shown questions", () => {
    const form = {
      steps: [
        page("applicant", [question("name")]),
        repeating("children", [
          question("child"),
          question("school", { visible: false }),
        ]),
        ...ENDING,
      ],
      logic: [
        {
          ...rule("at-school", eq("child", "Ann"), show("school")),
          scope: "children",
        },
      ],
    };
    const raw = {
      children: [{ child: "Ann" }, { child: "Bo" }, { child: "Cy" }],
    };
    expect(route(form, raw).slice(0, 4)).toEqual([
      { page: "applicant", questions: ["name"] },
      { page: "children", entry: 0, questions: ["child", "school"] },
      { page: "children", entry: 1, questions: ["child"] },
      { page: "children", entry: 2, questions: ["child"] },
    ]);
  });

  it("lists no entry of a hidden repeating page", () => {
    const form = {
      steps: [
        page("p1", [question("has-children")]),
        page("children", [question("child")], {
          visible: false,
          repeat: { min: 1, addLabel: "Add another?" },
        }),
        ...ENDING,
      ],
      logic: [rule("parent", eq("has-children", "yes"), show("children"))],
    };
    const raw = { children: [{ child: "Ann" }] };
    expect(route(form, raw).map(({ page }) => page)).not.toContain("children");
  });
});

describe("reviewItems", () => {
  it("lists each shown page's shown, answered questions, with the title and label logic resolved", () => {
    const form = {
      steps: [
        page("about", [question("name"), question("partner")]),
        ...ENDING,
      ],
      logic: [
        rule(
          "married",
          eq("name", "Ada"),
          set("setTitle", "about", "About you and your partner"),
          set("setLabel", "partner", [
            "Partner of ",
            { answer: "name", fallback: "you" },
          ]),
        ),
      ],
    };
    expect(review(form, { about: { name: "Ada", partner: "Bo" } })).toEqual([
      {
        page: "about",
        title: "About you and your partner",
        items: [
          { question: "name", label: "name", answer: "Ada" },
          {
            question: "partner",
            label: ["Partner of ", { answer: "name", fallback: "you" }],
            answer: "Bo",
          },
        ],
      },
      {
        page: "declaration",
        title: "declaration",
        items: [],
      },
    ]);
    expect(review(form, { about: { name: "Cy" } })[0]).toEqual({
      page: "about",
      title: "about",
      items: [{ question: "name", label: "name", answer: "Cy" }],
    });
  });

  it("leaves out a hidden question even when it holds a stale answer, and every page logic hides or a goTo skips (#737)", () => {
    const form = {
      steps: [
        page("p1", [question("path"), question("extra", { visible: false })]),
        page("p2", [question("skipped")]),
        page("p3", [question("hidden-page")], { visible: false }),
        page("p4", [question("kept")]),
        ...ENDING,
      ],
      logic: [
        rule("extra", eq("path", "long"), show("extra")),
        rule("short", eq("path", "short"), {
          type: "goTo",
          from: "p1",
          target: "p4",
        }),
      ],
    };
    const raw = {
      p1: { path: "short", extra: "stale" },
      p2: { skipped: "stale" },
      p3: { "hidden-page": "stale" },
      p4: { kept: "yes" },
    };
    expect(review(form, raw).map(({ page, items }) => [page, items])).toEqual([
      ["p1", [{ question: "path", label: "path", answer: "short" }]],
      ["p4", [{ question: "kept", label: "kept", answer: "yes" }]],
      ["declaration", []],
    ]);
  });

  it("leaves out unanswered questions, and keeps a page's section when none is answered, as the review page shows it today", () => {
    const form = {
      steps: [
        page("p1", [
          question("blank"),
          question("spaces"),
          question("filled"),
          choice("radio", ["a", "b"]),
          choice("ticks", ["a", "b"], {
            config: { selection: "multiple", presentation: "checkboxes" },
          }),
          question("when", { kind: "date" }),
        ]),
        page("p2", [question("nothing")]),
        ...ENDING,
      ],
    };
    const raw = {
      p1: { blank: "", spaces: "  ", filled: "x", ticks: [] },
    };
    expect(review(form, raw).slice(0, 2)).toEqual([
      {
        page: "p1",
        title: "p1",
        items: [{ question: "filled", label: "filled", answer: "x" }],
      },
      { page: "p2", title: "p2", items: [] },
    ]);
  });

  it("leaves out an answer its kind can't read: Kept for a dropdown option no longer in the form; CHANGED for a multiple choice holding one, which loses the options still in the form too, where the review showed their labels (and an accordion the stale value raw)", () => {
    const form = {
      steps: [
        page("p1", [
          choice("parish", ["st-michael"]),
          choice("conditions", ["asthma"], {
            config: { selection: "multiple", presentation: "accordion" },
          }),
          choice("ticks", ["x"], {
            config: { selection: "multiple", presentation: "checkboxes" },
          }),
        ]),
        ...ENDING,
      ],
    };
    const raw = {
      p1: {
        parish: "gone",
        conditions: ["asthma", "gone"],
        ticks: ["x", "gone"],
      },
    };
    expect(review(form, raw)[0].items).toEqual([]);
  });

  it('lists a shown question with no answer, as Missing, with `includeUnanswered`, for `emptyAnswers: "show"` (#66); never a hidden one or one not to review', () => {
    const form = {
      steps: [
        page("p1", [
          question("filled"),
          question("blank"),
          question("photo", { kind: "file" }),
          choice("parish", ["st-michael"]),
          question("shy", { visible: false }),
          question("internal", { review: false }),
          question("coordinates", { kind: "hidden" }),
        ]),
        ...ENDING,
      ],
    };
    const raw = {
      p1: { filled: "x", parish: "gone", shy: "stale", internal: "y" },
    };
    const logic = logicOf(form, raw);
    const items = (includeUnanswered?: boolean) =>
      reviewItems(form as Definition, logic, { includeUnanswered })[0].items;
    expect(items(true)).toEqual([
      { question: "filled", label: "filled", answer: "x" },
      { question: "blank", label: "blank", answer: Missing },
      { question: "photo", label: "photo", answer: Missing },
      { question: "parish", label: "parish", answer: Missing },
    ]);
    expect(items()).toEqual([
      { question: "filled", label: "filled", answer: "x" },
    ]);
  });

  it("CHANGED: leaves out a file question with no upload, where the review showed 'No file selected'; the email left it out", () => {
    const form = {
      steps: [page("p1", [question("photo", { kind: "file" })]), ...ENDING],
    };
    expect(review(form, { p1: { photo: [] } })[0].items).toEqual([]);
    expect(review(form, { p1: {} })[0].items).toEqual([]);
  });

  it("leaves out a question with `review: false`, and a `hidden` question, which the applicant never saw (v1's `ui.hidden`)", () => {
    const form = {
      steps: [
        page("p1", [
          question("address", { kind: "address-lookup" }),
          question("coordinates", { kind: "hidden" }),
          question("internal", { review: false }),
        ]),
        ...ENDING,
      ],
    };
    const raw = {
      p1: { address: "1 Bay St", coordinates: "13.1,-59.6", internal: "x" },
    };
    expect(review(form, raw)[0].items).toEqual([
      { question: "address", label: "address", answer: "1 Bay St" },
    ]);
  });

  it("reads `review` from the placed question: a components/show-hide ref with no overrides has no item, and the answer it reveals keeps its own (#75)", () => {
    const registry = {
      "components/show-hide": {
        label: "Show / hide",
        kind: "boolean" as const,
        config: { presentation: "disclosure" as const },
        review: false,
      },
    };
    const form = {
      steps: [
        page("p1", [
          { type: "question", ref: "components/show-hide", id: "more" },
          question("details", { visible: false }),
        ]),
        ...ENDING,
      ],
      logic: [rule("open", eq("more", true), show("details"))],
    };
    const raw = { p1: { more: true, details: "Revealed" } };
    expect(review(form, raw, { registry })[0].items).toEqual([
      { question: "details", label: "details", answer: "Revealed" },
    ]);
    expect(() =>
      reviewItems(form as Definition, logicOf(form, raw, { registry })),
    ).toThrow('The registry has no "components/show-hide"');
  });

  it("gives no section to a page with nothing to review: content only, as the intro, review and confirmation pages, or only questions left out", () => {
    const form = {
      steps: [
        page("intro", [content("welcome")]),
        page("p1", [question("q")]),
        page("p2", [question("internal", { review: false })]),
        ...ENDING,
      ],
    };
    expect(review(form, { p1: { q: "a" } }).map(({ page }) => page)).toEqual([
      "p1",
      "declaration",
    ]);
  });

  it("lists the declaration's answers after the review page, as the email does; the review page takes the sections before it (#66)", () => {
    const form = { steps: [page("p1", [question("q")]), ...ENDING] };
    const raw = { p1: { q: "a" }, declaration: { confirm: "yes" } };
    expect(review(form, raw)[1]).toEqual({
      page: "declaration",
      title: "declaration",
      items: [{ question: "confirm", label: "confirm", answer: "yes" }],
    });
  });

  it("lists each entry of a repeating page as its own section: an answer one entry showed and another hid stays in the first only", () => {
    const form = {
      steps: [
        repeating("children", [
          question("child"),
          question("school", { visible: false }),
        ]),
        ...ENDING,
      ],
      logic: [
        {
          ...rule(
            "at-school",
            eq("child", "Ann"),
            show("school"),
            set("setLabel", "school", "Ann's school"),
          ),
          scope: "children",
        },
      ],
    };
    const raw = {
      children: [
        { child: "Ann", school: "Harrison" },
        { child: "Bo", school: "Stale" },
      ],
    };
    expect(review(form, raw).slice(0, 2)).toEqual([
      {
        page: "children",
        entry: 0,
        title: "children",
        items: [
          { question: "child", label: "child", answer: "Ann" },
          { question: "school", label: "Ann's school", answer: "Harrison" },
        ],
      },
      {
        page: "children",
        entry: 1,
        title: "children",
        items: [{ question: "child", label: "child", answer: "Bo" }],
      },
    ]);
  });
});
