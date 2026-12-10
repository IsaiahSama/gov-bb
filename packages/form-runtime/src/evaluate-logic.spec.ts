import {
  type LogicContext,
  type LogicResult,
  Invalid,
  Missing,
  evaluateLogic,
  placeRefs,
} from "./index";

const TODAY = "2026-10-04";

type Definition = Parameters<typeof evaluateLogic>[0];
type Form = { steps: unknown[]; logic?: unknown[]; calculated?: unknown[] };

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
const content = (id: string, fields: object = {}) => ({
  type: "content",
  id,
  kind: "paragraph",
  content: id,
  ...fields,
});
const list = (id: string, items: unknown[]) => ({
  type: "content",
  id,
  kind: "list",
  content: id,
  config: { items },
});
const item = (id: string, fields: object = {}) => ({
  id,
  content: id,
  ...fields,
});

const a = (id: string) => ({ answer: id });
const cmp = (op: string, left: unknown, right: unknown) => ({
  op,
  left,
  right,
});
const eq = (left: unknown, right: unknown) => cmp("eq", left, right);
const all = (...conditions: unknown[]) => ({ op: "all", conditions });
const any = (...conditions: unknown[]) => ({ op: "any", conditions });
const not = (condition: unknown) => ({ op: "not", condition });
const empty = (value: unknown) => ({ op: "empty", value });
// v1's notEqual, as the converter writes it (form-types' v2/expressions.ts).
const notEqual = (id: string, value: unknown) =>
  any(empty(a(id)), cmp("ne", a(id), value));

const rule = (id: string, when: unknown, ...actions: unknown[]) => ({
  id,
  when,
  actions,
});
const setVisible = (value: boolean, ...targets: unknown[]) => ({
  type: "setVisible",
  targets,
  value,
});
const show = (...targets: unknown[]) => setVisible(true, ...targets);
const hide = (...targets: unknown[]) => setVisible(false, ...targets);
const set = (type: string, target: string, value: unknown) => ({
  type,
  target,
  value,
});
const error = (target: string, message: string) => ({
  type: "error",
  target,
  message,
});

const run = (
  form: Form,
  raw: Record<string, unknown> = {},
  context: LogicContext = {},
) =>
  evaluateLogic({ timeZone: "America/Barbados", ...form } as Definition, raw, {
    today: TODAY,
    ...context,
  });

/*
 * Every action. Two rules change one property: `first` fires when `pick`
 * holds "1", `second` when it holds "2". "12" fires both, "0" neither, and
 * an unanswered `pick` leaves both unknown.
 */
const BASE = {
  steps: [
    page("p1", [
      question("pick"),
      question("q", {
        required: { value: false, message: "Enter q" },
        hint: "Hint",
      }),
      question("shy", { visible: false }),
      question("colour", {
        kind: "choice",
        options: [{ id: "red", label: "Red", value: "red" }],
        config: { selection: "single", presentation: "radio" },
      }),
      content("note"),
      list("steps-list", [item("first")]),
    ]),
    page("p2"),
    page("p3"),
    page("p4"),
  ],
  calculated: [{ id: "c", valueType: "string", expression: "start" }],
};

type Row = {
  name: string;
  action: (value: never) => unknown;
  // The starting value, the first rule's and the second rule's.
  values: unknown[];
  read: (result: LogicResult) => unknown;
};

const ACTIONS: Row[] = [
  {
    name: "setVisible on a question",
    action: (value: boolean) => setVisible(value, "shy"),
    values: [false, true, false],
    read: (r) => r.visible.shy,
  },
  {
    name: "setVisible on a page",
    action: (value: boolean) => setVisible(value, "p2"),
    values: [true, false, true],
    read: (r) => r.visible.p2,
  },
  {
    name: "setVisible on a content block",
    action: (value: boolean) => setVisible(value, "note"),
    values: [true, false, true],
    read: (r) => r.visible.note,
  },
  {
    name: "setVisible on an option",
    action: (value: boolean) =>
      setVisible(value, { question: "colour", option: "red" }),
    values: [true, false, true],
    read: (r) => r.options.colour.red,
  },
  {
    name: "setVisible on a part",
    action: (value: boolean) =>
      setVisible(value, { question: "q", part: "label" }),
    values: [true, false, true],
    read: (r) => r.parts.q.label,
  },
  {
    name: "setVisible on a list item",
    action: (value: boolean) =>
      setVisible(value, { list: "steps-list", item: "first" }),
    values: [true, false, true],
    read: (r) => r.items["steps-list"].first,
  },
  {
    name: "setRequired",
    action: (value: boolean) => set("setRequired", "q", value),
    values: [false, true, false],
    read: (r) => r.required.q,
  },
  {
    name: "setLabel",
    action: (value: string) => set("setLabel", "q", value),
    values: ["q", "One", "Two"],
    read: (r) => r.labels.q,
  },
  {
    name: "setHint",
    action: (value: string) => set("setHint", "q", value),
    values: ["Hint", "One", "Two"],
    read: (r) => r.hints.q,
  },
  {
    name: "setTitle",
    action: (value: string) => set("setTitle", "p2", value),
    values: ["p2", "One", "Two"],
    read: (r) => r.titles.p2,
  },
  {
    name: "setValue",
    action: (value: string) => set("setValue", "c", value),
    values: ["start", "one", "two"],
    read: (r) => r.values.c,
  },
  {
    name: "goTo",
    action: (target: string) => ({ type: "goTo", from: "p1", target }),
    values: [undefined, "p3", "p4"],
    read: (r) => r.goTo.p1,
  },
  {
    name: "setCompletionEnabled",
    action: (value: boolean) => set("setCompletionEnabled", "p1", value),
    values: [true, false, true],
    read: (r) => r.completion.p1,
  },
];

const twoRules = (
  action: (value: never) => unknown,
  one: unknown,
  two: unknown,
) => [
  rule("first", cmp("contains", a("pick"), "1"), action(one as never)),
  rule("second", cmp("contains", a("pick"), "2"), action(two as never)),
];

describe.each(ACTIONS)(
  "$name",
  ({ action, values: [start, one, two], read }) => {
    const form = { ...BASE, logic: twoRules(action, one, two) };
    const at = (pick?: string) => read(run(form, { p1: { pick } }));

    it("holds its starting value while no rule matches", () => {
      expect(at("0")).toEqual(start);
      expect(read(run(BASE))).toEqual(start);
    });

    it("holds it when a condition is unknown: unknown is not a match", () => {
      expect(at()).toEqual(start);
    });

    it("takes the value of the one rule that matches", () => {
      expect(at("1")).toEqual(one);
      expect(at("2")).toEqual(two);
    });

    it("takes the last of two that match", () => {
      expect(at("12")).toEqual(two);
    });

    it("ignores a rule with enabled: false", () => {
      const [first, second] = twoRules(action, one, two);
      const off = { ...BASE, logic: [first, { ...second, enabled: false }] };
      expect(read(run(off, { p1: { pick: "12" } }))).toEqual(one);
    });
  },
);

it("in one rule, a later action beats an earlier one", () => {
  const form = {
    ...BASE,
    logic: [
      rule(
        "both",
        true,
        set("setLabel", "q", "Earlier"),
        set("setLabel", "q", "Later"),
      ),
    ],
  };
  expect(run(form).labels.q).toBe("Later");
});

