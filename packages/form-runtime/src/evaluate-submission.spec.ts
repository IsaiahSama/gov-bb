import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { v2 } from "@govtech-bb/form-types";
import { type SubmissionVerdict, evaluateSubmission, placeRefs } from "./index";

const TODAY = "2026-10-04";

const registry: v2.Registry = {
  "components/email": {
    kind: "email",
    label: "Email address",
    required: { value: false, message: "Enter your email address" },
    validation: [
      {
        id: "email",
        type: "email",
        message: "Enter an email address like name@example.com",
      },
    ],
  },
};

const yesNo = [
  { id: "yes", label: "Yes", value: "yes" },
  { id: "no", label: "No", value: "no" },
];
const radio = { selection: "single", presentation: "radio" } as const;

// Hand-written, as the canvas would export it: visibility, setRequired, a
// repeating page with its own rules, cross-field rules and dates.
const FORM: v2.FormDefinition = {
  schemaVersion: 2,
  id: "apply-for-a-fishing-licence",
  title: "Apply for a fishing licence",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "preview", hiddenAnswers: "retain" },
  steps: [
    {
      id: "applicant",
      title: "About you",
      role: "questions",
      elements: [
        {
          type: "question",
          id: "full-name",
          kind: "text",
          label: "Full name",
          required: { value: true, message: "Enter your full name" },
        },
        {
          type: "question",
          id: "date-of-birth",
          kind: "date",
          label: "Date of birth",
          required: { value: true, message: "Enter your date of birth" },
          validation: [
            {
              id: "adult",
              type: "minAge",
              value: 18,
              message: "You must be 18 or older to apply",
            },
          ],
        },
        { type: "question", ref: "components/email", id: "email" },
        {
          type: "question",
          id: "contact-by",
          kind: "choice",
          label: "How should we contact you?",
          required: { value: true, message: "Select how to contact you" },
          options: [
            { id: "by-email", label: "Email", value: "email" },
            { id: "by-phone", label: "Phone", value: "phone" },
          ],
          config: radio,
        },
        {
          type: "question",
          id: "has-boat",
          kind: "choice",
          label: "Do you own a boat?",
          required: { value: true, message: "Select yes if you own a boat" },
          options: yesNo,
          config: radio,
        },
      ],
    },
    {
      id: "boat",
      title: "Your boat",
      role: "questions",
      visible: false,
      elements: [
        {
          type: "question",
          id: "boat-name",
          kind: "text",
          label: "Boat name",
          required: { value: true, message: "Enter the boat's name" },
        },
        {
          type: "question",
          id: "registered-on",
          kind: "date",
          label: "Date registered",
          required: { value: true, message: "Enter the date registered" },
          validation: [
            {
              id: "past",
              type: "dateBefore",
              value: { context: "today" },
              message: "The date registered must be today or in the past",
            },
          ],
        },
      ],
    },
    {
      id: "licence",
      title: "Your licence",
      role: "questions",
      elements: [
        {
          type: "content",
          id: "licence-length",
          kind: "paragraph",
          content: "A licence lasts up to a year.",
        },
        {
          type: "question",
          id: "start-date",
          kind: "date",
          label: "Start date",
          required: { value: true, message: "Enter the start date" },
          validation: [
            {
              id: "after-registered",
              type: "dateAfter",
              value: { answer: "registered-on" },
              inclusive: false,
              message: "The licence must start after the boat was registered",
            },
          ],
        },
        {
          type: "question",
          id: "end-date",
          kind: "date",
          label: "End date",
          required: { value: true, message: "Enter the end date" },
          validation: [
            {
              id: "after-start",
              type: "dateAfter",
              value: { answer: "start-date" },
              inclusive: false,
              message: "The end date must be after the start date",
            },
          ],
        },
      ],
    },
    {
      id: "crew",
      key: "crew-members",
      title: "Your crew",
      role: "questions",
      repeat: { min: 1, max: 3, addLabel: "Add another crew member?" },
      elements: [
        {
          type: "question",
          id: "crew-name",
          kind: "text",
          label: "Name",
          required: { value: true, message: "Enter the crew member's name" },
        },
        {
          type: "question",
          id: "crew-age",
          kind: "number",
          label: "Age",
          required: { value: true, message: "Enter the crew member's age" },
          validation: [
            {
              id: "old-enough",
              type: "minimum",
              value: 16,
              message: "Crew members must be 16 or older",
            },
          ],
        },
        {
          type: "question",
          id: "guardian",
          key: "guardian-name",
          kind: "text",
          label: "Guardian's name",
          required: {
            value: false,
            message: ["Enter a guardian for ", { answer: "crew-name" }],
          },
        },
        {
          type: "question",
          id: "licence-number",
          kind: "text",
          label: "Fishing licence number",
          visible: false,
          required: { value: true, message: "Enter their licence number" },
          validation: [
            {
              id: "format",
              type: "pattern",
              pattern: "^[A-Z]{2}\\d{4}$",
              flags: "u",
              message: "Enter a licence number like AB1234",
            },
          ],
        },
      ],
    },
    {
      id: "check-your-answers",
      title: "Check your answers",
      role: "review",
      elements: [],
    },
    {
      id: "declaration",
      title: "Declaration",
      role: "declaration",
      elements: [
        {
          type: "question",
          id: "confirm",
          kind: "choice",
          label: "Declaration",
          required: {
            value: true,
            message: "Confirm the information is correct",
          },
          options: [
            {
              id: "confirmed",
              label: "I confirm the information is correct",
              value: "confirmed",
            },
          ],
          config: { selection: "single", presentation: "checkboxes" },
        },
      ],
    },
    {
      id: "submission-confirmation",
      title: "Application submitted",
      role: "confirmation",
      elements: [],
    },
  ],
  logic: [
    {
      id: "boat-owner",
      when: { op: "selected", question: "has-boat", option: "yes" },
      actions: [
        { type: "setVisible", targets: ["boat"], value: true },
        {
          type: "setLabel",
          target: "date-of-birth",
          value: "Skipper's date of birth",
        },
      ],
    },
    {
      id: "email-required",
      when: { op: "selected", question: "contact-by", option: "by-email" },
      actions: [{ type: "setRequired", target: "email", value: true }],
    },
    {
      id: "minor",
      scope: "crew",
      when: { op: "lt", left: { answer: "crew-age" }, right: 18 },
      actions: [{ type: "setRequired", target: "guardian", value: true }],
    },
    {
      id: "adult",
      scope: "crew",
      when: { op: "gte", left: { answer: "crew-age" }, right: 18 },
      actions: [
        { type: "setVisible", targets: ["licence-number"], value: true },
      ],
    },
  ],
};
const PLACED = placeRefs(FORM, registry);

