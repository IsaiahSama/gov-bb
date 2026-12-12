import type { Primitive, v2 } from "@govtech-bb/form-types";
// Relative: the parity table is test-only, outside form-runtime's index.
import { v1ToV2 } from "../../form-runtime/src/parity/v1-to-v2";
import { convertField } from "./question";

const field = (htmlType: string, rest: object = {}) =>
  ({ fieldId: "q", label: "Q", htmlType, ...rest }) as Primitive;
const question = (kind: string, rest: object = {}) =>
  ({ type: "question", id: "q", label: "Q", kind, ...rest }) as v2.Question;
const opts = (...values: string[]) =>
  values.map((value) => ({ label: value, value }));
const SHOW = { targetFieldId: "a", operator: "equal", value: "x" } as const;
const choice = (selection: string, presentation: string, rest: object = {}) =>
  question("choice", {
    options: [
      { id: "a", label: "a", value: "a" },
      { id: "b", label: "b", value: "b" },
    ],
    config: { selection, presentation },
    ...rest,
  });

// One case per row of form-types' v2/questions.ts field table that a
// `components/generic-*` ref can reach in slice S1 (#261).
describe("convertField: the questions.ts field table", () => {
  it.each<[string, Primitive, v2.Question]>([
    ["htmlType text → text", field("text"), question("text")],
    ["textarea → long-text", field("textarea"), question("long-text")],
    ["tel → phone", field("tel"), question("phone")],
    ["email → email", field("email"), question("email")],
    ["number → number", field("number"), question("number")],
    ["date → date", field("date"), question("date")],
    ["time → time", field("time"), question("time")],
    ["file → file", field("file"), question("file")],
    [
      "radio → choice, single, radio",
      field("radio", { options: opts("a", "b") }),
      choice("single", "radio"),
    ],
    [
      "select → choice, single, dropdown; multiple: false dropped",
      field("select", { options: opts("a", "b"), multiple: false }),
      choice("single", "dropdown"),
    ],
    [
      "checkbox with several options → choice, multiple, checkboxes",
      field("checkbox", { options: opts("a", "b") }),
      choice("multiple", "checkboxes"),
    ],
    [
      "checkbox with one option → choice, single, checkboxes",
      field("checkbox", { options: [{ label: "I agree", value: "agree" }] }),
      question("choice", {
        options: [{ id: "agree", label: "I agree", value: "agree" }],
        config: { selection: "single", presentation: "checkboxes" },
      }),
    ],
    [
      "bullets in a one-option checkbox's label → the option reads the agreed label; the bullets move (convertRecipe, owner decision on #262)",
      field("checkbox", {
        options: [{ label: "I confirm that:\n\n- a\n- b", value: "agree" }],
      }),
      question("choice", {
        options: [
          {
            id: "agree",
            label: "I agree to the statements above",
            value: "agree",
          },
        ],
        config: { selection: "single", presentation: "checkboxes" },
      }),
    ],
    [
      "checkbox with no options (jobstart's previous-working-here) → a one-option checkbox, its label hidden",
      {
        fieldId: "previous-working-here",
        label: "I am currently working here ",
        htmlType: "checkbox",
        options: [],
        validations: { required: { value: false } },
      },
      {
        type: "question",
        id: "previous-working-here",
        kind: "choice",
        label: "I am currently working here",
        parts: { label: { visible: false } },
        options: [
          {
            id: "currently-working-here",
            label: "I am currently working here",
            value: "currently-working-here",
          },
        ],
        config: { selection: "single", presentation: "checkboxes" },
      },
    ],
    [
      "checkbox-accordion → choice, multiple, accordion: groups' options in order, groups list their ids; label and higherRisk kept",
      field("checkbox-accordion", {
        groups: [
          { label: "Meat", higherRisk: true, options: opts("a") },
          { label: "Fruit", options: opts("b") },
        ],
      }),
      choice("multiple", "accordion", {
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [
            {
              id: "group-1",
              label: "Meat",
              higherRisk: true,
              optionIds: ["a"],
            },
            { id: "group-2", label: "Fruit", optionIds: ["b"] },
          ],
        },
      }),
    ],
    [
      "checkbox-accordion: a group lists a non-kebab value by its option id (A4)",
      field("checkbox-accordion", {
        groups: [{ label: "Rooms", options: opts("2-bedroom") }],
      }),
      question("choice", {
        options: [{ id: "bedroom-2", label: "2-bedroom", value: "2-bedroom" }],
        config: {
          selection: "multiple",
          presentation: "accordion",
          groups: [{ id: "group-1", label: "Rooms", optionIds: ["bedroom-2"] }],
        },
      }),
    ],
    [
      "empty behaviours → none",
      field("text", { behaviours: [] }),
      question("text"),
    ],
    [
      "fieldConditionalOn → no change: convertRecipe starts it hidden, and writes the rule and the indent's layout (#264)",
      field("text", {
        ui: { indent: true },
        behaviours: [{ type: "fieldConditionalOn", ...SHOW }],
      }),
      question("text"),
    ],
    [
      "optionalIf alone → no change; convertRecipe writes the rule (#264)",
      field("text", { behaviours: [{ type: "optionalIf", ...SHOW }] }),
      question("text"),
    ],
    [
      "ui.hidden → hidden",
      field("text", { ui: { hidden: true }, validations: {} }),
      { type: "question", id: "q", kind: "hidden", label: "Q" },
    ],
    [
      "ui.hidden with required: false → hidden",
      field("text", {
        ui: { hidden: true },
        validations: { required: { value: false } },
      }),
      { type: "question", id: "q", kind: "hidden", label: "Q" },
    ],
    [
      "minLength on a select whose every value meets it → dropped",
      field("select", {
        options: opts("ab", "abc"),
        validations: { minLength: { value: 2 } },
      }),
      question("choice", {
        options: [
          { id: "ab", label: "ab", value: "ab" },
          { id: "abc", label: "abc", value: "abc" },
        ],
        config: { selection: "single", presentation: "dropdown" },
      }),
    ],
    [
      "label, hint: plain text, whitespace runs as one space",
      field("text", { label: " Your\n  name ", hint: "As on\tyour ID" }),
      question("text", { label: "Your name", hint: "As on your ID" }),
    ],
    [
      "placeholder on text → config.placeholder",
      field("text", { placeholder: "e.g. 1" }),
      question("text", { config: { placeholder: "e.g. 1" } }),
    ],
    [
      "placeholder on select → dropped",
      field("select", { options: opts("a", "b"), placeholder: "Pick" }),
      choice("single", "dropdown"),
    ],
    [
      "mask → config.mask",
      field("text", { mask: "999-9999" }),
      question("text", { config: { mask: "999-9999" } }),
    ],
    [
      "step on number → config.step",
      field("number", { step: 0.5 }),
      question("number", { config: { step: 0.5 } }),
    ],
    [
      "step on time → config.stepSeconds",
      field("time", { step: 1800 }),
      question("time", { config: { stepSeconds: 1800 } }),
    ],
    [
      "multiple on file → config.multiple",
      field("file", { multiple: true }),
      question("file", { config: { multiple: true } }),
    ],
    [
      "multiple: false on file → dropped",
      field("file", { multiple: false }),
      question("file"),
    ],
    [
      "defaultValue → default",
      field("number", { defaultValue: 1 }),
      question("number", { default: 1 }),
    ],
    [
      "isDisabled → disabled",
      field("text", { isDisabled: true }),
      question("text", { disabled: true }),
    ],
    [
      "isHidden: true → visible: false",
      field("text", { isHidden: true }),
      question("text", { visible: false }),
    ],
    [
      "isHidden: false → dropped",
      field("text", { isHidden: false }),
      question("text"),
    ],
    [
      "options: a value that isn't kebab-case gets a kebab-case id and keeps its value (A4)",
      field("radio", {
        options: [
          { label: "2 bedroom", value: "2-bedroom" },
          { label: "Absent", value: "non_attendance" },
          { label: "Venue", value: "placeOfEntertainment" },
        ],
      }),
      question("choice", {
        options: [
          { id: "bedroom-2", label: "2 bedroom", value: "2-bedroom" },
          { id: "non-attendance", label: "Absent", value: "non_attendance" },
          {
            id: "place-of-entertainment",
            label: "Venue",
            value: "placeOfEntertainment",
          },
        ],
        config: { selection: "single", presentation: "radio" },
      }),
    ],
    [
      "options on text → dropped",
      field("text", { options: opts("a") }),
      question("text"),
    ],
    [
      "option disabled → dropped",
      field("radio", {
        options: [{ label: "a", value: "a", disabled: true }, ...opts("b")],
      }),
      choice("single", "radio"),
    ],
    [
      "ui.width → config.width",
      field("text", { ui: { width: "short" } }),
      question("text", { config: { width: "short" } }),
    ],
    [
      "ui.width on radio, date, file → dropped",
      field("date", { ui: { width: "short" } }),
      question("date"),
    ],
    [
      "ui.hideLabel: true → parts.label.visible: false",
      field("text", { ui: { hideLabel: true } }),
      question("text", { parts: { label: { visible: false } } }),
    ],
    [
      "ui.hideLabel: false → dropped",
      field("text", { ui: { hideLabel: false } }),
      question("text"),
    ],
    [
      "required: false → no required",
      field("text", { validations: { required: { value: false } } }),
      question("text"),
    ],
    [
      'required with no error → "This field is required"',
      field("text", { validations: { required: { value: true } } }),
      question("text", {
        required: { value: true, message: "This field is required" },
      }),
    ],
    [
      "rules with no error → the sentence v1 shows",
      field("file", {
        validations: {
          fileTypes: { value: [".pdf", ".png"] },
          itemMaxSize: { value: 5_242_880 },
          minItems: { value: 1 },
        },
      }),
      question("file", {
        validation: [
          {
            id: "fileTypes",
            type: "fileTypes",
            message: "Allowed file types: .pdf, .png",
            value: [".pdf", ".png"],
          },
          {
            id: "itemMaxSize",
            type: "maxFileSize",
            message: "Each file must be at most 5242880 bytes",
            value: 5,
            unit: "MB",
          },
          {
            id: "minItems",
            type: "minFiles",
            message: "Must have at least 1 item(s)",
            value: 1,
          },
        ],
      }),
    ],
    // The named components' rows (#262).
    [
      "show-hide → boolean, disclosure, no review row",
      field("show-hide", { hint: "More" }),
      question("boolean", {
        hint: "More",
        config: { presentation: "disclosure" },
        review: false,
      }),
    ],
    [
      "address-lookup, geocodeTargets → address-lookup, config.targets",
      field("address-lookup", {
        ui: { width: "long" },
        geocodeTargets: {
          line2FieldId: "line-2",
          parishFieldId: "parish",
          coordinatesFieldId: "coordinates",
        },
      }),
      question("address-lookup", {
        config: {
          width: "long",
          targets: {
            line2: "line-2",
            parish: "parish",
            coordinates: "coordinates",
          },
        },
      }),
    ],
    [
      "opening-hours → opening-hours",
      field("opening-hours"),
      question("opening-hours"),
    ],
    [
      "ui.prefix → config.prefix",
      field("number", { ui: { prefix: "BDS $" } }),
      question("number", { config: { prefix: "BDS $" } }),
    ],
    [
      "behaviours fieldArray → repeat: min, max, and addAnotherLabel as addLabel",
      field("tel", {
        behaviours: [
          { type: "fieldArray", min: 1, max: 4, addAnotherLabel: "Add one" },
        ],
      }),
      question("phone", { repeat: { min: 1, max: 4, addLabel: "Add one" } }),
    ],
    [
      "fieldArray with no addAnotherLabel → no addLabel (today's default)",
      field("textarea", {
        behaviours: [{ type: "fieldArray", min: 2, max: 2 }],
      }),
      question("long-text", { repeat: { min: 2, max: 2 } }),
    ],
    [
      "conditionalLabel, conditionalHint → form logic (convertRecipe)",
      field("email", { conditionalLabel: [], conditionalHint: [] }),
      question("email"),
    ],
  ])("%s", (_, v1, expected) => {
    expect(convertField(v1)).toEqual(expected);
  });

  // Rows a later slice converts (#263-#267), or content.ts converts, refused
  // at the construct.
  it.each<[string, Primitive, string, (string | number)[]]>([
    [
      "content (content.ts)",
      field("content"),
      "htmlType content",
      ["htmlType"],
    ],
    [
      "content, variant, summary (content.ts)",
      field("text", { content: "x" }),
      "content",
      ["content"],
    ],
    [
      "two paragraphs in a one-option checkbox's label, with no list (#294)",
      field("checkbox", { options: [{ label: "a\n\nb", value: "a" }] }),
      "markdown in a one-option checkbox's label",
      ["options", 0, "label"],
    ],
    [
      "a geocode target nothing converts",
      field("address-lookup", { geocodeTargets: { townFieldId: "t" } }),
      "geocodeTargets.townFieldId",
      ["geocodeTargets", "townFieldId"],
    ],
    [
      "a step's behaviour on a field",
      field("text", {
        behaviours: [
          { type: "optionalIf", ...SHOW },
          { type: "repeatable", min: 1, max: 2 },
        ],
      }),
      "behaviour repeatable",
      ["behaviours", 1],
    ],
    [
      "a fieldArray on a kind v1 doesn't repeat",
      field("radio", {
        options: opts("a", "b"),
        behaviours: [{ type: "fieldArray", min: 1, max: 2 }],
      }),
      "fieldArray on radio",
      ["behaviours", 0],
    ],
    [
      "a fieldArray on a number (none today)",
      field("number", { behaviours: [{ type: "fieldArray", min: 1, max: 2 }] }),
      "fieldArray on number",
      ["behaviours", 0],
    ],
    [
      "a fieldArray with a default, which v1 puts in its first input",
      field("text", {
        defaultValue: "x",
        behaviours: [{ type: "fieldArray", min: 1, max: 2 }],
      }),
      "fieldArray with a default",
      ["behaviours", 0],
    ],
    [
      "a fieldArray min below 1, which v1 reads as 1",
      field("text", { behaviours: [{ type: "fieldArray", min: 0, max: 2 }] }),
      "fieldArray min 0 max 2",
      ["behaviours", 0],
    ],
    [
      "a fieldArray max below its min, which v1 reads as the min",
      field("text", { behaviours: [{ type: "fieldArray", min: 2, max: 1 }] }),
      "fieldArray min 2 max 1",
      ["behaviours", 0],
    ],
    [
      "a fieldArray with no max, where v1 can't add an input",
      field("text", { behaviours: [{ type: "fieldArray", min: 1 }] }),
      "fieldArray min 1 max undefined",
      ["behaviours", 0],
    ],
    [
      "a second fieldArray",
      field("text", {
        behaviours: [
          { type: "fieldArray", min: 1, max: 2 },
          { type: "fieldArray", min: 1, max: 3 },
        ],
      }),
      "a second fieldArray",
      ["behaviours", 1],
    ],
    [
      "a fieldArray key nothing converts",
      field("text", {
        behaviours: [{ type: "fieldArray", min: 1, max: 2, foo: 1 }],
      }),
      "foo",
      ["behaviours", 0, "foo"],
    ],
    [
      "a condition on an isHidden field, which v1 always hides",
      field("text", {
        isHidden: true,
        behaviours: [{ type: "fieldConditionalOn", ...SHOW }],
      }),
      "behaviours on a hidden field",
      ["behaviours"],
    ],
    [
      "a condition on a ui.hidden field",
      field("text", {
        ui: { hidden: true },
        behaviours: [{ type: "optionalIf", ...SHOW }],
      }),
      "behaviours on a hidden field",
      ["behaviours"],
    ],
    [
      "behaviours that aren't a list",
      field("text", { behaviours: {} }),
      "behaviours",
      ["behaviours"],
    ],
    [
      "ui.indent on a field no condition shows",
      field("text", {
        ui: { indent: true },
        behaviours: [{ type: "optionalIf", ...SHOW }],
      }),
      "ui.indent",
      ["ui", "indent"],
    ],
    [
      "a conditionalLabel on a hidden field, which shows no label",
      field("text", { ui: { hidden: true }, conditionalLabel: [] }),
      "conditionalLabel",
      ["conditionalLabel"],
    ],
    [
      "a checkbox with no options other than jobstart's",
      field("checkbox", { options: [] }),
      "checkbox with no options",
      ["options"],
    ],
    [
      "a required hidden field (v1 runs its rules)",
      field("text", {
        ui: { hidden: true },
        validations: { required: { value: true } },
      }),
      "required on a hidden field",
      ["validations", "required"],
    ],
    [
      "a rule on a hidden field",
      field("text", {
        ui: { hidden: true },
        validations: { maxLength: { value: 5 } },
      }),
      "maxLength",
      ["validations", "maxLength"],
    ],
    [
      "a hint on a hidden field",
      field("text", { ui: { hidden: true }, hint: "h" }),
      "hint",
      ["hint"],
    ],
    [
      "a default on a hidden field",
      field("text", { ui: { hidden: true }, defaultValue: "x" }),
      "defaultValue",
      ["defaultValue"],
    ],
    [
      "minLength on a select with a shorter value",
      field("select", {
        options: opts("a", "abc"),
        validations: { minLength: { value: 2 } },
      }),
      "minLength on select",
      ["validations", "minLength"],
    ],
    [
      "a text rule on a text year, which v2 would run on the number (#287)",
      field("text", {
        validations: {
          pattern: { value: "^[0-9]{4}$" },
          maxLength: { value: 4 },
        },
      }),
      "on a text year: maxLength",
      ["validations", "maxLength"],
    ],
    [
      "groups on a radio",
      field("radio", { options: opts("a", "b"), groups: [] }),
      "groups on radio",
      ["groups"],
    ],
    [
      "multiple: true on a select",
      field("select", { options: opts("a", "b"), multiple: true }),
      "multiple on select",
      ["multiple"],
    ],
    [
      "equal on text",
      field("text", { validations: { equal: { value: "x" } } }),
      "equal on text",
      ["validations", "equal"],
    ],
    [
      "maxYear on a number with no minYear to give its integer rule a message (#309)",
      field("number", { validations: { maxYear: { value: 2000 } } }),
      "maxYear on a number with no minYear",
      ["validations", "maxYear"],
    ],
    [
      "minYear on text (#309)",
      field("text", { validations: { minYear: { value: 1990 } } }),
      "minYear on text",
      ["validations", "minYear"],
    ],
    [
      "minYear with currentYear (#309)",
      field("number", {
        validations: { minYear: { currentYear: true, error: "e" } },
      }),
      "minYear.currentYear on number",
      ["validations", "minYear", "currentYear"],
    ],
    [
      "maxYear with currentYear on a date (#309)",
      field("date", {
        validations: { maxYear: { currentYear: true, error: "e" } },
      }),
      "maxYear.currentYear on date",
      ["validations", "maxYear", "currentYear"],
    ],
    [
      "maxYear with currentYear false (#309)",
      field("number", {
        validations: {
          minYear: { value: 1990 },
          maxYear: { currentYear: false, error: "e" },
        },
      }),
      "maxYear.currentYear false",
      ["validations", "maxYear", "currentYear"],
    ],
    [
      "maxYear with currentYear and a value (#309)",
      field("number", {
        validations: {
          minYear: { value: 1990 },
          maxYear: { currentYear: true, value: 2000, error: "e" },
        },
      }),
      "maxYear.value",
      ["validations", "maxYear", "value"],
    ],
    [
      "maxYear with currentYear and no error, whose sentence names the year (#309)",
      field("number", {
        validations: {
          minYear: { value: 1990 },
          maxYear: { currentYear: true },
        },
      }),
      "maxYear.currentYear with no error",
      ["validations", "maxYear"],
    ],
    [
      "a rule nothing converts",
      field("text", { validations: { contains: { value: "x" } } }),
      "contains",
      ["validations", "contains"],
    ],
  ])("refuses %s", (_, v1, construct, path) => {
    expect(() => convertField(v1, ["at"])).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path: ["at", ...path],
      }),
    );
  });
});