describe("error", () => {
  const form = {
    ...BASE,
    logic: twoRules((message: string) => error("q", message), "One", "Two"),
  };
  const errors = (pick?: string, extra: unknown[] = []) =>
    run({ ...form, logic: [...form.logic, ...extra] }, { p1: { pick } }).errors;

  it("has none while no rule matches, or a condition is unknown", () => {
    expect(errors("0")).toEqual({});
    expect(errors()).toEqual({});
  });

  it("keeps one matching rule's message", () => {
    expect(errors("1")).toEqual({ q: ["One"] });
  });

  it("accumulates the messages of every rule that matches, in order", () => {
    expect(errors("12")).toEqual({ q: ["One", "Two"] });
  });

  it("drops an error on a hidden question", () => {
    expect(errors("12", [rule("hide-q", true, hide("q"))])).toEqual({});
  });

  it("puts an error on a page, and drops it while the page is hidden", () => {
    const onPage = rule("page", true, error("p2", "Not yet"));
    expect(errors("0", [onPage])).toEqual({ p2: ["Not yet"] });
    expect(errors("0", [onPage, rule("hide-p2", true, hide("p2"))])).toEqual(
      {},
    );
  });
});

describe("visibility", () => {
  const CHOICE = question("choice", {
    kind: "choice",
    options: [
      { id: "x", label: "X", value: "x" },
      { id: "y", label: "Y", value: "y", visible: false },
    ],
    config: { selection: "single", presentation: "radio" },
  });
  const steps = [
    page("p1", [question("gate")]),
    page("p2", [
      question("q", {
        hint: [content("hint-note")],
        parts: { hint: { visible: false } },
      }),
      CHOICE,
      list("todo", [
        item("one", {
          items: [item("one-a"), item("one-b", { visible: false })],
        }),
        item("two", { visible: false }),
      ]),
      {
        ...content("aside"),
        kind: "callout",
        config: { blocks: [content("aside-more")] },
      },
      { ...content("plain-callout"), kind: "callout" },
      {
        ...content("more"),
        kind: "expandable",
        config: { blocks: [list("inner", [item("inner-one")])] },
      },
      {
        ...content("clinics"),
        kind: "list",
        config: { items: { context: "polyclinicContact" } },
      },
    ]),
  ];
  const raw = { p1: { gate: "hide" }, p2: { q: "kept", choice: "x" } };

  it("starts from each element's own `visible`, true when unset", () => {
    const result = run({ steps }, raw);
    expect(result.visible).toMatchObject({ p2: true, q: true, aside: true });
    expect(result.options.choice).toEqual({ x: true, y: false });
    expect(result.parts.q).toEqual({ label: true, hint: false, input: true });
    expect(result.items.todo).toEqual({
      one: true,
      "one-a": true,
      "one-b": false,
      two: false,
    });
  });

  it("a hidden page hides everything on it", () => {
    const logic = [rule("hide-p2", eq(a("gate"), "hide"), hide("p2"))];
    const result = run({ steps, logic }, raw);
    for (const id of [
      "p2",
      "q",
      "choice",
      "todo",
      "aside",
      "aside-more",
      "plain-callout",
      "more",
      "inner",
      "clinics",
      "hint-note",
    ])
      expect(result.visible[id]).toBe(false);
    expect(result.options.choice).toEqual({ x: false, y: false });
    expect(result.parts.q).toEqual({ label: false, hint: false, input: false });
    expect(result.items).toEqual({
      todo: { one: false, "one-a": false, "one-b": false, two: false },
      inner: { "inner-one": false },
    });
    expect(result.answers).toMatchObject({ q: Missing, choice: Missing });
  });

  it("a block hides the blocks and list items it holds, and an item its items", () => {
    const logic = [
      rule("r", true, hide("aside", "more", { list: "todo", item: "one" })),
    ];
    const result = run({ steps, logic }, raw);
    expect(result.visible).toMatchObject({ "aside-more": false, inner: false });
    expect(result.items.inner).toEqual({ "inner-one": false });
    expect(result.items.todo).toMatchObject({ one: false, "one-a": false });
  });

  it("a hidden input part hides its question, so its answer reads as Missing", () => {
    const logic = [rule("r", true, hide({ question: "q", part: "input" }))];
    const result = run({ steps, logic }, raw);
    expect(result.visible.q).toBe(false);
    expect(result.parts.q).toEqual({ label: false, hint: false, input: false });
    expect(result.answers.q).toBe(Missing);
  });

  it("a hint part shows its hint's blocks", () => {
    const logic = [rule("r", true, show({ question: "q", part: "hint" }))];
    expect(run({ steps }, raw).visible["hint-note"]).toBe(false);
    expect(run({ steps, logic }, raw).visible["hint-note"]).toBe(true);
  });

  it("hiding an option, a label or a hint changes only what shows: the answer stays", () => {
    const logic = [
      rule(
        "r",
        true,
        hide(
          { question: "choice", option: "x" },
          { question: "q", part: "label" },
          { question: "q", part: "hint" },
        ),
      ),
    ];
    const result = run({ steps, logic }, raw);
    expect(result.options.choice.x).toBe(false);
    expect(result.parts.q).toEqual({ label: false, hint: false, input: true });
    expect(result.answers).toMatchObject({ q: "kept", choice: "x" });
  });

  it("reads a choice's option through `selected`, and leaves an inline hint as text", () => {
    const inline = ["See ", { text: "the guide", marks: ["bold"] }];
    const form = {
      steps: [
        page("p1", [
          CHOICE,
          question("more", { visible: false, hint: inline }),
        ]),
      ],
      logic: [
        rule(
          "r",
          { op: "selected", question: "choice", option: "x" },
          show("more"),
        ),
      ],
    };
    const result = run(form, { p1: { choice: "x" } });
    expect(result.visible.more).toBe(true);
    expect(result.hints.more).toEqual(inline);
    // The inline parts are text, not blocks: none gets a visibility.
    expect(Object.keys(result.visible)).toEqual(["p1", "choice", "more"]);
  });

  it("never hides a `hidden` question, even on a hidden or skipped page, so its answer always reads (#84)", () => {
    const coordinates = question("coordinates", { kind: "hidden" });
    const raw = { p2: { coordinates: "13.1,-59.6" } };
    const hidden = {
      steps: [page("p1"), page("p2", [coordinates], { visible: false })],
    };
    const skipped = {
      steps: [page("p1"), page("p2", [coordinates]), page("p3")],
      logic: [rule("jump", true, { type: "goTo", from: "p1", target: "p3" })],
    };
    for (const form of [hidden, skipped]) {
      const result = run(form, raw);
      expect(result.visible).toMatchObject({ p2: false, coordinates: true });
      expect(result.answers.coordinates).toBe("13.1,-59.6");
    }
  });
});

describe("goTo", () => {
  const steps = [
    page("p1", [question("route")]),
    page("p2", [question("skipped")]),
    page("p3", [question("goes")]),
    page("p4", [question("later")]),
  ];
  const jump = rule("jump", eq(a("route"), "short"), {
    type: "goTo",
    from: "p1",
    target: "p4",
  });
  const raw = {
    p1: { route: "short" },
    p2: { skipped: "a" },
    p3: { goes: "b" },
    p4: { later: "c" },
  };

  it("hides the pages it skips, and their answers read as Missing", () => {
    const result = run({ steps, logic: [jump] }, raw);
    expect(result.goTo).toEqual({ p1: "p4" });
    expect(result.visible).toMatchObject({ p2: false, p3: false, p4: true });
    expect(result.answers).toEqual({
      route: "short",
      skipped: Missing,
      goes: Missing,
      later: "c",
    });
  });

  it("skips nothing from a page that is hidden, since its Continue never runs", () => {
    const hideP1 = rule("hide-p1", true, hide("p1"));
    const always = { ...jump, when: true };
    const result = run({ steps, logic: [hideP1, always] }, raw);
    expect(result.goTo).toEqual({ p1: "p4" });
    expect(result.visible).toMatchObject({ p2: true, p3: true });
  });
});