const COMPLETE = {
  applicant: {
    "full-name": "Ada Lovelace",
    "date-of-birth": "1990-05-01",
    email: "ada@example.com",
    "contact-by": "email",
    "has-boat": "yes",
  },
  boat: { "boat-name": "Sea Breeze", "registered-on": "2020-01-15" },
  licence: { "start-date": "2026-11-01", "end-date": "2027-10-31" },
  "crew-members": [
    { "crew-name": "Bo", "crew-age": "34", "licence-number": "AB1234" },
    { "crew-name": "Cy", "crew-age": 17, "guardian-name": "Di" },
  ],
  declaration: { confirm: "confirmed" },
};

const judge = (
  answers: Record<string, unknown>,
  form: Parameters<typeof evaluateSubmission>[0] = PLACED,
) => evaluateSubmission(form, answers, { today: TODAY });
// COMPLETE with one page's answers changed.
const changed = (key: keyof typeof COMPLETE, answers: unknown) =>
  judge({ ...COMPLETE, [key]: answers });

it("is tested on a definition the v2 validator accepts", () => {
  expect(v2.validateDefinition(FORM, registry)).toEqual([]);
});

describe("evaluateSubmission", () => {
  it("passes a complete submission, with its answers cleaned and parsed by page key and question key, and its route", () => {
    const { review, ...verdict } = judge(COMPLETE);
    expect(verdict).toEqual({
      valid: true,
      errors: {},
      answers: {
        ...COMPLETE,
        "crew-members": [
          { "crew-name": "Bo", "crew-age": 34, "licence-number": "AB1234" },
          { "crew-name": "Cy", "crew-age": 17, "guardian-name": "Di" },
        ],
      },
      route: [
        {
          page: "applicant",
          questions: [
            "full-name",
            "date-of-birth",
            "email",
            "contact-by",
            "has-boat",
          ],
        },
        { page: "boat", questions: ["boat-name", "registered-on"] },
        { page: "licence", questions: ["start-date", "end-date"] },
        {
          page: "crew",
          entry: 0,
          questions: ["crew-name", "crew-age", "guardian", "licence-number"],
        },
        {
          page: "crew",
          entry: 1,
          questions: ["crew-name", "crew-age", "guardian"],
        },
        { page: "check-your-answers", questions: [] },
        { page: "declaration", questions: ["confirm"] },
        { page: "submission-confirmation", questions: [] },
      ],
    });
    expect(review.map(({ page, entry }) => [page, entry])).toEqual([
      ["applicant", undefined],
      ["boat", undefined],
      ["licence", undefined],
      ["crew", 0],
      ["crew", 1],
      ["declaration", undefined],
    ]);
  });

  it("fails every required question on every page that shows by default when nothing is answered, and a repeating page's `min`", () => {
    expect(judge({})).toEqual({
      valid: false,
      errors: {
        applicant: {
          "full-name": ["Enter your full name"],
          "date-of-birth": ["Enter your date of birth"],
          "contact-by": ["Select how to contact you"],
          "has-boat": ["Select yes if you own a boat"],
        },
        licence: {
          "start-date": ["Enter the start date"],
          "end-date": ["Enter the end date"],
        },
        "crew-members": { _step: ["Provide at least 1 entry"], instances: [] },
        declaration: { confirm: ["Confirm the information is correct"] },
      },
      answers: { "crew-members": [] },
      route: expect.any(Array),
      review: expect.any(Array),
    });
  });

  it("ignores an answer on a hidden page or question in every rule, and drops it from the cleaned answers", () => {
    // A boat registered after the licence starts, and in the future, and a
    // licence number a minor isn't asked for.
    const answers = {
      ...COMPLETE,
      boat: { "boat-name": "Sea Breeze", "registered-on": "2026-12-01" },
      "crew-members": [
        {
          "crew-name": "Cy",
          "crew-age": 17,
          "guardian-name": "Di",
          "licence-number": "bad",
        },
      ],
    };
    const noBoat = { ...answers.applicant, "has-boat": "no" };

    const hidden = judge({ ...answers, applicant: noBoat });
    expect(hidden.valid).toBe(true);
    expect(hidden.answers).not.toHaveProperty("boat");
    expect(hidden.answers["crew-members"]).toEqual([
      { "crew-name": "Cy", "crew-age": 17, "guardian-name": "Di" },
    ]);

    // Shown, the same answers fail its own rule and the licence's.
    expect(judge(answers).errors).toEqual({
      boat: {
        "registered-on": ["The date registered must be today or in the past"],
      },
      licence: {
        "start-date": ["The licence must start after the boat was registered"],
      },
    });
  });

  it("judges a question as logic leaves it: setRequired per entry, a message reading its own entry, and setLabel in a date's message", () => {
    const verdict = judge({
      ...COMPLETE,
      applicant: {
        ...COMPLETE.applicant,
        email: undefined,
        "date-of-birth": "1990-02-30",
      },
      "crew-members": [
        { "crew-name": "Bo", "crew-age": 34 },
        { "crew-name": "Cy", "crew-age": 17 },
        { "crew-name": "Ed", "crew-age": 15, "guardian-name": "Fay" },
      ],
    });
    expect(verdict.errors).toEqual({
      applicant: {
        "date-of-birth": ["Skipper's date of birth must be a real date"],
        email: ["Enter your email address"],
      },
      "crew-members": {
        instances: [
          { "licence-number": ["Enter their licence number"] },
          { "guardian-name": ["Enter a guardian for Cy"] },
          { "crew-age": ["Crew members must be 16 or older"] },
        ],
      },
    });

    const byPhone = judge({
      ...COMPLETE,
      applicant: {
        ...COMPLETE.applicant,
        email: undefined,
        "contact-by": "phone",
        "has-boat": "no",
        "date-of-birth": "2010-01-01",
      },
    });
    expect(byPhone.errors).toEqual({
      applicant: { "date-of-birth": ["You must be 18 or older to apply"] },
    });
  });

  it("drops an Invalid answer, failing it with its kind's message", () => {
    const verdict = changed("crew-members", [
      { "crew-name": "Bo", "crew-age": "1e3" },
    ]);
    expect(verdict.errors).toEqual({
      "crew-members": {
        instances: [{ "crew-age": ["Enter a number, like 1250 or 0.50"] }],
      },
    });
    expect(verdict.answers["crew-members"]).toEqual([{ "crew-name": "Bo" }]);
  });

  it("words entry counts on the repeat, as the API words `min` today", () => {
    const adult = {
      "crew-name": "Bo",
      "crew-age": 30,
      "licence-number": "AB1234",
    };
    expect(
      changed("crew-members", [adult, adult, adult, adult]).errors,
    ).toEqual({
      "crew-members": {
        _step: ["Provide at most 3 entries"],
        instances: [{}, {}, {}, {}],
      },
    });
    const pairs = placeRefs(
      {
        ...FORM,
        steps: FORM.steps.map((page) =>
          page.role === "questions" && page.repeat
            ? { ...page, repeat: { ...page.repeat, min: 2 } }
            : page,
        ),
      },
      registry,
    );
    expect(
      judge({ ...COMPLETE, "crew-members": [adult] }, pairs).errors,
    ).toEqual({
      "crew-members": {
        _step: ["Provide at least 2 entries"],
        instances: [{}],
      },
    });
  });

  it("reads a lone object under a repeating page as no entries, below its `min`", () => {
    const verdict = changed("crew-members", {
      "crew-name": "Bo",
      "crew-age": 30,
    });
    expect(verdict.errors).toEqual({
      "crew-members": { _step: ["Provide at least 1 entry"], instances: [] },
    });
    expect(verdict.answers["crew-members"]).toEqual([]);
  });

  it("reads no clock: `today` is the caller's", () => {
    const clock = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("The verdict read the clock");
    });
    try {
      expect(judge(COMPLETE).valid).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });
});