// Rules bounded by another answer, or by a date's age or lead time (#266),
// beyond v1ToV2's rows below. convertRecipe checks what a reference reads.
describe("convertField: rules bounded by another answer or a transform", () => {
  const ref = (rule: object) => ({ referenceFieldId: "start", ...rule });
  const required = { value: true };
  const a = { answer: "start" };
  const long = { ...a, format: { type: "date", style: "long" } };

  it.each<[string, Primitive, v2.ValidationRule]>([
    [
      "before f with no error, v1's sentence",
      field("date", { validations: { before: ref({}) } }),
      {
        id: "before",
        type: "dateBefore",
        message: ["Q must be before ", long],
        value: a,
        inclusive: false,
      } as v2.ValidationRule,
    ],
    [
      "onOrBefore f with no error, naming f without the months",
      field("date", {
        validations: { onOrBefore: ref({ offsetMonths: -2 }) },
      }),
      {
        id: "onOrBefore",
        type: "dateBefore",
        message: ["Q must be the same as or before ", long],
        value: { op: "addMonths", args: [a, -2] },
      } as v2.ValidationRule,
    ],
    [
      "gt f, with targetStepId and referenceStepId dropped",
      field("number", {
        validations: {
          required,
          gt: ref({
            targetStepId: "p",
            referenceStepId: "p",
            error: "Too low",
          }),
        },
      }),
      {
        id: "gt",
        type: "minimum",
        message: "Too low",
        value: a,
        inclusive: false,
      },
    ],
    [
      "lt f on an optional number, as a literal bound (B5)",
      field("number", {
        validations: {
          required: { value: false },
          lt: ref({ error: "Too high" }),
        },
      }),
      {
        id: "lt",
        type: "maximum",
        message: "Too high",
        value: a,
        inclusive: false,
      },
    ],
    [
      "max n yearsSince with no error, v1's sentence",
      field("date", {
        validations: { max: { value: 15, transform: "yearsSince" } },
      }),
      { id: "max", type: "maxAge", message: "Must be at most 15", value: 15 },
    ],
    [
      "gt 0 yearsSince",
      field("date", {
        validations: { gt: { value: 0, transform: "yearsSince", error: "e" } },
      }),
      { id: "gt", type: "minAge", message: "e", value: 1 },
    ],
  ])("%s", (_, v1, rule) => {
    expect(convertField(v1)).toHaveProperty("validation", [rule]);
  });

  it("reads the answer a reference names", () => {
    const v1 = field("date", { validations: { after: ref({ error: "e" }) } });
    expect(
      convertField(v1, [], ({ referenceFieldId }) => ({
        answer: `${referenceFieldId}-question`,
        scope: "form",
      })),
    ).toHaveProperty("validation", [
      {
        id: "after",
        type: "dateAfter",
        message: "e",
        value: { answer: "start-question", scope: "form" },
        inclusive: false,
      },
    ]);
  });

  const date = (rule: object) => field("date", { validations: rule });
  const scaled = (factors: object = { weekly: 4.333333 }) => ({
    value: 3000,
    scaleBy: { referenceFieldId: "f", factors },
  });
  it.each<[string, Primitive, string, (string | number)[]]>([
    [
      "a lead time other than 0 days, which needs an addDays",
      date({ min: { value: 14, transform: "daysUntil" } }),
      "min 14 with daysUntil",
      ["validations", "min"],
    ],
    [
      "max with daysUntil",
      date({ max: { value: 0, transform: "daysUntil" } }),
      "max 0 with daysUntil",
      ["validations", "max"],
    ],
    [
      "monthsSince (no recipe)",
      date({ min: { value: 2, transform: "monthsSince" } }),
      "min 2 with monthsSince",
      ["validations", "min"],
    ],
    [
      "an age that isn't whole",
      date({ min: { value: 4.5, transform: "yearsSince" } }),
      "min 4.5 with yearsSince on date",
      ["validations", "min"],
    ],
    [
      "an age below 0",
      date({ lt: { value: 0, transform: "yearsSince" } }),
      "lt 0 with yearsSince",
      ["validations", "lt"],
    ],
    [
      "a transform on a number",
      field("number", {
        validations: { min: { value: 4, transform: "yearsSince" } },
      }),
      "min 4 with yearsSince on number",
      ["validations", "min"],
    ],
    [
      "a transform on another rule",
      date({ minLength: { value: 4, transform: "yearsSince" } }),
      "minLength 4 with yearsSince on date",
      ["validations", "minLength"],
    ],
    [
      "another key beside a transform",
      date({ min: { value: 4, transform: "yearsSince", targetStepId: "p" } }),
      "min.targetStepId",
      ["validations", "min", "targetStepId"],
    ],
    [
      "a date comparison on a number",
      field("number", { validations: { after: ref({}) } }),
      "after on number",
      ["validations", "after"],
    ],
    [
      "a number bound on a date",
      date({ min: ref({ error: "e" }) }),
      "min on date",
      ["validations", "min"],
    ],
    [
      "a number bound with no error: v1 shows the reference as typed",
      field("number", { validations: { gt: ref({}) } }),
      "gt with a reference and no error",
      ["validations", "gt"],
    ],
    [
      "months that aren't whole",
      date({ onOrBefore: ref({ offsetMonths: 1.5 }) }),
      "offsetMonths 1.5",
      ["validations", "onOrBefore", "offsetMonths"],
    ],
    [
      "offsetMonths on a number bound (v1 ignores it)",
      field("number", {
        validations: { max: ref({ offsetMonths: 1, error: "e" }) },
      }),
      "max.offsetMonths",
      ["validations", "max", "offsetMonths"],
    ],
    [
      "a reference on another rule",
      field("text", { validations: { minLength: ref({}) } }),
      "minLength.referenceFieldId",
      ["validations", "minLength", "referenceFieldId"],
    ],
    [
      "a literal value beside a reference",
      date({ after: ref({ value: "2026-01-01" }) }),
      "after.value",
      ["validations", "after", "value"],
    ],
    [
      "a date comparison with a literal date (no recipe)",
      date({ after: { value: "2026-01-01" } }),
      "after",
      ["validations", "after"],
    ],
    [
      'a number pattern, which v1 tests on the text typed: "^\\d+$" with no min, as v2 would take "-5"',
      field("number", { validations: { pattern: { value: "^\\d+$" } } }),
      "pattern ^\\d+$ on number",
      ["validations", "pattern"],
    ],
    [
      '"^\\d+$" with a min below 0',
      field("number", {
        validations: { pattern: { value: "^\\d+$" }, min: { value: -1 } },
      }),
      "pattern ^\\d+$ on number",
      ["validations", "pattern"],
    ],
    [
      '"^\\d+$" with a min read from another answer',
      field("number", {
        validations: {
          pattern: { value: "^\\d+$" },
          min: { value: 0, referenceFieldId: "start" },
        },
      }),
      "pattern ^\\d+$ on number",
      ["validations", "pattern"],
    ],
    [
      "scaleBy on a min, which v1 scales and v2 can't",
      field("number", { validations: { min: scaled() } }),
      "min with scaleBy on number",
      ["validations", "min", "scaleBy"],
    ],
    [
      "scaleBy on text",
      field("text", { validations: { max: scaled() } }),
      "max with scaleBy on text",
      ["validations", "max", "scaleBy"],
    ],
    [
      "a factor of 0, which v1 passes and v2 divides by",
      field("number", { validations: { max: scaled({ weekly: 0 }) } }),
      "max with scaleBy on number",
      ["validations", "max", "scaleBy"],
    ],
    [
      "a scale with no factors",
      field("number", {
        validations: {
          max: { value: 3000, scaleBy: { referenceFieldId: "f" } },
        },
      }),
      "max with scaleBy on number",
      ["validations", "max", "scaleBy"],
    ],
    [
      "a scale with a targetStepId",
      field("number", {
        validations: {
          max: {
            value: 3000,
            scaleBy: { referenceFieldId: "f", targetStepId: "p", factors: {} },
          },
        },
      }),
      "max.scaleBy.targetStepId",
      ["validations", "max", "scaleBy", "targetStepId"],
    ],
    [
      "a scale beside a transform",
      date({ max: { ...scaled(), transform: "yearsSince" } }),
      "max.scaleBy",
      ["validations", "max", "scaleBy"],
    ],
  ])("refuses %s", (_, v1, construct, path) => {
    expect(() => convertField(v1, ["at"])).toThrow(
      expect.objectContaining({
        name: "UnsupportedConstructError",
        construct,
        path: ["at", ...path],
      }),
    );
  });
});