describe("order: rules run in the document order of their targets", () => {
  it("a rule reads an earlier hidden answer as Missing, whatever was stored", () => {
    const steps = [
      page("p1", [question("gate"), question("hidden-one")]),
      page("p2", [question("reads-it", { visible: false })]),
    ];
    const logic = [
      rule("hide", eq(a("gate"), "hide"), hide("hidden-one")),
      rule("show", eq(a("hidden-one"), "yes"), show("reads-it")),
      rule(
        "empty",
        empty(a("hidden-one")),
        set("setLabel", "reads-it", "Empty"),
      ),
    ];
    const answered = { p1: { gate: "hide", "hidden-one": "yes" } };
    const result = run({ steps, logic }, answered);
    expect(result.visible["reads-it"]).toBe(false);
    expect(result.labels["reads-it"]).toBe("Empty");
    expect(result.answers["hidden-one"]).toBe(Missing);
  });

  it("judges a rule afresh at each target, so a later question it reads is read as it stands", () => {
    const steps = [
      page("p1", [
        question("gate"),
        question("before", { visible: false }),
        question("t"),
        question("after", { visible: false }),
      ]),
    ];
    const logic = [
      rule("hide-t", eq(a("gate"), "hide"), hide("t")),
      rule("show-both", eq(a("t"), "yes"), show("before", "after")),
    ];
    const result = run({ steps, logic }, { p1: { gate: "hide", t: "yes" } });
    expect(result.visible).toMatchObject({
      before: true,
      t: false,
      after: false,
    });
  });

  it("judges a page's visibility before its elements, and its title after them", () => {
    const steps = [
      page("p1"),
      page("p2", [
        content("note", { visible: false }),
        question("q2", { visible: false }),
      ]),
    ];
    const logic = [
      rule(
        "seen",
        eq(a("q2"), "x"),
        show("p3", "note"),
        set("setTitle", "p2", "Seen"),
      ),
    ];
    const result = run(
      { steps: [...steps, page("p3", [], { visible: false })], logic },
      { p2: { q2: "x" } },
    );
    expect(result.visible).toMatchObject({ note: true, q2: false, p3: false });
    expect(result.titles.p2).toBe("p2");
  });

  it("reads a hidden answer as Missing whatever `settings.hiddenAnswers` says", () => {
    const steps = [page("p1", [question("gone", { visible: false })])];
    for (const hiddenAnswers of ["retain", "clear"]) {
      const form = { steps, settings: { hiddenAnswers } };
      expect(run(form, { p1: { gone: "stale" } }).answers.gone).toBe(Missing);
    }
  });
});

describe("calculated values", () => {
  it("are worked out where they are read, from the answers as they stand there", () => {
    const steps = [
      page("p1", [
        question("gate"),
        question("before", { visible: false }),
        question("h"),
        question("after", { visible: false }),
      ]),
    ];
    const calculated = [{ id: "c", valueType: "string", expression: a("h") }];
    const logic = [
      rule("hide-h", eq(a("gate"), "hide"), hide("h")),
      rule("show", not(empty({ value: "c" })), show("before", "after")),
    ];
    const result = run(
      { steps, logic, calculated },
      { p1: { gate: "hide", h: "x" } },
    );
    expect(result.visible).toMatchObject({ before: true, after: false });
    expect(result.values.c).toBe(Missing);
  });

  it("are Invalid when the result isn't their valueType", () => {
    const calculated = [
      { id: "n", valueType: "number", expression: "5" },
      { id: "d", valueType: "date", expression: "2026-02-30" },
      { id: "ok", valueType: "date", expression: "2026-02-28" },
      { id: "yes", valueType: "boolean", expression: true },
      { id: "none", valueType: "number", expression: a("q") },
      {
        id: "bad",
        valueType: "number",
        expression: { op: "divide", args: [1, 0] },
      },
    ];
    const result = run({ steps: [page("p1", [question("q")])], calculated });
    expect(result.values).toEqual({
      n: Invalid,
      d: Invalid,
      ok: "2026-02-28",
      yes: true,
      none: Missing,
      bad: Invalid,
    });
  });

  it("report a cycle with the ids involved", () => {
    const calculated = [
      {
        id: "a",
        valueType: "number",
        expression: { op: "add", args: [{ value: "b" }, 1] },
      },
      {
        id: "b",
        valueType: "number",
        expression: { value: "a", scope: "form" },
      },
    ];
    expect(() => run({ steps: [page("p1")], calculated })).toThrow(
      "Calculated values read each other in a cycle: a → b → a",
    );
  });

  it("name only the values in the cycle, not one that leads into it", () => {
    const calculated = [
      { id: "x", valueType: "number", expression: { value: "a" } },
      { id: "a", valueType: "number", expression: { value: "b" } },
      { id: "b", valueType: "number", expression: { value: "a" } },
    ];
    expect(() => run({ steps: [page("p1")], calculated })).toThrow(
      /^Calculated values read each other in a cycle: a → b → a$/,
    );
  });

  it("count what a setValue rule reads, its condition and its value, in a cycle", () => {
    const calculated = [{ id: "c", valueType: "number", expression: 1 }];
    const steps = [page("p1")];
    const byCondition = [
      rule("r", eq({ value: "c" }, 1), set("setValue", "c", 2)),
    ];
    const byValue = [rule("r", true, set("setValue", "c", { value: "c" }))];
    for (const logic of [byCondition, byValue])
      expect(() => run({ steps, logic, calculated })).toThrow("c → c");
    // A rule turned off can't recurse.
    expect(
      run({ steps, logic: [{ ...byValue[0], enabled: false }], calculated })
        .values,
    ).toEqual({ c: 1 });
  });

  it("aren't a cycle when two read the same value, or a lookup returns another's id as text", () => {
    const calculated = [
      {
        id: "top",
        valueType: "number",
        expression: {
          op: "add",
          args: [{ value: "left" }, { value: "right" }],
        },
      },
      { id: "left", valueType: "number", expression: { value: "base" } },
      { id: "right", valueType: "number", expression: { value: "base" } },
      { id: "base", valueType: "number", expression: 2 },
      {
        id: "name",
        valueType: "string",
        expression: {
          op: "lookup",
          args: ["k"],
          entries: [{ key: "k", value: "name" }],
          fallback: "",
        },
      },
    ];
    expect(run({ steps: [page("p1")], calculated }).values).toEqual({
      top: 4,
      left: 2,
      right: 2,
      base: 2,
      name: "name",
    });
  });

  it("are worked out once while no question hides, so values that share what they read cost no more (#115)", () => {
    // Each reads the one before twice: worked out at every read, the last
    // would cost 2^n. `expression` is read once by the cycle check and once
    // per working out.
    let workings = 0;
    const calculated = Array.from({ length: 10 }, (_, i) => ({
      id: `v${i}`,
      valueType: "number",
      get expression() {
        workings += 1;
        const before = { value: `v${i - 1}` };
        return i === 0 ? 1 : { op: "add", args: [before, before] };
      },
    }));
    expect(run({ steps: [page("p1")], calculated }).values.v9).toBe(512);
    expect(workings).toBe(20);
  });
});

