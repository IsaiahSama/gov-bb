import { nativeDefinition } from "../helpers/native-definition";
import { describe, expect, test } from "vitest";
import { v2 } from "@govtech-bb/form-types";
import {
  calendarDaysBetween,
  calendarMonthsBetween,
  isDateOnly,
  nativeDiagnostic,
  nativeBlocks,
  nativeDiagnosticPath,
  nativeSemanticEqual,
  normalizeNativeRichText,
  remapNativeForm,
  validateFormDefinition,
  validateNativeCapabilities,
  visitNativeReferences,
  wholeCalendarYearsBetween,
  type AnyFormDefinition,
  type AnyFormElement,
  type AnyFormStep,
  type NativeSchemaCapabilities,
  type QuestionBase,
  type RichText,
  type JsonValue,
} from "../../src/forms/formats/native/schema";
import passport from "../fixtures/forms/v2/examples/passport-example.json";
import repeats from "../fixtures/forms/v2/examples/repeat-example.json";
import identity from "../fixtures/forms/v2/examples/identity-registry-example.json";
import pension from "../fixtures/forms/v2/pension.json";
import severance from "../fixtures/forms/v2/severance.json";
import nis from "../fixtures/forms/v2/nis.json";

/*
 * The canvas validates with the contract (#65): `v2.validateDefinition` checks the shape, ids and keys, references,
 * repeat scopes and display formats, and the canvas keeps its own checks. A check that moved to form-types is marked
 * "Moved", with the contract's code: `schema` for the shape and the checks over the whole form (`checkIdsAndKeys`),
 * else the validator's own (#90).
 */

function form(): AnyFormDefinition {
  return {
    schemaVersion: 2,
    id: "example",
    title: "Example",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "preview", hiddenAnswers: "retain" },
    steps: [
      {
        id: "page",
        role: "questions",
        title: "Your details",
        elements: [
          { id: "name", type: "question", kind: "text", key: "name", label: "Your name" },
          {
            id: "amount",
            type: "question",
            kind: "number",
            key: "amount",
            label: "Amount",
            default: 0,
          },
          {
            id: "choice",
            type: "question",
            kind: "choice",
            key: "choice",
            label: "Choose",
            config: { selection: "single", presentation: "radio" },
            options: [
              { id: "yes", label: "Yes", value: "name" },
              { id: "no", label: "No", value: "no" },
            ],
          },
          {
            id: "copy",
            type: "content",
            kind: "paragraph",
            content: ["Hello ", { answer: "name", fallback: "person" }],
          },
        ],
      },
      { id: "review", role: "review", title: "Check your answers", elements: [] },
      { id: "confirmation", role: "confirmation", title: "Submitted", elements: [] },
    ],
    logic: [
      {
        id: "show",
        when: { op: "selected", question: "choice", option: "yes" },
        actions: [{ type: "setVisible", targets: ["copy"], value: true }],
      },
    ],
    calculated: [
      {
        id: "total",
        valueType: "number",
        expression: { op: "multiply", args: [{ answer: "amount" }, 2] },
      },
    ],
  };
}

/** The form's pages and elements in document order, the objects themselves, so a test can change one. */
const blocks = (value: AnyFormDefinition): (AnyFormStep | AnyFormElement)[] =>
  // SAFETY: these fixtures place no component refs.
  value.steps.flatMap((step) => [step, ...(step.elements as AnyFormElement[])]);

// The form's first rule and calculated value, at form level (#43)
const rule = (value: AnyFormDefinition) => value.logic![0]!;

const calculated = (value: AnyFormDefinition) => value.calculated![0]!;

function question(value: AnyFormDefinition, id: string): QuestionBase {
  const block = blocks(value).find((block) => block.id === id);

  if (!block || !("type" in block) || block.type !== "question")
    throw Error(`Missing question ${id}`);

  return block;
}

function rejects(mutate: (value: AnyFormDefinition) => void, code: string) {
  const value = form();
  mutate(value);

  const original = structuredClone(value),
    result = validateFormDefinition(value);

  expect(result.status).toBe("blocked");
  expect(result.schema).toBeNull();
  expect(result.diagnostics.map((issue) => issue.code)).toContain(code);
  expect(value).toEqual(original);
}