// 4-digit years (#287), beyond v1ToV2's rows: either pattern, on a number
// or on text, and each bound on another year with v1's sentence.
describe("convertField: 4-digit years", () => {
  const year = (htmlType: string, value: string, rules: object = {}) =>
    field(htmlType, { validations: { pattern: { value }, ...rules } });
  const whole = [
    { id: "pattern", type: "integer", message: "Invalid format" },
    {
      id: "pattern-min",
      type: "minimum",
      message: "Invalid format",
      value: 1000,
    },
    {
      id: "pattern-max",
      type: "maximum",
      message: "Invalid format",
      value: 9999,
    },
  ];

  it.each([
    ["text", "^[0-9]{4}$"],
    ["text", "^\\d{4}$"],
    ["number", "^[0-9]{4}$"],
    ["number", "^\\d{4}$"],
  ])("%s with %s → a whole number from 1000 to 9999", (htmlType, value) => {
    expect(convertField(year(htmlType, value))).toEqual(
      question("number", { validation: whole }),
    );
  });

  it("keeps the pattern on other text, which both test as typed", () => {
    expect(convertField(year("textarea", "^[0-9]{4}$"))).toEqual(
      question("long-text", {
        validation: [
          {
            id: "pattern",
            type: "pattern",
            message: "Invalid format",
            pattern: "^[0-9]{4}$",
            flags: "u",
          },
        ],
      }),
    );
  });

  const a = { answer: "start" };
  it.each([
    ["min", "minimum", "Must be at least ", {}],
    ["max", "maximum", "Must be at most ", {}],
    ["lt", "maximum", "Must be less than ", { inclusive: false }],
  ])(
    "%s f with no error → %s f, v1's sentence",
    (type, ruleType, words, rest) => {
      const v1 = year("text", "^[0-9]{4}$", {
        [type]: { referenceFieldId: "start" },
      });
      expect(convertField(v1)).toHaveProperty("validation", [
        ...whole,
        { id: type, type: ruleType, message: [words, a], value: a, ...rest },
      ]);
    },
  );
});