describe("context", () => {
  afterEach(() => vi.restoreAllMocks());

  it("pins today once per pass, in the form's time zone", () => {
    // Midnight in Honolulu falls between the two reads: unpinned, the second
    // rule would read the next day. In Barbados both are 4 October.
    vi.spyOn(Date, "now")
      .mockReturnValueOnce(Date.parse("2026-10-04T09:59:59Z"))
      .mockReturnValue(Date.parse("2026-10-04T10:00:01Z"));
    const yesterday = eq({ context: "today" }, "2026-10-03");
    const result = evaluateLogic(
      {
        timeZone: "Pacific/Honolulu",
        steps: [
          page("p1", [
            question("one", { visible: false }),
            question("two", { visible: false }),
          ]),
        ],
        logic: [rule("r", yesterday, show("one", "two"))],
      } as Definition,
      {},
    );
    expect(result.visible).toMatchObject({ one: true, two: true });
  });

  it("passes the submission reference to conditions", () => {
    const steps = [page("p1", [question("q", { visible: false })])];
    const logic = [
      rule("r", eq({ context: "submissionReference" }, "REF-1"), show("q")),
    ];
    expect(run({ steps, logic }).visible.q).toBe(false);
    expect(
      run({ steps, logic }, {}, { submissionReference: "REF-1" }).visible.q,
    ).toBe(true);
  });

  it("reads a component ref placeRefs placed once from the registry, under its own key", () => {
    const registry = {
      "components/first-name": {
        kind: "text" as const,
        label: "First name",
        required: { value: true, message: "Enter your first name" },
      },
    };
    const steps = [
      page("p1", [
        { type: "question", ref: "components/first-name", key: "name" },
      ]),
    ];
    const unplaced = { steps } as Parameters<typeof placeRefs>[0];
    const result = run(placeRefs(unplaced, registry), {
      p1: { name: "Ada" },
    });
    expect(result.required["first-name"]).toBe(true);
    expect(result.labels["first-name"]).toBe("First name");
    expect(result.answers["first-name"]).toBe("Ada");
    expect(() => placeRefs(unplaced, {})).toThrow(
      'The registry has no "components/first-name"',
    );
  });

  it("reads a page's answers only from its group", () => {
    const steps = [page("p1", [question("q")])];
    expect(run({ steps }, { p1: "not a group" }).answers.q).toBe(Missing);
    expect(run({ steps }, { p1: null }).answers.q).toBe(Missing);
  });
});

describe("definition errors throw (#90's validator is the guarantee)", () => {
  it("a reference to no question or calculated value", () => {
    const steps = [page("p1", [question("q", { visible: false })])];
    expect(() =>
      run({ steps, logic: [rule("r", eq(a("nope"), 1), show("q"))] }),
    ).toThrow('The form has no question "nope"');
    expect(() =>
      run({ steps, logic: [rule("r", eq({ value: "nope" }, 1), show("q"))] }),
    ).toThrow('The form has no calculated value "nope"');
  });
});

const REPEAT = { min: 1, addLabel: "Add another?" };
const repeating = (id: string, elements: unknown[] = [], fields: object = {}) =>
  page(id, elements, { repeat: REPEAT, ...fields });
const scoped = (scope: string, ...rules: object[]) =>
  rules.map((r) => ({ ...r, scope }));
const fromForm = (id: string) => ({ answer: id, scope: "form" });

