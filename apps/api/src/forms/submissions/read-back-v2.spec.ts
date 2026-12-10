import type { PlacedForm } from "@govtech-bb/form-runtime";
import { buildSubmissionSectionsV2 } from "@govtech-bb/submission-summary";
import { submitV2 } from "@/forms/form-definitions/__fixtures__/v2-submission";
import { readBackV2 } from "./read-back-v2";
import type { SubmissionValues } from "./submissions.types";

const question = (id: string, fields: object = {}) => ({
  type: "question",
  id,
  label: `Label ${id}`,
  kind: "text",
  ...fields,
});
const yesNo = (id: string, fields: object = {}) =>
  question(id, {
    kind: "choice",
    options: ["yes", "no"].map((value) => ({ id: value, label: value, value })),
    config: { selection: "single", presentation: "radio" },
    ...fields,
  });
const selected = (q: string, option: string) => ({
  op: "selected",
  question: q,
  option,
});
const show = (id: string, when: unknown, ...targets: string[]) => ({
  id,
  when,
  actions: [{ type: "setVisible", targets, value: true }],
});

const definition = {
  schemaVersion: 2,
  id: "read-back",
  title: "Read back",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    {
      id: "about",
      role: "questions",
      title: "About",
      elements: [
        // Judged on submit, never stored.
        yesNo("confirm-detail", { submit: false }),
        question("detail", { visible: false }),
        yesNo("more"),
        question("extra", { visible: false }),
        question("today-label"),
      ],
    },
    {
      id: "items",
      role: "questions",
      title: "Item",
      repeat: { min: 1, addLabel: "Add another?" },
      elements: [yesNo("has-note"), question("note", { visible: false })],
    },
    { id: "check-your-answers", role: "review", title: "Check", elements: [] },
  ],
  logic: [
    show("show-detail", selected("confirm-detail", "yes"), "detail"),
    show("show-extra", selected("more", "yes"), "extra"),
    {
      id: "show-note",
      scope: "items",
      when: selected("has-note", "yes"),
      actions: [{ type: "setVisible", targets: ["note"], value: true }],
    },
    {
      id: "title-new-year",
      when: { op: "eq", left: { context: "today" }, right: "2026-01-01" },
      actions: [{ type: "setTitle", target: "about", value: "New year's day" }],
    },
    {
      id: "label-today",
      when: true,
      actions: [
        {
          type: "setLabel",
          target: "today-label",
          value: ["Name on ", { value: "asked" }],
        },
      ],
    },
  ],
  calculated: [
    { id: "asked", valueType: "string", expression: { context: "today" } },
  ],
} as unknown as PlacedForm;

const store = (values: SubmissionValues) =>
  submitV2(definition, values, { referenceCode: "REF" });

const rows = (submission: Parameters<typeof readBackV2>[1]) =>
  buildSubmissionSectionsV2(readBackV2(definition, submission)).map(
    ({ title, fields }) => [title, fields.map(({ fieldId }) => fieldId)],
  );

afterEach(() => vi.useRealTimers());

describe("readBackV2", () => {
  const answers = {
    about: {
      "confirm-detail": "yes",
      detail: "Shown on submit",
      more: "no",
      extra: "Hidden on submit",
      "today-label": "x",
    },
    items: [
      { "has-note": "yes", note: "First" },
      { "has-note": "no", note: "Hidden in this entry" },
    ],
  };

  it("lists what the audit trail recorded as shown", async () => {
    const submission = await store(answers);
    // The answer that showed `detail` was never stored.
    expect(submission.values.about).not.toHaveProperty("confirm-detail");

    expect(rows(submission)).toEqual([
      ["About", ["detail", "more", "today-label"]],
      ["Item (1)", ["has-note", "note"]],
      ["Item (2)", ["has-note"]],
    ]);
  });

  it("follows the trail even where the stored answers would decide otherwise", async () => {
    const submission = await store(answers);
    const about = submission.values.about as Record<string, unknown>;
    about.extra = "Not shown on submit";
    (submission.values.items as Record<string, unknown>[])[1].note = "Nor this";

    expect(rows(submission)).toEqual([
      ["About", ["detail", "more", "today-label"]],
      ["Item (1)", ["has-note", "note"]],
      ["Item (2)", ["has-note"]],
    ]);
  });

  it("leaves out a page the trail recorded as hidden", async () => {
    const submission = await store(answers);
    submission.meta.activeStepIds = ["check-your-answers"];

    expect(rows(submission)).toEqual([]);
  });

  // `runV2` pins `today` to the day it stores, in the form's time zone.
  it("reads `today` as the day it was submitted, not the day it is read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    // 2 January, 01:00 UTC: still 1 January in Barbados.
    vi.setSystemTime(new Date("2026-01-02T01:00:00.000Z"));
    const submission = await store(answers);
    vi.setSystemTime(new Date("2026-03-15T12:00:00.000Z"));

    const { logic, context } = readBackV2(definition, {
      ...submission,
      resolvedCatchment: {
        polyclinic: "Maurice Byer Polyclinic",
      } as never,
    });

    // A rule and a calculated value reading the clock see the day it was
    // submitted.
    const [about] = buildSubmissionSectionsV2({ definition, logic, context });
    expect(about?.title).toBe("New year's day");
    expect(about?.fields.at(-1)?.label).toBe("Name on 2026-01-01");
    expect(context).toMatchObject({
      today: "2026-01-01",
      submittedAt: "2026-01-02T01:00:00.000Z",
      submissionReference: "REF",
      polyclinic: "Maurice Byer Polyclinic",
    });
  });
});