describe("native definition structural validation", () => {
  for (const [name, value] of Object.entries({
    passport,
    repeats,
    identity,
    pension,
    severance,
    nis,
  }))
    test(`${name} is valid without a vendor or editor dependency`, () => {
      const before = JSON.stringify(value),
        result = validateFormDefinition(value);

      expect(result).toMatchObject({ status: "ready", diagnostics: [] });

      if (result.status === "ready") expect(result.schema === value).toBe(true);
      expect(JSON.stringify(value)).toBe(before);
    });
  test("preserves false, zero, empty and omissions", () => {
    const value = form();
    question(value, "name").default = "";
    question(value, "name").required = { value: false, message: "" };
    question(value, "name").visible = false;
    question(value, "name").disabled = false;
    const result = validateFormDefinition(value);
    expect(result.status).toBe("ready");
    expect(result.schema).toEqual(value);
  });
  test("rejects wrong versions and documents without a schema version", () => {
    rejects((value) => {
      Object.assign(value, { schemaVersion: 3 });
    }, "schema-version");
    const result = validateFormDefinition({ id: "external-form", name: "Example", blocks: [] });
    expect(result.diagnostics.find((issue) => issue.code === "schema-version")?.message).toContain(
      "v2 form definition",
    );
  });
  test("rejects hidden conditional properties and arbitrary config", () => {
    // Moved: unknown properties are the contract's strict shapes
    rejects((value) => {
      Object.assign(question(value, "name"), { visibleIf: true });
    }, "schema");
    rejects((value) => {
      question(value, "name").config = { secretProviderToken: "wrong-place" };
    }, "schema");
  });
  test("rejects functions, undefined, non-finite numbers, exotic objects, cycles and accessors", () => {
    for (const bad of [
      undefined,
      () => true,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      BigInt(2),
      new Date(),
      new Map(),
      Symbol("key"),
    ])
      expect(
        validateFormDefinition({ ...form(), extra: bad }).diagnostics.some(
          (issue) => issue.code === "not-json",
        ),
      ).toBe(true);
    const cyclic = { self: null };
    Object.assign(cyclic, { self: cyclic });
    expect(validateFormDefinition(cyclic).diagnostics[0]?.code).toBe("not-json");
    let read = false;

    const getter = Object.defineProperty({}, "schemaVersion", {
      enumerable: true,
      get() {
        read = true;

        return 2;
      },
    });

    expect(validateFormDefinition(getter).status).toBe("blocked");
    expect(read).toBe(false);

    expect(
      validateFormDefinition({ ...form(), steps: Object.assign([], { length: 2 }) }).status,
    ).toBe("blocked");
  });
  test("reports JSON paths", () => {
    const value = form();
    question(value, "amount").config = { step: 0 };
    // Moved: a positive increment is the contract's number config
    expect(validateFormDefinition(value).diagnostics).toContainEqual(
      expect.objectContaining({
        code: "schema",
        severity: "error",
        path: ["steps", 0, "elements", 1, "config", "step"],
      }),
    );
    expect(nativeDiagnosticPath(["key/with~", 2])).toBe("/key~1with~0/2");
  });
  test("requires coherent choice presentation and typed values", () => {
    // Moved: presentation against selection, unique option values, and no choice default (v2 has none)
    rejects((value) => {
      question(value, "choice").config = { selection: "multiple", presentation: "radio" };
    }, "schema");
    rejects((value) => {
      question(value, "choice").options![1]!.value = false;
    }, "option-type");
    rejects((value) => {
      question(value, "choice").options![1]!.value = "name";
    }, "schema");
    rejects((value) => {
      question(value, "choice").default = "name";
    }, "schema");
  });
  test("checks exhaustive accordion membership", () => {
    const value = form();
    question(value, "choice").config = {
      selection: "multiple",
      presentation: "accordion",
      groups: [{ id: "g", label: "Group", optionIds: ["yes", "no"] }],
    };
    expect(validateFormDefinition(value).status).toBe("ready");
    question(value, "choice").config = {
      selection: "multiple",
      presentation: "accordion",
      groups: [{ id: "g", label: "Group", optionIds: ["yes"] }],
    };
    // Moved: the contract's choice schema
    expect(validateFormDefinition(value).diagnostics.some((issue) => issue.code === "schema")).toBe(
      true,
    );
  });
  test("validates explicit regex flags and keeps rule messages", () => {
    // Moved: a pattern that doesn't compile is the contract's rule schema
    rejects((value) => {
      question(value, "name").validation = [
        { id: "pattern", type: "pattern", pattern: "[", flags: "", message: "Custom error" },
      ];
    }, "schema");
    // Moved: which kinds a rule applies to is the validator's (#153)
    rejects((value) => {
      question(value, "name").validation = [
        { id: "minimum", type: "minimum", value: 0, message: "Custom" },
      ];
    }, "rule-kind");
    rejects((value) => {
      question(value, "amount").validation = [
        { id: "low", type: "minimum", value: 10, message: "Low" },
        { id: "high", type: "maximum", value: 2, message: "High" },
      ];
    }, "validation-bounds");
  });
  test("validates date/time defaults and repeat bounds", () => {
    // Moved: a date default is an ISO date, a time takes none, repeat bounds and only a questions page repeats
    rejects((value) => {
      Object.assign(question(value, "name"), { kind: "date", default: "2025-02-29" });
    }, "schema");
    rejects((value) => {
      Object.assign(question(value, "name"), { kind: "time", default: "24:00" });
    }, "schema");
    rejects((value) => {
      question(value, "name").repeat = { min: 3, max: 2, addLabel: "Add" };
    }, "schema");
    rejects((value) => {
      Object.assign(value.steps.at(-1)!, { repeat: { min: 1, max: 2, addLabel: "Add" } });
    }, "schema");
  });
  test("validates notification emails without executing their delivery", () => {
    const value = form();
    value.steps[0]!.elements.unshift({
      id: "email",
      type: "question",
      kind: "email",
      key: "email",
      label: "Email",
    });
    // The canvas's notification settings, as the contract holds them (C5)
    value.processors = [
      { type: "email", config: { recipient: { answer: "email" }, subject: "Received" } },
      { type: "email", config: { recipient: { context: "departmentEmail" } } },
    ];
    expect(validateFormDefinition(value).status).toBe("ready");
    Object.assign(value.processors[0]!.config, { recipient: { answer: "name" } });
    expect(
      validateFormDefinition(value).diagnostics.some(
        (issue) => issue.code === "notification-recipient",
      ),
    ).toBe(true);
    Object.assign(value.processors[0]!.config, { recipient: { answer: "email" } });
    Object.assign(value.processors[1]!.config, { recipient: { contact: "email" } });
    expect(
      validateFormDefinition(value).diagnostics.find((issue) => issue.code === "contact-recipient")
        ?.path,
    ).toEqual(["processors", 1, "config", "recipient"]);
    value.settings.contact = { email: "office@example.gov.bb" };
    expect(validateFormDefinition(value).status).toBe("ready");
    // Moved: a closing time with its seconds and offset is the contract's
    rejects((value) => {
      value.settings.closingDateTime = "2026-10-04T14:00";
    }, "schema");
  });
  test("refuses, where it is, what the contract accepts but the canvas can't keep yet", () => {
    const at = (mutate: (value: AnyFormDefinition) => void) => {
      const value = form();
      mutate(value);

      return validateFormDefinition(value)
        .diagnostics.filter((issue) => issue.code === "unsupported")
        .map((issue) => issue.path);
    };

    // The canvas keeps every processor as it is (#69)
    expect(
      at((value) => {
        value.processors = [
          {
            type: "cams",
            config: {
              programmeCode: "CODE",
              applicant: { name: ["name"], email: "name", phone: "name" },
            },
          },
          { type: "email", config: { recipient: { context: "departmentEmail" } } },
        ];
      }),
    ).toEqual([]);
    // The canvas shows a component ref as the question it places (#74)
    expect(
      at((value) => {
        value.steps[0]!.elements.push({ type: "question", ref: "components/email", id: "email" });
      }),
    ).toEqual([]);
    expect(
      at((value) => {
        // SAFETY: rich text in a message is the contract's, which the canvas's types leave out
        question(value, "name").required = {
          value: true,
          message: ["Enter ", { answer: "amount" }],
        } as never;
      }),
    ).toEqual([["steps", 0, "elements", 0, "required", "message"]]);
    expect(
      at((value) => {
        // SAFETY: rules the canvas's types leave out, which validation refuses
        question(value, "amount").validation = [
          { id: "decimals", type: "maxDecimalPlaces", value: 2, message: "Use 2 decimals" },
          { id: "minimum", type: "minimum", value: { answer: "amount" }, message: "Too low" },
        ] as never;
      }),
    ).toEqual([
      ["steps", 0, "elements", 1, "validation", 0, "type"],
      ["steps", 0, "elements", 1, "validation", 1, "value"],
    ]);
    expect(
      at((value) => {
        value.steps.at(-1)!.elements.push(
          {
            id: "contacts",
            type: "content",
            kind: "list",
            content: "",
            config: { items: { context: "polyclinicContact" } },
          },
          {
            id: "notice",
            type: "content",
            kind: "callout",
            content: "First",
            config: {
              blocks: [{ id: "second", type: "content", kind: "paragraph", content: "Second" }],
            },
          },
          {
            id: "landing",
            type: "content",
            kind: "paragraph",
            content: [{ link: { context: "landingUrl", path: "/help" }, content: "Help" }],
          },
          {
            id: "nested",
            type: "content",
            kind: "list",
            content: "",
            config: { items: [{ id: "a", content: "A", items: [{ id: "b", content: "B" }] }] },
          },
        );
      }),
    ).toEqual([
      // The canvas keeps list items read from a context, and an item's own items (#271)
      ["steps", 2, "elements", 1, "config", "blocks"],
      ["steps", 2, "elements", 2, "content", 0, "link"],
    ]);
  });
});