describe("repeats (#110)", () => {
  it("runs a scoped rule once per entry, so two entries differ in visibility, required state, text and errors", () => {
    const steps = [
      repeating("jobs", [
        question("has-job"),
        question("employer", {
          visible: false,
          required: { value: false, message: "Enter the employer" },
          hint: "Hint",
        }),
      ]),
    ];
    const logic = scoped(
      "jobs",
      rule(
        "employed",
        eq(a("has-job"), "yes"),
        show("employer"),
        set("setRequired", "employer", true),
        set("setLabel", "employer", "Employer name"),
        set("setHint", "employer", "Where you work"),
        error("employer", "Check the employer"),
      ),
    );
    const result = run(
      { steps, logic },
      {
        jobs: [
          { "has-job": "yes", employer: "ACME" },
          { "has-job": "no", employer: "Stale" },
        ],
      },
    );
    const [first, second] = result.entries.jobs;
    expect(first).toMatchObject({
      visible: { "has-job": true, employer: true },
      required: { employer: true },
      labels: { employer: "Employer name" },
      hints: { employer: "Where you work" },
      errors: { employer: ["Check the employer"] },
      answers: { "has-job": "yes", employer: "ACME" },
    });
    expect(second).toMatchObject({
      visible: { "has-job": true, employer: false },
      required: { employer: false },
      labels: { employer: "employer" },
      hints: { employer: "Hint" },
      errors: {},
      answers: { "has-job": "no", employer: Missing },
    });
    // The page itself is the form's; its questions are only its entries'.
    expect(result.visible).toEqual({ jobs: true });
    expect(result.answers).toEqual({});
  });

  it("keys the entries and their count by the page's key, as its answers are (#7)", () => {
    const steps = [
      repeating("jobs-page", [question("has-job")], {
        key: "jobs",
        repeat: { min: 3, addLabel: "Add another?" },
      }),
    ];
    const result = run(
      { steps },
      { jobs: [{ "has-job": "a" }, { "has-job": "b" }] },
    );
    expect(result.entries.jobs.map((entry) => entry.answers)).toEqual([
      { "has-job": "a" },
      { "has-job": "b" },
    ]);
    expect(result.counts).toEqual({ jobs: "below-min" });
    expect(result.visible).toEqual({ "jobs-page": true });
  });

  describe("references", () => {
    const steps = [
      page("about", [question("country")]),
      repeating("people", [
        question("name"),
        question("passport", { visible: false }),
      ]),
      repeating("pets", [question("pet")]),
      page("end", [question("done", { visible: false })]),
    ];
    const raw = {
      about: { country: "BB" },
      people: [{ name: "A" }, { name: "B" }],
      pets: [{ pet: "cat" }],
    };
    const throws = (logic: unknown[], message: string) =>
      expect(() => run({ steps, logic }, raw)).toThrow(message);

    it('read the current entry when unscoped or `scope: "current"`, and the form with `scope: "form"`', () => {
      const passport = (when: unknown) =>
        run(
          { steps, logic: scoped("people", rule("r", when, show("passport"))) },
          raw,
        ).entries.people.map((entry) => entry.visible.passport);
      expect(passport(eq(a("name"), "B"))).toEqual([false, true]);
      expect(passport(eq({ answer: "name", scope: "current" }, "B"))).toEqual([
        false,
        true,
      ]);
      expect(passport(eq(fromForm("country"), "BB"))).toEqual([true, true]);
    });

    it("throw when they cross a scope any other way: the definition is wrong (#90)", () => {
      throws(
        scoped("people", rule("r", eq(a("country"), "BB"), show("passport"))),
        '"country" is outside the repeating page "people": read it with scope "form"',
      );
      throws(
        scoped(
          "people",
          rule("r", eq(fromForm("name"), "A"), show("passport")),
        ),
        '"name" is on the repeating page "people": only what runs per entry of it reads it',
      );
      throws(
        scoped("people", rule("r", eq(a("pet"), "cat"), show("passport"))),
        '"pet" is on the repeating page "pets"',
      );
      throws(
        [rule("r", eq(a("name"), "A"), show("done"))],
        '"name" is on the repeating page "people"',
      );
      throws(
        [
          rule(
            "r",
            eq({ answer: "country", scope: "current" }, "BB"),
            show("done"),
          ),
        ],
        '"country" has scope "current" outside a repeat',
      );
    });

    it("throw when a rule changes what is outside its scope", () => {
      throws(
        [rule("r", true, show("passport"))],
        'Rule "r" changes a target outside its scope: setVisible passport',
      );
      throws(
        scoped("people", rule("r", true, show("done"))),
        'Rule "r" changes a target outside its scope: setVisible done',
      );
    });
  });

  it("a form rule hides a repeated page and every entry, and retitles it once for all", () => {
    const steps = [
      page("gate", [question("wants")]),
      repeating(
        "jobs",
        [
          question("employer", {
            required: { value: true, message: "Enter the employer" },
          }),
          question("coordinates", { kind: "hidden" }),
        ],
        { visible: false },
      ),
    ];
    const logic = [
      rule(
        "jobs",
        eq(a("wants"), "yes"),
        show("jobs"),
        set("setTitle", "jobs", "Your jobs"),
      ),
    ];
    const raw = {
      jobs: [
        { employer: "ACME", coordinates: "13.1,-59.6" },
        { employer: "B" },
      ],
    };
    const hidden = run({ steps, logic }, { ...raw, gate: { wants: "no" } });
    expect(hidden.visible.jobs).toBe(false);
    expect(hidden.titles.jobs).toBe("jobs");
    // Required is decided whatever the visibility (#115 ANDs them), and a
    // `hidden` question is never hidden (#84).
    expect(hidden.entries.jobs).toEqual([
      expect.objectContaining({
        visible: { employer: false, coordinates: true },
        required: { employer: true, coordinates: false },
        answers: { employer: Missing, coordinates: "13.1,-59.6" },
      }),
      expect.objectContaining({
        visible: { employer: false, coordinates: true },
        required: { employer: true, coordinates: false },
        answers: { employer: Missing, coordinates: Missing },
      }),
    ]);

    const shown = run({ steps, logic }, { ...raw, gate: { wants: "yes" } });
    expect(shown.titles.jobs).toBe("Your jobs");
    expect(shown.entries.jobs.map((entry) => entry.answers.employer)).toEqual([
      "ACME",
      "B",
    ]);
  });

  it('works out a scoped calculated value per entry, and a form one from inside an entry with `scope: "form"`', () => {
    const steps = [
      page("about", [question("surname")]),
      repeating("kids", [
        question("first"),
        question("named-ann", { visible: false }),
        question("lee", { visible: false }),
      ]),
      page("end"),
    ];
    const calculated = [
      { id: "family", valueType: "string", expression: a("surname") },
      {
        id: "full",
        valueType: "string",
        scope: "kids",
        expression: {
          op: "concat",
          args: [a("first"), " ", fromForm("surname")],
        },
      },
    ];
    const logic = scoped(
      "kids",
      rule("nick", eq(a("first"), "Bo"), set("setValue", "full", "Bobby")),
      rule("ann", eq({ value: "full" }, "Ann Lee"), show("named-ann")),
      rule("lee", eq({ value: "family", scope: "form" }, "Lee"), show("lee")),
    );
    const raw = {
      about: { surname: "Lee" },
      kids: [{ first: "Ann" }, { first: "Bo" }],
    };
    const result = run({ steps, calculated, logic }, raw);
    expect(result.entries.kids).toEqual([
      expect.objectContaining({
        visible: { first: true, "named-ann": true, lee: true },
        values: { full: "Ann Lee" },
      }),
      expect.objectContaining({
        visible: { first: true, "named-ann": false, lee: true },
        values: { full: "Bobby" },
      }),
    ]);
    expect(result.values).toEqual({ family: "Lee" });
    expect(() =>
      run(
        {
          steps,
          calculated,
          logic: [rule("r", eq({ value: "full" }, "x"), hide("end"))],
        },
        raw,
      ),
    ).toThrow('"full" is on the repeating page "kids"');
  });

  it("works an entry's value out again once a form question hides after the repeat, so it never holds a stale answer", () => {
    const steps = [
      repeating("kids", [
        question("first"),
        question("named", { visible: false }),
      ]),
      page("end", [question("gate"), question("nick")]),
    ];
    const calculated = [
      {
        id: "nickname",
        valueType: "string",
        scope: "kids",
        expression: fromForm("nick"),
      },
    ];
    const logic = [
      ...scoped(
        "kids",
        rule("named", not(empty({ value: "nickname" })), show("named")),
      ),
      rule("hide-nick", eq(a("gate"), "hide"), hide("nick")),
    ];
    const result = run(
      { steps, calculated, logic },
      { kids: [{ first: "Ann" }], end: { gate: "hide", nick: "Bo" } },
    );
    // Read in the entry while `nick` still showed; settled once it hid.
    expect(result.entries.kids[0].visible.named).toBe(true);
    expect(result.entries.kids[0].values.nickname).toBe(Missing);
  });

  it("works an entry's value out again once a question in the entry hides", () => {
    const steps = [
      repeating("kids", [
        question("gate"),
        question("named", { visible: false }),
        question("nick"),
      ]),
    ];
    const calculated = [
      {
        id: "nickname",
        valueType: "string",
        scope: "kids",
        expression: a("nick"),
      },
    ];
    const logic = scoped(
      "kids",
      rule("named", not(empty({ value: "nickname" })), show("named")),
      rule("hide-nick", eq(a("gate"), "hide"), hide("nick")),
    );
    const result = run(
      { steps, calculated, logic },
      { kids: [{ gate: "hide", nick: "Bo" }] },
    );
    // Read while `nick` still showed; settled once it hid.
    expect(result.entries.kids[0].visible.named).toBe(true);
    expect(result.entries.kids[0].values.nickname).toBe(Missing);
  });

  it("reads a repeated question's answer as its list, in an entry too (#106)", () => {
    const phones = question("phones", { repeat: { min: 1 } });
    expect(
      run(
        { steps: [page("p1", [phones])] },
        { p1: { phones: ["1", " ", "2"] } },
      ).answers.phones,
    ).toEqual(["1", "2"]);
    const result = run(
      { steps: [repeating("people", [phones])] },
      { people: [{ phones: ["3"] }, { phones: [" "] }] },
    );
    expect(result.entries.people.map((entry) => entry.answers.phones)).toEqual([
      ["3"],
      Missing,
    ]);
  });

  it("reports an entry count below `min` or above `max` on the repeat, not on a question", () => {
    const steps = [
      page("gate", [question("skip")]),
      repeating(
        "kids",
        [question("name", { required: { value: true, message: "Enter it" } })],
        { repeat: { min: 2, max: 3, addLabel: "Add another?" } },
      ),
    ];
    const logic = [rule("skip", eq(a("skip"), "yes"), hide("kids"))];
    const counts = (kids: unknown, gate = {}) => {
      const result = run({ steps, logic }, { gate, kids });
      expect(result.errors).toEqual({});
      for (const entry of result.entries.kids) expect(entry.errors).toEqual({});
      return result.counts;
    };
    const named = (n: number) =>
      Array.from({ length: n }, () => ({ name: "A" }));
    expect(counts(named(1))).toEqual({ kids: "below-min" });
    expect(counts(named(2))).toEqual({});
    expect(counts(named(3))).toEqual({});
    expect(counts(named(4))).toEqual({ kids: "above-max" });
    // A hidden page's entries aren't counted.
    expect(counts(named(1), { skip: "yes" })).toEqual({});
    expect(counts(named(4), { skip: "yes" })).toEqual({});
    // Left out, or not a list, a shown page has no entries: below any `min`.
    expect(counts(undefined)).toEqual({ kids: "below-min" });
    expect(counts({ name: "A" })).toEqual({ kids: "below-min" });
    // With no `max`, there is no limit.
    const open = [repeating("kids", [question("name")])];
    expect(run({ steps: open }, { kids: named(50) }).counts).toEqual({});
  });
});