// Year rules on a number (#309), beyond v1ToV2's row: a literal maxYear,
// v1's sentences, and the year pattern's integer rule.
describe("convertField: year rules on a number", () => {
  const today = { context: "today" };
  it("minYear and a literal maxYear, with v1's sentences → minimum, maximum and an integer rule, and no year bounds (#267's heads-up)", () => {
    const v1 = field("number", {
      validations: { minYear: { value: 1990 }, maxYear: { value: 2030 } },
    });
    expect(convertField(v1)).toHaveProperty("validation", [
      {
        id: "minYear",
        type: "minimum",
        message: "Year must be 1990 or later",
        value: 1990,
      },
      { id: "integer", type: "integer", message: "Year must be 1990 or later" },
      {
        id: "maxYear",
        type: "maximum",
        message: "Year must be 2030 or earlier",
        value: 2030,
      },
    ]);
  });

  it("a year pattern and maxYear with currentYear (temp-teacher's qualification-year) → the pattern's integer rule and bounds, and maximum year(today)", () => {
    const v1 = field("number", {
      validations: {
        pattern: { value: "^\\d{4}$", error: "p" },
        maxYear: { currentYear: true, error: "m" },
      },
    });
    expect(convertField(v1)).toHaveProperty("validation", [
      { id: "pattern", type: "integer", message: "p" },
      { id: "pattern-min", type: "minimum", message: "p", value: 1000 },
      { id: "pattern-max", type: "maximum", message: "p", value: 9999 },
      {
        id: "maxYear",
        type: "maximum",
        message: "m",
        value: { op: "year", args: [today] },
      },
    ]);
  });

  it("a year pattern and minYear → the pattern's integer rule only", () => {
    const v1 = field("number", {
      validations: {
        pattern: { value: "^\\d{4}$", error: "p" },
        minYear: { value: 1990, error: "n" },
      },
    });
    expect(convertField(v1)).toHaveProperty(
      "validation",
      [
        ["pattern", "integer"],
        ["pattern-min", "minimum"],
        ["pattern-max", "maximum"],
        ["minYear", "minimum"],
      ].map(([id, type]) => expect.objectContaining({ id, type })),
    );
  });
});

// The rule rows of form-runtime's parity table (#116). S1 converts the
// literal-bound ones, S2 money-bds's two-decimals pattern (#262), and S6
// the rules bounded by another answer or a transform (#266), 4-digit
// years (#287), year rules on a number (#309), and scaleBy and the
// whole-number pattern (#311): every row converts.
describe("convertField: v1ToV2's rule rows", () => {
  it.each(Object.entries(v1ToV2.rules))("%s", (_, row) => {
    // A row's choice helper labels the question with its id; the field table
    // keeps v1's label.
    expect(convertField(row.v1)).toEqual({ ...row.v2, label: row.v1.label });
  });
});