describe("native reference, type and dependency validation", () => {
  test("identities and submitted keys are unique at their own scope", () => {
    // Moved: ids and keys are `checkIdsAndKeys`'
    rejects((value) => {
      value.steps
        .at(-1)!
        .elements.push({ id: "name", type: "content", kind: "paragraph", content: "" });
    }, "schema");
    rejects((value) => {
      question(value, "amount").key = "name";
    }, "schema");
    const value = structuredClone(nativeDefinition(repeats));
    value.steps[0]!.elements.push({
      id: "same-key",
      type: "question",
      kind: "text",
      key: "name",
      label: "Same key outside repeat",
    });
    expect(validateFormDefinition(value).status).toBe("ready");
  });
  test("ids are kebab-case and unique across the form, pages included; a key is optional (#41)", () => {
    // A page, a question, content and a calculated value
    const identified = (value: AnyFormDefinition) => [...blocks(value), calculated(value)];

    // Moved: ids are the contract's `idSchema`, and unique across the form
    for (const id of ["firstName", "first_name", "3f2a1b9c-0000-4000-8000-000000000000", "Page"])
      for (const index of [0, 1, 4, 7])
        rejects((value) => {
          identified(value)[index]!.id = id;
        }, "schema");

    for (const index of [0, 4, 7])
      rejects((value) => {
        identified(value)[index]!.id = "name";
      }, "schema");

    const value = form();
    delete question(value, "name").key;
    // A key defaults to the id
    expect(validateFormDefinition(value)).toMatchObject({ status: "ready", diagnostics: [] });
    // A rule id is kebab-case too, now that the canvas checks with the contract (#65)
    rejects((value) => {
      rule(value).id = "3f2a1b9c-0000-4000-8000-000000000000";
    }, "schema");
    rejects((value) => {
      delete question(value, "name").key;
      question(value, "amount").key = "name";
    }, "schema");
  });
  test("a form holds pages and a page holds its elements (#42)", () => {
    // Moved: the contract's page and element shapes
    rejects((value) => {
      Object.assign(value.steps[0]!.elements[0]!, { type: "page" });
    }, "schema");
    rejects((value) => {
      Reflect.deleteProperty(value.steps[1]!, "elements");
    }, "schema");
    rejects((value) => {
      Object.assign(value, { blocks: nativeBlocks(value) });
      Reflect.deleteProperty(value, "steps");
    }, "flat-blocks");
  });
  test("submitted keys follow v2's scopes, as checkIdsAndKeys reads them (#42)", () => {
    const agree = (mutate: (value: AnyFormDefinition) => void, accepted: boolean) => {
      const value = form();
      mutate(value);
      expect(validateFormDefinition(value).status).toBe(accepted ? "ready" : "blocked");
      // SAFETY: the canvas's elements hold every property `FormIds` reads; only its config type is wider
      expect(v2.checkIdsAndKeys(value as v2.FormIds)).toHaveLength(accepted ? 0 : 1);
    };

    const total = (value: AnyFormDefinition, key: string) => (calculated(value).key = key);

    // The same question key on two pages, or a calculated value's beside a question's
    agree((value) => {
      value.steps.splice(1, 0, {
        id: "later",
        role: "questions",
        title: "Later",
        elements: [
          { id: "later-name", type: "question", kind: "text", key: "name", label: "Name" },
        ],
      });
    }, true);
    agree((value) => total(value, "name"), true);
    agree((value) => {
      question(value, "amount").key = "name";
    }, false);
    // A calculated value's key beside a page's id, or another calculated value's id
    agree((value) => total(value, "page"), false);
    agree((value) => {
      value.calculated!.push({ id: "double", valueType: "number", key: "total", expression: 2 });
    }, false);

    // A calculated value with a scope is worked out per entry of that repeating page, so two such pages may share a
    // calculated key; without its scope each would sit at form level (#43)
    for (const scoped of [true, false])
      agree((value) => {
        value.steps.splice(
          1,
          0,
          ...["first", "second"].map((id) => ({
            id,
            key: `${id}-entries`,
            role: "questions" as const,
            title: id,
            repeat: { min: 1, addLabel: "Add" },
            elements: [],
          })),
        );
        value.calculated!.push(
          ...["first", "second"].map((id) => ({
            id: `${id}-total`,
            valueType: "number" as const,
            key: "copies",
            expression: 1,
            ...(scoped && { scope: id }),
          })),
        );
      }, scoped);
  });
  test("validates references in disabled rules", () => {
    // Moved: references are the validator's (#90)
    rejects((value) => {
      rule(value).enabled = false;
      rule(value).when = { op: "eq", left: { answer: "unknown" }, right: "" };
    }, "unknown-reference");
  });
  test("rejects references to the wrong block kind and wrong local option", () => {
    // Moved: the validator's
    rejects((value) => {
      calculated(value).expression = { answer: "copy" };
    }, "unknown-reference");
    rejects((value) => {
      rule(value).when = { op: "selected", question: "choice", option: "missing" };
    }, "unknown-option");
  });
  test("rejects scalar reads across repeat scopes and implicit form reads", () => {
    // Moved: repeat scopes are the validator's
    const value = structuredClone(nativeDefinition(repeats));
    question(value, "requester-name").label = [{ answer: "member-name" }];
    expect(
      validateFormDefinition(value).diagnostics.some((issue) => issue.code === "repeat-scope"),
    ).toBe(true);
    const local = structuredClone(nativeDefinition(repeats));
    question(local, "member-phones").label = [{ answer: "requester-name" }];
    expect(
      validateFormDefinition(local).diagnostics.some((issue) => issue.code === "repeat-scope"),
    ).toBe(true);
    rejects((value) => {
      question(value, "name").label = [{ answer: "amount", scope: "current" }];
    }, "repeat-scope");
  });
  test("rejects implicit fan-out writes into repeated entries", () => {
    // A rule with no scope runs once for the form. Moved: the validator's repeat scopes
    const value = structuredClone(nativeDefinition(repeats));
    value.logic!.push({
      id: "rule",
      when: true,
      actions: [{ type: "setRequired", target: "member-name", value: false }],
    });
    expect(
      validateFormDefinition(value).diagnostics.some((issue) => issue.code === "repeat-scope"),
    ).toBe(true);
  });
  test("enforces expression arity, scalar types, explicit coercion and date types", () => {
    const expression = (value: AnyFormDefinition, replacement: JsonValue) =>
      Object.assign(calculated(value), { expression: replacement });

    // Moved: arity and a positive increment are the contract's expression schema
    rejects((value) => expression(value, { op: "add", args: [1] }), "schema");
    rejects((value) => expression(value, { op: "add", args: ["1", 2] }), "expression-type");
    rejects(
      (value) => expression(value, { op: "year", args: [{ answer: "name" }] }),
      "expression-type",
    );
    rejects((value) => {
      question(value, "amount").repeat = { min: 1, addLabel: "Add" };
    }, "expression-type");
    rejects(
      (value) =>
        expression(value, { op: "round", args: [2], increment: 0, ties: "towardPositiveInfinity" }),
      "schema",
    );
    rejects((value) => expression(value, { op: "coalesce", args: [true, 0] }), "expression-type");
    rejects(
      (value) => expression(value, { op: "addMonths", args: [{ answer: "amount" }, 1] }),
      "expression-type",
    );
    const valid = form();
    Object.assign(calculated(valid), {
      valueType: "string",
      expression: {
        op: "concat",
        args: ["Value ", { op: "toText", args: [{ answer: "amount" }] }],
      },
    });
    expect(validateFormDefinition(valid).status).toBe("ready");
  });
  test("orders only numbers, dates and times, on a literal or an operation too", () => {
    // The contract's `ordered-type` types only a read
    for (const when of [
      { op: "gt", left: "a", right: "b" },
      { op: "lt", left: { op: "concat", args: ["a", "b"] }, right: "b" },
      { op: "gte", left: true, right: false },
    ])
      rejects((value) => Object.assign(rule(value), { when }), "condition-type");
    const valid = form();
    rule(valid).when = { op: "gt", left: { op: "add", args: [1, 2] }, right: 0 };
    expect(validateFormDefinition(valid).status).toBe("ready");
  });
  test("lookup validates keys and every potential branch", () => {
    // Moved: unique lookup keys are the contract's expression schema
    rejects(
      (value) =>
        Object.assign(calculated(value), {
          expression: {
            op: "lookup",
            args: [1],
            entries: [
              { key: 1, value: 2 },
              { key: 1, value: 3 },
            ],
            fallback: 0,
          },
        }),
      "schema",
    );
    rejects(
      (value) =>
        Object.assign(calculated(value), {
          expression: { op: "lookup", args: [1], entries: [{ key: "1", value: 2 }], fallback: 0 },
        }),
      "lookup-key-type",
    );
    rejects(
      (value) =>
        Object.assign(calculated(value), {
          expression: {
            op: "lookup",
            args: [1],
            entries: [{ key: 1, value: { value: "total" } }],
            fallback: 0,
          },
        }),
      "dependency-cycle",
    );
  });
  test("cycles include base calculations, conditional overrides and effective page visibility", () => {
    rejects(
      (value) => Object.assign(calculated(value), { expression: { value: "total" } }),
      "dependency-cycle",
    );
    rejects((value) => {
      value.logic!.push({
        id: "cycle",
        when: { op: "gt", left: { value: "total" }, right: 0 },
        actions: [{ type: "setValue", target: "total", value: 1 }],
      });
    }, "dependency-cycle");
    rejects((value) => {
      value.steps.splice(1, 0, {
        id: "second",
        role: "questions",
        title: "Amount",
        elements: value.steps[0]!.elements.splice(1),
      });
      value.logic!.push({
        id: "cycle",
        when: { op: "gt", left: { answer: "amount" }, right: 0 },
        actions: [{ type: "setVisible", targets: ["second"], value: true }],
      });
    }, "dependency-cycle");
  });
  test("input-part visibility masks answers while labels and hints do not", () => {
    const value = form(),
      logic = value.logic!;

    logic.push({
      id: "label",
      when: { op: "empty", value: { answer: "name" } },
      actions: [
        {
          type: "setVisible",
          targets: [
            { question: "name", part: "label" },
            { question: "name", part: "hint" },
          ],
          value: false,
        },
      ],
    });
    expect(validateFormDefinition(value).status).toBe("ready");
    logic.at(-1)!.actions = [
      { type: "setVisible", targets: [{ question: "name", part: "input" }], value: false },
    ];
    expect(
      validateFormDefinition(value).diagnostics.some((issue) => issue.code === "dependency-cycle"),
    ).toBe(true);
  });
  test("navigation cannot go backward or bypass submission into confirmation", () => {
    // Moved: the validator's goTo and first-page checks
    rejects((value) => {
      rule(value).actions = [{ type: "goTo", from: "page", target: "page" }];
    }, "bad-goto");
    rejects((value) => {
      rule(value).actions = [{ type: "goTo", from: "page", target: "confirmation" }];
    }, "bad-goto");
    rejects((value) => {
      rule(value).actions = [{ type: "setVisible", targets: ["page"], value: true }];
    }, "first-page-hidden");
  });
  test("layout preserves placement but cannot point forward or cross pages", () => {
    const value = form();
    question(value, "choice").layout = { under: { block: "copy" } };
    expect(
      validateFormDefinition(value).diagnostics.some((issue) => issue.code === "layout-order"),
    ).toBe(true);
    const copy = blocks(value).find((block) => block.id === "copy")!;

    if ("type" in copy && copy.type === "content")
      copy.layout = { under: { question: "choice", option: "yes" } };
    delete question(value, "choice").layout;
    expect(validateFormDefinition(value).status).toBe("ready");
  });
  test("same local option IDs and list item IDs are scoped structurally", () => {
    const value = form();
    value.steps[0]!.elements.splice(
      3,
      0,
      { ...structuredClone(question(value, "choice")), id: "other-choice", key: "other" },
      {
        id: "list",
        type: "content",
        kind: "list",
        content: "",
        config: { ordered: false, items: [{ id: "yes", content: "Item" }] },
      },
    );
    rule(value).actions = [
      {
        type: "setVisible",
        value: false,
        targets: [
          { question: "choice", option: "yes" },
          { question: "other-choice", option: "yes" },
          { question: "choice", part: "label" },
          { question: "choice", part: "hint" },
          { question: "other-choice", part: "input" },
          { list: "list", item: "yes" },
        ],
      },
    ];
    expect(validateFormDefinition(value).status).toBe("ready");

    const mapped = remapNativeForm(value, {
      blocks: new Map([
        ["choice", "a"],
        ["other-choice", "b"],
        ["list", "new-list"],
      ]),
      options: new Map([
        ["choice", new Map([["yes", "first-yes"]])],
        ["other-choice", new Map([["yes", "second-yes"]])],
      ]),
      listItems: new Map([["list", new Map([["yes", "item-yes"]])]]),
      keys: new Map([["choice", "first-key"]]),
    });

    expect(validateFormDefinition(mapped).status).toBe("ready");
    expect(rule(mapped).actions[0]).toMatchObject({
      targets: [
        { question: "a", option: "first-yes" },
        { question: "b", option: "second-yes" },
        { question: "a", part: "label" },
        { question: "a", part: "hint" },
        { question: "b", part: "input" },
        { list: "new-list", item: "item-yes" },
      ],
    });
    expect(question(mapped, "a").key).toBe("first-key");
    expect(question(mapped, "a").options![0]!.value).toBe("name");
    expect(question(value, "choice").options![0]!.id).toBe("yes");
  });
});