/*
 * Ported from v1: the evaluateFormConditions, resolveStepTitle,
 * resolveFieldLabel and resolveFieldHint cases in
 * packages/form-conditions/src/index.spec.ts (the repeat cases are at the
 * end of this file). Each v1 behaviour is written as the converter writes it (form-types'
 * v2/logic.ts table): a fieldConditionalOn or stepConditionalOn target starts
 * `visible: false` and one rule shows it; several conditions on one target are
 * one `all` rule; optionalIf is a rule setting `required` false; isHidden is
 * `visible: false`; conditional titles, labels and hints are one rule per
 * entry, in reverse order. targetStepId is dropped: ids are form-unique, and
 * keys carry today's field ids. A changed expectation says CHANGED.
 */
describe("ported from v1 evaluateFormConditions", () => {
  it("marks every page and question shown when nothing is conditional", () => {
    const steps = [
      page("step-1", [question("first-name"), question("last-name")]),
      page("step-2", [question("email")]),
    ];
    const result = run({ steps });
    expect(result.visible).toEqual({
      "step-1": true,
      "first-name": true,
      "last-name": true,
      "step-2": true,
      email: true,
    });
  });

  describe("stepConditionalOn → the page starts hidden; one rule shows it", () => {
    const steps = [
      page("personal-info", [question("nationality")]),
      page("employment-info", [question("employer-name")], { visible: false }),
    ];
    const logic = [
      rule("employment", eq(a("nationality"), "JM"), show("employment-info")),
    ];

    it("hides a step, and its fields, when its condition is false", () => {
      const result = run(
        { steps, logic },
        {
          "personal-info": { nationality: "US" },
          "employment-info": { "employer-name": "ACME" },
        },
      );
      expect(result.visible).toMatchObject({
        "personal-info": true,
        "employment-info": false,
        "employer-name": false,
      });
    });

    it("shows a step when its condition is true", () => {
      const result = run(
        { steps, logic },
        {
          "personal-info": { nationality: "JM" },
          "employment-info": { "employer-name": "Ministry" },
        },
      );
      expect(result.visible).toMatchObject({
        "employment-info": true,
        "employer-name": true,
      });
    });

    it("hides all fields in a hidden step regardless of their own conditions", () => {
      const result = run(
        {
          steps: [
            page("step-1", [question("toggle")]),
            page(
              "step-2",
              [question("field-a", { visible: false }), question("field-b")],
              {
                visible: false,
              },
            ),
          ],
          logic: [
            rule("step-2", eq(a("toggle"), "yes"), show("step-2")),
            rule("field-a", not(empty(a("toggle"))), show("field-a")),
          ],
        },
        { "step-1": { toggle: "no" }, "step-2": {} },
      );
      expect(result.visible).toMatchObject({
        "field-a": false,
        "field-b": false,
      });
    });
  });

  describe("fieldConditionalOn → the question starts hidden; one rule shows it", () => {
    const steps = [
      page("step-1", [question("contract-type")]),
      page("step-2", [question("job-title", { visible: false })]),
    ];
    const logic = [
      rule("job-title", eq(a("contract-type"), "permanent"), show("job-title")),
    ];

    it("hides a field when its condition is false", () => {
      const result = run(
        { steps, logic },
        {
          "step-1": { "contract-type": "temporary" },
          "step-2": { "job-title": "Senior Analyst" },
        },
      );
      expect(result.visible["job-title"]).toBe(false);
    });

    it("keeps a field shown when its condition is true", () => {
      const result = run(
        { steps, logic },
        {
          "step-1": { "contract-type": "permanent" },
          "step-2": { "job-title": "Senior Analyst" },
        },
      );
      expect(result.visible["job-title"]).toBe(true);
    });
  });

  describe("several fieldConditionalOn on one field → one rule, all(…)", () => {
    const steps = [
      page("step-1", [question("type"), question("status")]),
      page("step-2", [question("bonus", { visible: false })]),
    ];
    const logic = [
      rule(
        "bonus",
        all(eq(a("type"), "permanent"), eq(a("status"), "senior")),
        show("bonus"),
      ),
    ];

    it("hides a field when any one condition is false", () => {
      const raw = { "step-1": { type: "permanent", status: "junior" } };
      expect(run({ steps, logic }, raw).visible.bonus).toBe(false);
    });

    it("shows a field only when every condition is true", () => {
      const raw = { "step-1": { type: "permanent", status: "senior" } };
      expect(run({ steps, logic }, raw).visible.bonus).toBe(true);
    });
  });

  it("reads the right page's answer when two pages share a field id: each question has its own id, keyed by the old one", () => {
    const steps = [
      page("applicant", [
        question("applicant-first-name", { key: "first-name" }),
      ]),
      page("emergency", [
        question("emergency-first-name", { key: "first-name" }),
      ]),
      page("confirmation", [question("show-section", { visible: false })]),
    ];
    const logic = [
      rule("r", eq(a("applicant-first-name"), "Marcus"), show("show-section")),
    ];
    const result = run(
      { steps, logic },
      {
        applicant: { "first-name": "Marcus" },
        emergency: { "first-name": "Diane" },
      },
    );
    expect(result.visible["show-section"]).toBe(true);
  });

  it("isHidden: true → visible: false, no rule: always hidden, its answer Missing", () => {
    const steps = [
      page("s", [
        question("visible"),
        question("hidden-prim", { visible: false }),
      ]),
    ];
    const result = run({ steps }, { s: { visible: "x", "hidden-prim": "y" } });
    expect(result.visible).toMatchObject({
      visible: true,
      "hidden-prim": false,
    });
    expect(result.answers).toEqual({ visible: "x", "hidden-prim": Missing });
  });

  describe("optionalIf → a rule sets required false; the question keeps its starting required", () => {
    const optionalIf = (when: unknown) => ({
      steps: [
        page("gate", [question("trigger"), question("a"), question("b")]),
        page("details", [
          question("field", {
            required: { value: true, message: "Enter field" },
          }),
        ]),
      ],
      logic: [rule("optional", when, set("setRequired", "field", false))],
    });
    const required = (form: Form, gate: Record<string, string>) =>
      run(form, { gate }).required.field;

    it("makes a field optional when its condition matches (equal), and never hides it", () => {
      const form = optionalIf(eq(a("trigger"), "skip"));
      const result = run(form, {
        gate: { trigger: "skip" },
        details: { field: "" },
      });
      expect(result.required.field).toBe(false);
      expect(result.visible.field).toBe(true);
    });

    it("keeps it required when the condition doesn't match", () => {
      const form = optionalIf(eq(a("trigger"), "skip"));
      const result = run(form, {
        gate: { trigger: "no" },
        details: { field: "" },
      });
      expect(result.required.field).toBe(true);
      expect(result.visible.field).toBe(true);
    });

    it("notEqual → any(empty(a), ne(a, v))", () => {
      const form = optionalIf(notEqual("trigger", "required"));
      expect(required(form, { trigger: "other" })).toBe(false);
      expect(required(form, { trigger: "required" })).toBe(true);
    });

    it("in [a, b], off a choice → any(eq(a, 'a'), eq(a, 'b'))", () => {
      const form = optionalIf(
        any(eq(a("trigger"), "a"), eq(a("trigger"), "b")),
      );
      expect(required(form, { trigger: "b" })).toBe(false);
      expect(required(form, { trigger: "c" })).toBe(true);
    });

    it("exists → not(empty(a))", () => {
      const form = optionalIf(not(empty(a("trigger"))));
      expect(required(form, { trigger: "anything" })).toBe(false);
      expect(required(form, { trigger: "" })).toBe(true);
    });

    it("several optionalIf → one rule, all(…): optional only when every one matches", () => {
      const form = optionalIf(all(eq(a("a"), "yes"), eq(a("b"), "yes")));
      expect(required(form, { a: "yes", b: "no" })).toBe(true);
      expect(required(form, { a: "yes", b: "yes" })).toBe(false);
    });

    it("leaves a field with no optionalIf at its starting required", () => {
      const steps = [page("details", [question("plain")])];
      expect(run({ steps }, { details: { plain: "x" } }).required.plain).toBe(
        false,
      );
    });
  });
});