describe("evaluateSubmission on a small form", () => {
  const question = (id: string, fields: object = {}) => ({
    type: "question",
    id,
    label: id,
    kind: "text",
    ...fields,
  });
  const page = (id: string, elements: unknown[], fields: object = {}) => ({
    id,
    title: id,
    role: "questions",
    elements,
    ...fields,
  });
  const when = (id: string, value: string) => ({
    op: "eq",
    left: { answer: id },
    right: value,
  });
  const small = (form: { steps: unknown[]; logic?: unknown[] }) =>
    ({ timeZone: "America/Barbados", locale: "en-GB", ...form }) as Parameters<
      typeof evaluateSubmission
    >[0];

  it("drops a hidden repeating page's answers, and never counts its entries", () => {
    const form = small({
      steps: [
        page("gate", [question("go")]),
        page(
          "people",
          [question("name", { required: { value: true, message: "Name" } })],
          {
            visible: false,
            repeat: { min: 1, max: 1, addLabel: "Another?" },
          },
        ),
      ],
      logic: [
        {
          id: "show",
          when: when("go", "yes"),
          actions: [{ type: "setVisible", targets: ["people"], value: true }],
        },
      ],
    });
    const answers = { gate: { go: "no" }, people: [{}, {}] };
    const hidden = judge(answers, form);
    expect(hidden.errors).toEqual({});
    expect(hidden.answers).toEqual({ gate: { go: "no" } });
    expect(judge({ ...answers, gate: { go: "yes" } }, form).errors).toEqual({
      people: {
        _step: ["Provide at most 1 entry"],
        instances: [{ name: ["Name"] }, { name: ["Name"] }],
      },
    });
  });

  it("adds logic's `error` messages: a question's after its rules', a page's under `_step` before its count", () => {
    const form = small({
      steps: [
        page("p1", [
          question("q", {
            validation: [
              { id: "long", type: "minLength", value: 3, message: "Too short" },
            ],
          }),
        ]),
        page("r", [question("item")], {
          repeat: { min: 2, addLabel: "Another?" },
        }),
      ],
      logic: [
        {
          id: "errors",
          when: when("q", "x"),
          actions: [
            { type: "error", target: "q", message: "Not x" },
            { type: "error", target: "p1", message: "Page one is wrong" },
            { type: "error", target: "r", message: "The list is wrong" },
          ],
        },
      ],
    });
    expect(judge({ p1: { q: "x" }, r: [{ item: "a" }] }, form).errors).toEqual({
      p1: { q: ["Too short", "Not x"], _step: ["Page one is wrong"] },
      r: {
        _step: ["The list is wrong", "Provide at least 2 entries"],
        instances: [{}],
      },
    });
  });

  it("fills a message's references to calculated values and option labels, as plain text", () => {
    const form = small({
      steps: [
        page("p1", [
          question("colour", {
            kind: "choice",
            options: [
              { id: "red", label: "Red", value: "red" },
              { id: "blue", label: "Blue", value: "blue" },
            ],
            config: { selection: "single", presentation: "radio" },
          }),
          question("count", {
            kind: "number",
            validation: [
              {
                id: "most",
                type: "maximum",
                value: { value: "limit" },
                message: [
                  "Choose at most ",
                  { value: "limit" },
                  " in ",
                  { answer: "colour", format: { type: "choice-label" } },
                ],
              },
            ],
          }),
        ]),
      ],
    });
    const limited = {
      ...form,
      calculated: [
        {
          id: "limit",
          valueType: "number",
          expression: {
            op: "lookup",
            args: [{ answer: "colour" }],
            entries: [{ key: "red", value: 2 }],
            fallback: 5,
          },
        },
      ],
    } as typeof form;
    expect(judge({ p1: { colour: "red", count: 3 } }, limited).errors).toEqual({
      p1: { count: ["Choose at most 2 in Red"] },
    });
  });

  it("judges an answer with `submit: false` but leaves it out; keeps a `hidden` question's", () => {
    const form = small({
      steps: [
        page("p1", [
          question("kept"),
          question("unsent", {
            submit: false,
            validation: [
              { id: "long", type: "minLength", value: 3, message: "Too short" },
            ],
          }),
          question("coordinates", { kind: "hidden" }),
        ]),
      ],
    });
    const answers = {
      p1: { kept: "a", unsent: "b", coordinates: "13.1,-59.6" },
    };
    const verdict = judge(answers, form);
    expect(verdict.errors).toEqual({ p1: { unsent: ["Too short"] } });
    expect(verdict.answers).toEqual({
      p1: { kept: "a", coordinates: "13.1,-59.6" },
    });
  });

  // Owner decision on #214: both bounds, worded as a page repeat's. An
  // unanswered question is `required`'s alone, and a hidden one isn't judged.
  it("counts a repeating question's answered items against its `min` and `max` (#214)", () => {
    const form = small({
      steps: [
        page("p1", [
          question("go"),
          question("phones", { repeat: { min: 2, max: 3 } }),
          question("needed", {
            repeat: { min: 2, max: 3 },
            required: { value: true, message: "Enter a number" },
          }),
        ]),
      ],
      logic: [
        {
          id: "hide",
          when: when("go", "no"),
          actions: [{ type: "setVisible", targets: ["phones"], value: false }],
        },
      ],
    });
    const errors = (phones: unknown, go = "yes") =>
      judge({ p1: { go, phones, needed: ["1", "2"] } }, form).errors;
    expect(errors(["1", "2", "3", "4"])).toEqual({
      p1: { phones: ["Provide at most 3 entries"] },
    });
    expect(errors(["1"])).toEqual({
      p1: { phones: ["Provide at least 2 entries"] },
    });
    // A blank item is dropped, so it doesn't count.
    expect(errors(["1", ""])).toEqual({
      p1: { phones: ["Provide at least 2 entries"] },
    });
    expect(errors(["1", "2"])).toEqual({});
    expect(errors(["1", "2", "3"])).toEqual({});
    expect(errors(undefined)).toEqual({});
    expect(errors(["1", "2", "3", "4"], "no")).toEqual({});
    expect(judge({ p1: { go: "yes" } }, form).errors).toEqual({
      p1: { needed: ["Enter a number"] },
    });
  });

  it("adds `submit: true` calculated values under `_calculated`, worked out from the answers, never the client's (#181)", () => {
    const number = { kind: "number" };
    const form = {
      ...small({
        steps: [
          page("fees", [question("base", number), question("unused", number)]),
          page("crew", [question("days", number), question("shown")], {
            key: "crew-key",
            repeat: { min: 0, addLabel: "Another?" },
          }),
        ],
        logic: [
          {
            id: "hide-days",
            scope: "crew",
            when: when("shown", "no"),
            actions: [{ type: "setVisible", targets: ["days"], value: false }],
          },
          {
            id: "hide-crew",
            when: { op: "eq", left: { answer: "base" }, right: 0 },
            actions: [{ type: "setVisible", targets: ["crew"], value: false }],
          },
        ],
      }),
      calculated: [
        // Unscoped, by key. 0.1 × 3 is 0.30000000000000004 in floats (#156).
        {
          id: "total",
          key: "total-fee",
          valueType: "number",
          submit: true,
          expression: { op: "multiply", args: [{ answer: "base" }, 3] },
        },
        // Missing, or invalid, so left out.
        {
          id: "unused-double",
          valueType: "number",
          submit: true,
          expression: { op: "multiply", args: [{ answer: "unused" }, 2] },
        },
        {
          id: "by-zero",
          valueType: "number",
          submit: true,
          expression: { op: "divide", args: [1, 0] },
        },
        // Not submitted.
        {
          id: "internal",
          valueType: "number",
          expression: 1,
        },
        // Per entry, under the page's key; missing where `days` is hidden.
        {
          id: "crew-fee",
          key: "fee",
          scope: "crew",
          valueType: "number",
          submit: true,
          expression: { op: "multiply", args: [{ answer: "days" }, 10] },
        },
        // Per entry, whatever is shown on it.
        {
          id: "flat",
          scope: "crew",
          valueType: "number",
          submit: true,
          expression: 5,
        },
      ],
    } as Parameters<typeof evaluateSubmission>[0];
    const verdict = judge(
      {
        fees: { base: 0.1 },
        "crew-key": [
          { days: 2, shown: "yes" },
          { days: 5, shown: "no" },
        ],
        _calculated: { "total-fee": 1000, internal: 7 },
      },
      form,
    );
    expect(verdict.answers).toEqual({
      fees: { base: 0.1 },
      "crew-key": [{ days: 2, shown: "yes" }, { shown: "no" }],
      _calculated: {
        "total-fee": 0.3,
        "crew-key": [{ fee: 20, flat: 5 }, { flat: 5 }],
      },
    });
    // A hidden repeating page's values go with its answers.
    expect(
      judge({ fees: { base: 0 }, "crew-key": [{ days: 2 }] }, form).answers,
    ).toEqual({ fees: { base: 0 }, _calculated: { "total-fee": 0 } });
    // Nothing worked out, nothing added.
    expect(judge({}, form).answers).toEqual({ "crew-key": [] });
  });

  it("submits nis.json's `stronger` without float noise (#156)", () => {
    const form = {
      ...small({
        steps: [page("income", [question("average", { kind: "number" })])],
      }),
      calculated: [
        {
          id: "stronger",
          valueType: "number",
          submit: true,
          expression: {
            op: "min",
            args: [
              { op: "multiply", args: [5360, 0.1725] },
              {
                op: "max",
                args: [
                  225,
                  {
                    op: "round",
                    args: [
                      { op: "multiply", args: [{ answer: "average" }, 0.15] },
                    ],
                    increment: 10,
                    ties: "towardPositiveInfinity",
                  },
                ],
              },
            ],
          },
        },
      ],
    } as Parameters<typeof evaluateSubmission>[0];
    expect(judge({ income: { average: 10000 } }, form).answers).toEqual({
      income: { average: 10000 },
      _calculated: { stronger: 924.6 },
    });
  });

  it('judges a page and a question with the id "constructor" as any other', () => {
    const required = { required: { value: true, message: "Answer it" } };
    const form = small({
      steps: [
        page("constructor", [question("name", required)]),
        page("people", [question("constructor", required)], {
          repeat: { min: 0, addLabel: "Another?" },
        }),
      ],
    });
    const verdict = judge({ people: [{}, { constructor: "Bo" }] }, form);
    // Typed, or TS reads `{}`'s own `constructor` against the other entry's.
    expect(verdict.errors).toEqual<SubmissionVerdict["errors"]>({
      constructor: { name: ["Answer it"] },
      people: { instances: [{ constructor: ["Answer it"] }, {}] },
    });
    expect(verdict.answers).toEqual<SubmissionVerdict["answers"]>({
      people: [{}, { constructor: "Bo" }],
    });
  });
});

it("imports nothing that needs Node or a browser, so the browser and the API run the same code (#115)", () => {
  const sources = readdirSync(__dirname).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".spec.ts"),
  );
  expect(sources).toContain("evaluate-submission.ts");
  for (const file of sources) {
    const code = readFileSync(path.join(__dirname, file), "utf8");
    for (const [, from] of code.matchAll(/from "([^"]+)"/g))
      expect(from).toMatch(
        /^(\.\/[\w-]+|@govtech-bb\/form-types|zod|libphonenumber-js\/max)$/,
      );
    expect(code).not.toMatch(
      /\b(process|Buffer|window|document|navigator|globalThis|self|location|localStorage|sessionStorage|indexedDB|crypto|performance)\.|\b(require|import|fetch|setTimeout|setInterval)\(|\b(XMLHttpRequest|WebSocket)\b/,
    );
  }
  const manifest = JSON.parse(
    readFileSync(path.join(__dirname, "../package.json"), "utf8"),
  );
  expect(Object.keys(manifest.dependencies)).toEqual([
    "@govtech-bb/form-types",
    "libphonenumber-js",
    "zod",
  ]);
});