describe("configured module validation and data semantics", () => {
  const capabilities: NativeSchemaCapabilities = {
    fields: [
      { kind: "text", valueType: "string" },
      { kind: "number", valueType: "number" },
      {
        kind: "choice",
        config: { selection: "single", presentation: "radio" },
        valueType: "string",
      },
    ],
    contents: [{ kind: "paragraph" }],
  };

  test("configured modules determine availability without loading a preset", () => {
    expect(validateFormDefinition(form(), capabilities).status).toBe("ready");
    expect(
      validateFormDefinition(form(), {
        ...capabilities,
        fields: capabilities.fields.filter((field) => field.kind !== "number"),
      }).diagnostics.some((issue) => issue.code === "missing-module"),
    ).toBe(true);
    expect(
      validateFormDefinition(form(), { ...capabilities, structural: [] }).diagnostics.some(
        (issue) => issue.code === "missing-module",
      ),
    ).toBe(true);
  });
  test("rejects overlapping capability claims but permits disjoint choices", () => {
    expect(
      validateNativeCapabilities({
        ...capabilities,
        fields: [...capabilities.fields, { kind: "choice", valueType: "string" }],
      }).some((issue) => issue.code === "capability-overlap"),
    ).toBe(true);
    expect(
      validateNativeCapabilities({
        ...capabilities,
        fields: [
          ...capabilities.fields,
          {
            kind: "choice",
            config: { selection: "single", presentation: "dropdown" },
            valueType: "string",
          },
        ],
      }),
    ).toEqual([]);
  });
  test("an installed module validates its own kind's configuration", () => {
    // A kind is the contract's (#65): a module claims one and checks the configuration it supports
    const installed: NativeSchemaCapabilities = {
      ...capabilities,
      fields: capabilities.fields.map((field) =>
        field.kind !== "number"
          ? field
          : {
              ...field,
              validate: (block, path) => {
                const config = block.config;

                return !config ||
                  (typeof config === "object" && "prefix" in config && config.prefix === "BDS $")
                  ? []
                  : [
                      nativeDiagnostic(
                        "custom-config",
                        "Use the prefix BDS $.",
                        [...path, "config"],
                        block.id,
                      ),
                    ];
              },
            },
      ),
    };

    const value = form();
    question(value, "amount").config = { prefix: "BDS $" };
    expect(validateFormDefinition(value, installed).status).toBe("ready");
    question(value, "amount").config = { prefix: "USD" };
    expect(
      validateFormDefinition(value, installed).diagnostics.some(
        (issue) => issue.code === "custom-config",
      ),
    ).toBe(true);
  });
  test("reference visitor only visits structural references, including descriptions", () => {
    const value = form();
    value.description = [{ answer: "name" }];
    const refs: string[] = [];
    visitNativeReferences(value, (reference) => refs.push(`${reference.kind}:${reference.id}`));
    expect(refs).toContain("answer:name");
    expect(refs).not.toContain("answer:no");
    const mapped = remapNativeForm(value, { blocks: new Map([["name", "renamed"]]) });
    expect(mapped.description).toEqual([{ answer: "renamed" }]);
    expect(question(mapped, "choice").options![0]!.value).toBe("name");
  });
  test("semantic equality preserves ordered data and literal distinctions", () => {
    const left = form(),
      right = structuredClone(left);

    right.settings = { hiddenAnswers: "retain", visibility: "preview" };
    expect(nativeSemanticEqual(left, right)).toBe(true);
    question(right, "name").visible = false;
    expect(nativeSemanticEqual(left, right)).toBe(false);
    delete question(right, "name").visible;
    question(right, "choice").options!.reverse();
    expect(nativeSemanticEqual(left, right)).toBe(false);
    expect(nativeSemanticEqual({ default: ["a", "b"] }, { default: "ab" })).toBe(false);
  });
  test("rich text segmentation normalization is idempotent and preserves reference metadata", () => {
    const text: RichText = [
      "Hello",
      { text: " ", marks: [] },
      "world",
      { text: "!", marks: ["italic", "bold"] },
      { answer: "name", scope: "form", fallback: "" },
    ];

    const normalized = normalizeNativeRichText(structuredClone(text));
    expect(normalizeNativeRichText(normalized)).toEqual(normalized);
    expect(normalized).toEqual([
      "Hello world",
      { text: "!", marks: ["bold", "italic"] },
      { answer: "name", scope: "form", fallback: "" },
    ]);
    expect(
      nativeSemanticEqual(
        { type: "question", label: ["a", { text: "b" }] },
        { type: "question", label: "ab" },
      ),
    ).toBe(true);
  });
  test("calendar helpers implement date-only anniversaries without timezone arithmetic", () => {
    expect(isDateOnly("2000-02-29")).toBe(true);
    expect(isDateOnly("1900-02-29")).toBe(false);
    expect(wholeCalendarYearsBetween("2020-02-29", "2021-02-28")).toBe(0);
    expect(wholeCalendarYearsBetween("2020-02-29", "2021-03-01")).toBe(1);
    expect(wholeCalendarYearsBetween("2021-03-01", "2020-02-29")).toBeUndefined();
    expect(calendarMonthsBetween("2026-01-31", "2026-02-01")).toBe(1);
    expect(calendarMonthsBetween("2026-02-01", "2026-01-31")).toBe(-1);
    expect(calendarDaysBetween("2026-03-08", "2026-03-09")).toBe(1);
  });
});