describe("ported from v1 resolveStepTitle → setTitle rules", () => {
  const steps = [
    page("who", [question("applying-for-yourself")]),
    page("birth", [], { title: "Provide the person's birth details" }),
  ];
  const yourself = rule(
    "title",
    eq(a("applying-for-yourself"), "yes"),
    set("setTitle", "birth", "Provide your birth details"),
  );
  const title = (logic: unknown[], raw = {}) =>
    run({ steps, logic }, raw).titles.birth;

  it("returns the static title when there is no rule", () => {
    expect(title([])).toBe("Provide the person's birth details");
  });

  it("returns the rule's title when its condition matches", () => {
    expect(title([yourself], { who: { "applying-for-yourself": "yes" } })).toBe(
      "Provide your birth details",
    );
  });

  it("falls back to the static title when no condition matches", () => {
    expect(title([yourself], { who: { "applying-for-yourself": "no" } })).toBe(
      "Provide the person's birth details",
    );
  });

  it("falls back to the static title when the watched field is unanswered (unknown)", () => {
    expect(title([yourself])).toBe("Provide the person's birth details");
  });

  it("CHANGED: the last matching rule wins, not the first; the converter writes the entries in reverse, so the title is v1's (#72)", () => {
    const kindSteps = [
      page("s", [question("kind")]),
      page("t", [], { title: "Default" }),
    ];
    const entry = (id: string, when: unknown, text: string) =>
      rule(id, when, set("setTitle", "t", text));
    // v1's entries: A when kind is "a", then B when kind is answered. v1's
    // first match gives A for "a"; the converter writes B, then A.
    const logic = [
      entry("title-b", not(empty(a("kind"))), "Title B"),
      entry("title-a", eq(a("kind"), "a"), "Title A"),
    ];
    const at = (kind: string) =>
      run({ steps: kindSteps, logic }, { s: { kind } }).titles.t;
    expect(at("a")).toBe("Title A");
    expect(at("b")).toBe("Title B");
  });
});

describe("ported from v1 resolveFieldLabel → setLabel rules", () => {
  // The temporary restaurant permit's case.
  const steps = [
    page("event-organiser", [question("is-for-event")]),
    page("event", [question("event-name", { label: "Name of event" })]),
  ];
  const logic = [
    rule(
      "location",
      eq(a("is-for-event"), "no"),
      set("setLabel", "event-name", "Name of location"),
    ),
  ];
  const label = (answer: string) =>
    run({ steps, logic }, { "event-organiser": { "is-for-event": answer } })
      .labels["event-name"];

  it("returns the rule's label when its condition matches", () => {
    expect(label("no")).toBe("Name of location");
  });

  it("falls back to the static label when no condition matches", () => {
    expect(label("yes")).toBe("Name of event");
  });
});

describe("ported from v1 resolveFieldHint → setHint rules", () => {
  // The NHC rental application's case.
  const HINT =
    "Include land or property you own on your own or with someone else.";
  const form = (hint?: string) => ({
    steps: [
      page("applying-with", [question("applying-with")]),
      page("property", [question("owns-property", hint ? { hint } : {})]),
    ],
    logic: [
      rule(
        "joint",
        eq(a("applying-with"), "with-another-person"),
        set("setHint", "owns-property", HINT),
      ),
    ],
  });
  const JOINT = { "applying-with": { "applying-with": "with-another-person" } };
  const ALONE = { "applying-with": { "applying-with": "on-my-own" } };

  it("returns the rule's hint when its condition matches", () => {
    expect(run(form(), JOINT).hints["owns-property"]).toBe(HINT);
  });

  it("falls back to the static hint when no condition matches", () => {
    expect(run(form("Static hint"), ALONE).hints["owns-property"]).toBe(
      "Static hint",
    );
  });

  it("is undefined when no condition matches and there is no static hint", () => {
    expect(run(form(), ALONE).hints["owns-property"]).toBeUndefined();
    expect(
      run({ steps: form().steps }, JOINT).hints["owns-property"],
    ).toBeUndefined();
  });
});

describe("ported from v1: answers the applicant can't see (#3948)", () => {
  // A hides B, and B's answer would otherwise hide C.
  const chain = {
    steps: [
      page("a", [question("a-answer")]),
      page("b", [question("b-answer")], { visible: false }),
      page("c", [question("c-answer")], { visible: false }),
    ],
    logic: [
      rule("b", eq(a("a-answer"), "yes"), show("b")),
      rule("c", notEqual("b-answer", "yes"), show("c")),
    ],
  };

  it("judges a condition on a field of a hidden step as if it were empty", () => {
    const result = run(chain, {
      a: { "a-answer": "no" },
      b: { "b-answer": "yes" },
    });
    expect(result.visible).toMatchObject({ b: false, c: true });
  });

  it("still reads the answer while its step is shown", () => {
    const result = run(chain, {
      a: { "a-answer": "yes" },
      b: { "b-answer": "yes" },
    });
    expect(result.visible).toMatchObject({ b: true, c: false });
  });

  it("carries the drop down a chain of steps", () => {
    const longer = {
      steps: [...chain.steps, page("d", [], { visible: false })],
      logic: [...chain.logic, rule("d", eq(a("c-answer"), "yes"), show("d"))],
    };
    const result = run(longer, {
      a: { "a-answer": "yes" },
      b: { "b-answer": "yes" },
      c: { "c-answer": "yes" },
    });
    // B shows and its "yes" hides C, so C's stale "yes" can't show D.
    expect(result.visible).toMatchObject({ c: false, d: false });
  });

  it("judges a condition on a hidden field of a shown step as if it were empty", () => {
    const result = run(
      {
        steps: [
          page("about", [
            question("age-band"),
            question("eligible", { visible: false }),
          ]),
          page("support", [question("details")], { visible: false }),
        ],
        logic: [
          rule("eligible", eq(a("age-band"), "25-plus"), show("eligible")),
          rule("support", notEqual("eligible", "yes"), show("support")),
        ],
      },
      { about: { "age-band": "under-25", eligible: "yes" } },
    );
    expect(result.visible).toMatchObject({ eligible: false, support: true });
  });

  it("doesn't read another page's answer for a hidden question with the same key", () => {
    const result = run(
      {
        steps: [
          page("s", [
            question("trigger"),
            question("f", { visible: false }),
            question("g", { visible: false }),
          ]),
          page("t", [question("t-f", { key: "f" })]),
        ],
        logic: [
          rule("f", eq(a("trigger"), "show"), show("f")),
          rule("g", eq(a("f"), "yes"), show("g")),
        ],
      },
      { s: { trigger: "hide", f: "yes", g: "answer" }, t: { f: "yes" } },
    );
    expect(result.visible).toMatchObject({ f: false, g: false });
    expect(result.answers).toEqual({
      trigger: "hide",
      f: Missing,
      g: Missing,
      "t-f": "yes",
    });
  });

  it("CHANGED: returns each answer as rules read it, hidden ones Missing, where v1 returned the visible values; the caller's answers are untouched (#115 cleans them)", () => {
    const raw = { a: { "a-answer": "no" }, b: { "b-answer": "yes" } };
    const before = structuredClone(raw);
    const result = run(chain, raw);
    expect(result.answers).toEqual({
      "a-answer": "no",
      "b-answer": Missing,
      "c-answer": Missing,
    });
    expect(raw).toEqual(before);
  });
});

/*
 * Ported from v1: the repeatable-step cases in
 * packages/form-conditions/src/index.spec.ts, and the per-child cases in
 * apps/api/src/forms/form-definitions/get-a-primary-school-textbook-grant.spec.ts.
 * A field condition inside a repeatable step is a rule whose `scope` is that
 * page, and v1's `min: 0` is v2's 1 (pages.ts).
 */
describe("ported from v1 evaluateFormConditions: repeatable steps", () => {
  const jobs = repeating("jobs", [
    question("has-job"),
    question("employer", { visible: false }),
  ]);
  const employer = scoped(
    "jobs",
    rule("employer", eq(a("has-job"), "yes"), show("employer")),
  );

  it("resolves fieldConditionalOn per entry", () => {
    const result = run(
      { steps: [jobs], logic: employer },
      { jobs: [{ "has-job": "yes" }, { "has-job": "no" }] },
    );
    expect(result.entries.jobs.map((entry) => entry.visible)).toEqual([
      { "has-job": true, employer: true },
      { "has-job": true, employer: false },
    ]);
  });

  it("hides the whole repeat when its stepConditionalOn is false: v1 gave no per-entry result, v2 an entry with nothing shown", () => {
    const steps = [
      page("gate", [question("wants-jobs")]),
      repeating("jobs", [question("employer")], {
        visible: false,
        repeat: { min: 1, max: 3, addLabel: "Add another?" },
      }),
    ];
    const logic = [rule("jobs", eq(a("wants-jobs"), "yes"), show("jobs"))];
    const result = run(
      { steps, logic },
      { gate: { "wants-jobs": "no" }, jobs: [{ employer: "ACME" }] },
    );
    expect(result.visible.jobs).toBe(false);
    expect(result.entries.jobs.map((entry) => entry.visible)).toEqual([
      { employer: false },
    ]);
  });

  it("judges optionalIf per entry, and never hides the question", () => {
    const steps = [
      repeating("jobs", [
        question("has-end-date"),
        question("end-date", { required: { value: true, message: "Enter" } }),
      ]),
    ];
    const logic = scoped(
      "jobs",
      rule(
        "optional",
        eq(a("has-end-date"), "no"),
        set("setRequired", "end-date", false),
      ),
    );
    const result = run(
      { steps, logic },
      { jobs: [{ "has-end-date": "no" }, { "has-end-date": "yes" }] },
    );
    expect(
      result.entries.jobs.map((entry) => [
        entry.required["end-date"],
        entry.visible["end-date"],
      ]),
    ).toEqual([
      [false, true],
      [true, true],
    ]);
  });

  it("CHANGED: drops a hidden answer only from its own entry, read as Missing where v1 returned the visible values (#115 cleans them)", () => {
    const result = run(
      { steps: [jobs], logic: employer },
      {
        jobs: [
          { "has-job": "yes", employer: "ACME" },
          { "has-job": "no", employer: "Stale" },
        ],
      },
    );
    expect(result.entries.jobs.map((entry) => entry.answers)).toEqual([
      { "has-job": "yes", employer: "ACME" },
      { "has-job": "no", employer: Missing },
    ]);
  });

  it("CHANGED: doesn't read another page's answer for a hidden question in an entry; answers as rules read them, as above", () => {
    const result = run(
      {
        steps: [
          repeating("people", [
            question("trigger"),
            question("f", { visible: false }),
            question("g", { visible: false }),
          ]),
          page("t", [question("t-f", { key: "f" })]),
        ],
        logic: scoped(
          "people",
          rule("f", eq(a("trigger"), "show"), show("f")),
          rule("g", eq(a("f"), "yes"), show("g")),
        ),
      },
      {
        people: [
          { trigger: "show", f: "yes", g: "kept" },
          { trigger: "hide", f: "yes", g: "stale" },
          // A later entry doesn't see an earlier entry's hidden state.
          { trigger: "show", f: "yes", g: "again" },
        ],
        t: { f: "yes" },
      },
    );
    expect(result.entries.people.map((entry) => entry.visible)).toEqual([
      { trigger: true, f: true, g: true },
      { trigger: true, f: false, g: false },
      { trigger: true, f: true, g: true },
    ]);
    expect(result.entries.people.map((entry) => entry.answers)).toEqual([
      { trigger: "show", f: "yes", g: "kept" },
      { trigger: "hide", f: Missing, g: Missing },
      { trigger: "show", f: "yes", g: "again" },
    ]);
    expect(result.answers).toEqual({ "t-f": "yes" });
  });
});

describe("ported from the API's textbook grant spec: each child answers its own follow-ups", () => {
  // The recipe's child-details page as the converter writes it, with the
  // questions its rules read or change. Whether the applicant is the parent
  // or guardian is asked once, outside the repeat (#131).
  const grant = {
    steps: [
      page("parent-or-guardian", [
        question("is-parent-or-guardian", {
          kind: "choice",
          options: [
            { id: "yes", label: "Yes", value: "yes" },
            { id: "no", label: "No", value: "no" },
          ],
          config: { selection: "single", presentation: "radio" },
        }),
      ]),
      repeating(
        "child-details",
        [
          question("child-id-number", {
            required: { value: true, message: "ID number is required" },
          }),
          question("child-passport-toggle", {
            kind: "boolean",
            config: { presentation: "disclosure" },
          }),
          question("child-passport-number", { visible: false }),
          question("relationship-description", { visible: false }),
        ],
        { repeat: { min: 1, max: 5, addLabel: "Another child?" } },
      ),
    ],
    logic: scoped(
      "child-details",
      rule(
        "id-optional",
        eq(a("child-passport-toggle"), true),
        set("setRequired", "child-id-number", false),
      ),
      rule(
        "passport",
        eq(a("child-passport-toggle"), true),
        show("child-passport-number"),
      ),
      rule(
        "relationship",
        {
          op: "selected",
          question: "is-parent-or-guardian",
          option: "no",
          scope: "form",
        },
        show("relationship-description"),
      ),
    ),
  };
  const perChild = (children: object[], isParentOrGuardian?: string) =>
    run(grant, {
      "parent-or-guardian": { "is-parent-or-guardian": isParentOrGuardian },
      "child-details": children,
    }).entries["child-details"].map((entry) => ({
      passportAsked: entry.visible["child-passport-number"],
      idOptional: !entry.required["child-id-number"],
      relationshipAsked: entry.visible["relationship-description"],
    }));

  it("asks every child for the relationship when the applicant is not the parent or guardian", () => {
    const relationship = (answer: string) =>
      perChild([{}, {}, {}], answer).map((child) => child.relationshipAsked);
    expect(relationship("no")).toEqual([true, true, true]);
    expect(relationship("yes")).toEqual([false, false, false]);
  });

  it("follows each child's own passport toggle", () => {
    expect(
      perChild(
        [{ "child-passport-toggle": false }, { "child-passport-toggle": true }],
        "yes",
      ),
    ).toEqual([
      { passportAsked: false, idOptional: false, relationshipAsked: false },
      { passportAsked: true, idOptional: true, relationshipAsked: false },
    ]);
  });
});