test("native schema preserves current page navigation labels, file multiplicity and specific date validation", () => {
  const value = form();
  Object.assign(value.steps[0]!, { navigation: { nextLabel: "Continue" } });
  value.steps[0]!.elements.splice(
    0,
    0,
    {
      id: "files",
      type: "question",
      kind: "file",
      key: "files",
      label: "Documents",
      config: { multiple: false },
      validation: [
        { id: "types", type: "fileTypes", value: ["application/pdf"], message: "Upload a PDF" },
      ],
    },
    {
      id: "date",
      type: "question",
      kind: "date",
      key: "date",
      label: "Choose a date",
      validation: [
        {
          id: "dates",
          type: "dateIn",
          value: ["2026-10-04", "2026-10-05"],
          message: "Choose one of the available dates",
        },
      ],
    },
  );
  expect(validateFormDefinition(value).status).toBe("ready");
  // Moved: real dates in an allowed-date list, and a navigation label with words, are the contract's
  question(value, "date").validation = [
    { id: "dates", type: "dateIn", value: ["2026-02-30"], message: "Choose a date" },
  ];
  expect(validateFormDefinition(value).diagnostics.some((issue) => issue.code === "schema")).toBe(
    true,
  );
  rejects((value) => {
    Object.assign(value.steps[0]!, { navigation: { backLabel: "" } });
  }, "schema");
});

test("date default today is retained as runtime context and is not permitted on other kinds", () => {
  const value = form();
  value.steps[0]!.elements.unshift({
    id: "date",
    type: "question",
    kind: "date",
    key: "date",
    label: "Date",
    default: { context: "today" },
  });
  expect(validateFormDefinition(value).status).toBe("ready");
  expect(question(value, "date").default).toEqual({ context: "today" });
  // Moved: the contract's defaults per kind
  rejects((value) => {
    question(value, "name").default = { context: "today" };
  }, "schema");
  Object.assign(question(value, "date"), { default: { context: "submittedAt" } });
  expect(validateFormDefinition(value).status).toBe("blocked");
});

test("a calculated value's display name stays in the editing document (#65)", () => {
  const value = form();
  value.calculated!.push({ id: "named-calculation", valueType: "number", expression: 0 });
  expect(validateFormDefinition(value).status).toBe("ready");
  // Moved: the contract's calculated value holds no name; export leaves the canvas's out
  Object.assign(value.calculated!.at(-1)!, { name: "Annual amount" });
  expect(validateFormDefinition(value).status).toBe("blocked");
});

describe("confirmation and submission context semantics", () => {
  test("confirmation accepts informational content and rejects even hidden optional questions", () => {
    const value = form();
    value.steps.at(-1)!.elements.push(
      {
        id: "receipt-heading",
        type: "content",
        kind: "heading",
        content: "What happens next",
        config: { level: 2 },
      },
      {
        id: "receipt",
        type: "content",
        kind: "paragraph",
        content: ["Reference: ", { context: "submissionReference" }],
      },
      {
        id: "next-steps",
        type: "content",
        kind: "list",
        content: "",
        config: { items: [{ id: "retain", content: "Keep your reference number" }] },
      },
    );
    expect(validateFormDefinition(value).status).toBe("ready");
    value.steps.at(-1)!.elements.push({
      id: "too-late",
      type: "question",
      kind: "text",
      key: "late",
      label: "More information",
      visible: false,
      required: { value: false, message: "" },
    });

    const snapshot = structuredClone(value),
      result = validateFormDefinition(value);

    // Moved: a confirmation page holds content only, as the contract's page schema says
    expect(result.status).toBe("blocked");
    expect(result.schema).toBeNull();
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: "schema",
        path: ["steps", 2, "elements", value.steps[2]!.elements.length - 1, "kind"],
      }),
    );
    expect(value).toEqual(snapshot);
  });

  test("submittedAt stays an unresolved date context and supports every native date display style", () => {
    for (const style of [undefined, "short", "medium", "long", "full"] as const) {
      const value = form();
      value.steps.at(-1)!.elements.push({
        id: "submitted-date",
        type: "content",
        kind: "paragraph",
        content: [
          {
            context: "submittedAt",
            format: { type: "date", ...(style && { style }) },
            fallback: "Awaiting submission",
          },
        ],
      });
      value.calculated!.push({
        id: "submission-year",
        valueType: "number",
        expression: { op: "year", args: [{ context: "submittedAt" }] },
      });

      const snapshot = structuredClone(value),
        result = validateFormDefinition(value);

      expect(result).toMatchObject({ status: "ready", diagnostics: [] });
      expect(result.schema).toEqual(snapshot);
      expect(value).toEqual(snapshot);
    }
  });

  test("submission context format validation rejects mismatched output types", () => {
    const value = form();
    value.steps.at(-1)!.elements.push({
      id: "submitted-number",
      type: "content",
      kind: "paragraph",
      content: [{ context: "submittedAt", format: { type: "number" } }],
    });
    // Moved: a display format against its value is the validator's
    expect(validateFormDefinition(value).diagnostics).toContainEqual(
      expect.objectContaining({
        code: "bad-format",
        path: ["steps", 2, "elements", 0, "content", 0],
      }),
    );
    value.steps[2]!.elements[0] = {
      id: "reference-date",
      type: "content",
      kind: "paragraph",
      content: [{ context: "submissionReference", format: { type: "date" } }],
    };
    expect(validateFormDefinition(value).diagnostics).toContainEqual(
      expect.objectContaining({ code: "bad-format" }),
    );
  });
});
