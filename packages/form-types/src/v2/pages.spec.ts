import { v2 } from "../index";

const ok =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(true);
const bad =
  (schema: { safeParse: (value: unknown) => { success: boolean } }) =>
  (value: unknown) =>
    expect(schema.safeParse(value).success).toBe(false);

const question = (id: string) => ({
  id,
  type: "question" as const,
  kind: "text" as const,
  label: "A question",
});
const paragraph = (id: string, content = "Some text") => ({
  id,
  type: "content" as const,
  kind: "paragraph" as const,
  content,
});

// v1 repeatables from the recipes, mapped by the module's table.
describe("v2 pageRepeatSchema", () => {
  it.each<v2.PageRepeat>([
    // apply-for-hotel-licence floor-details
    {
      min: 1,
      max: 10,
      addLabel: "Do you need to add another floor?",
      itemLabel: "Floor",
    },
    // multiple-birth-benefit-application child-details
    { min: 2, max: 5, addLabel: "Do you need to add another child?" },
    // camp-director-application references: three entries, no add question.
    // No addAnotherLabel, so today's default.
    { min: 3, max: 3, addLabel: "Add another?" },
    // apply-for-swimming-pool-licence pool-details
    { min: 1, max: 5000, addLabel: "Do you need to add another pool?" },
    // No limit, as the canvas allows.
    { min: 1, addLabel: "Add another sound system", itemLabel: "Sound system" },
  ])("accepts %j", ok(v2.pageRepeatSchema));

  it.each([
    // The canvas's key: entries sit under the page's key (A2).
    { key: "sound-systems", min: 1, max: 5, addLabel: "Add another?" },
    // v1's names.
    {
      min: 1,
      max: 5,
      addAnotherLabel: "Add another location?",
      instanceLabel: "establishment address",
    },
    // The page is the first entry.
    { min: 0, max: 5, addLabel: "Add another?" },
    { min: 3, max: 2, addLabel: "Add another?" },
    { min: 1, max: 0, addLabel: "Add another?" },
    { min: 1.5, addLabel: "Add another?" },
    // Conversion writes today's default where v1 has none.
    { min: 1, max: 6 },
    { min: 1, addLabel: "" },
    { min: 1, addLabel: "Add another?", itemLabel: "" },
  ])("rejects %j", bad(v2.pageRepeatSchema));
});

describe("v2 pageSchema", () => {
  it.each<v2.Page>([
    // apply-for-hotel-licence floor-details, a repeating page.
    {
      id: "floor-details",
      role: "questions",
      title: "Floor details",
      repeat: {
        min: 1,
        max: 10,
        addLabel: "Do you need to add another floor?",
        itemLabel: "Floor",
      },
      elements: [question("floor-number"), question("floor-area")],
    },
    // A step with stepConditionalOn starts hidden.
    {
      id: "guardian-details",
      role: "questions",
      title: [
        "Tell us about ",
        { answer: "applicant-first-name", fallback: "you" },
      ],
      description: "We need this to contact you",
      visible: false,
      elements: [question("guardian-first-name")],
    },
    // A page key that differs from its id.
    {
      id: "applicant",
      key: "applicant-details",
      role: "questions",
      title: "Your details",
      navigation: { nextLabel: "Save and continue", backLabel: "Go back" },
      elements: [question("first-name")],
    },
    // The summer camp's content-only intro: its leading heading is the title.
    {
      id: "intro",
      role: "questions",
      title: "Tropical Trails and Tales Science Camp 2026",
      elements: [paragraph("ages", "Ages 12 to 15")],
    },
    // The review page conversion writes where the forms app adds one.
    {
      id: "check-your-answers",
      role: "review",
      title: "Check your answers",
      description:
        "Review all the information you have provided before submitting your application.",
      review: {
        questions: "preceding",
        emptyAnswers: "omit",
        changeLinks: true,
      },
      elements: [],
    },
    { id: "check-your-answers", role: "review", title: "Check", elements: [] },
    {
      id: "declaration",
      role: "declaration",
      title: "Declaration",
      elements: [
        paragraph("declaration-intro", "By submitting you confirm that:"),
        question("declaration-confirmation"),
      ],
    },
    // The exit survey's confirmation page. Its hideReferenceNumber is carried
    // over (owner decision on #86).
    {
      id: "submission-confirmation",
      role: "confirmation",
      title: "Thank you for your feedback",
      description: "Your feedback has been submitted successfully.",
      hideReferenceNumber: true,
      elements: [
        paragraph("feedback-helps", "It helps us understand what is working."),
      ],
    },
    {
      id: "result",
      role: "result",
      title: "Your estimate",
      elements: [paragraph("estimate", "Your pension is …")],
    },
  ])("accepts %j", ok(v2.pageSchema));

  it.each([
    // v1 and canvas shapes.
    { stepId: "applicant", role: "questions", title: "A", elements: [] },
    {
      id: "applicant",
      type: "page",
      role: "questions",
      title: "A",
      elements: [],
    },
    { id: "intro", role: "intro", title: "A", elements: [] },
    { id: "applicant", title: "A", elements: [] },
    { id: "applicant", role: "questions", elements: [] },
    { id: "applicant", role: "questions", title: "A" },
    // Ids and keys are kebab-case (#64).
    { id: "Check_Your_Answers", role: "review", title: "A", elements: [] },
    { id: "a", key: "a.b", role: "questions", title: "A", elements: [] },
    { id: "a", role: "questions", title: "A", elements: [question("A b")] },
    // #86's stand-in: a question needs its kind and label now (#84).
    {
      id: "a",
      role: "questions",
      title: "A",
      elements: [{ id: "a-question", type: "question" }],
    },
    // Only a questions page repeats or starts hidden.
    ...(["review", "declaration", "confirmation", "result"] as const).flatMap(
      (role) => [
        {
          id: "a",
          role,
          title: "A",
          repeat: { min: 1, addLabel: "Add another?" },
          elements: [],
        },
        { id: "a", role, title: "A", visible: false, elements: [] },
      ],
    ),
    // Review settings belong to a review page.
    {
      id: "a",
      role: "questions",
      title: "A",
      review: {
        questions: "preceding",
        emptyAnswers: "omit",
        changeLinks: true,
      },
      elements: [],
    },
    {
      id: "a",
      role: "review",
      title: "A",
      review: { questions: "all", emptyAnswers: "omit", changeLinks: true },
      elements: [],
    },
    {
      id: "a",
      role: "review",
      title: "A",
      review: { questions: "preceding", emptyAnswers: "omit" },
      elements: [],
    },
    {
      id: "a",
      role: "review",
      title: "A",
      review: { questions: "preceding", changeLinks: true },
      elements: [],
    },
    // Hiding the reference belongs to the confirmation page.
    {
      id: "a",
      role: "review",
      title: "A",
      hideReferenceNumber: true,
      elements: [],
    },
    // Only questions and declaration pages hold questions.
    ...(["review", "confirmation", "result"] as const).map((role) => ({
      id: "a",
      role,
      title: "A",
      elements: [question("b")],
    })),
    {
      id: "a",
      role: "questions",
      title: "A",
      navigation: { label: "Next" },
      elements: [],
    },
    {
      id: "a",
      role: "questions",
      title: "A",
      navigation: { nextLabel: "" },
      elements: [],
    },
    {
      id: "a",
      role: "questions",
      title: "A",
      navigation: { backLabel: "" },
      elements: [],
    },
  ])("rejects %j", bad(v2.pageSchema));
});

describe("v2 pagesSchema", () => {
  const pages = (roles: string) =>
    roles.split(" ").map((role, index) => ({
      id: `page-${index}`,
      role,
      title: "A page",
      elements: [],
    }));

  it.each<string>([
    // 54 recipes, and the 39 with a declaration once their review is written.
    "questions questions review declaration confirmation",
    // The 2 with only a confirmation (exit-survey), review written.
    "questions review confirmation",
    "questions result",
    "questions questions result",
  ])("accepts %s", (roles) => ok(v2.pagesSchema)(pages(roles)));

  it.each<string>([
    // The 39 and the 2 as v1 has them: the forms app adds the review today.
    "questions declaration confirmation",
    "questions confirmation",
    "review questions declaration confirmation",
    "questions review declaration confirmation questions",
    "questions review review declaration confirmation",
    "questions review declaration declaration confirmation",
    "questions review declaration confirmation confirmation",
    "questions review confirmation declaration",
    "questions declaration review confirmation",
    "questions review declaration",
    "questions review declaration confirmation result",
    "questions result review",
    "questions result result",
    "result",
  ])("rejects %s", (roles) => bad(v2.pagesSchema)(pages(roles)));

  it("rejects no pages", () => bad(v2.pagesSchema)([]));

  it("says how pages run", () => {
    expect(
      v2.pagesSchema.safeParse(pages("questions confirmation")).error?.issues,
    ).toMatchObject([{ message: expect.stringMatching(/^Pages run: /) }]);
  });

  it("starts with a visible page", () => {
    const [first, ...rest] = pages("questions questions review confirmation");
    const hidden = [{ ...first, visible: false }, ...rest];
    expect(v2.pagesSchema.safeParse(hidden).error?.issues).toMatchObject([
      { message: "The first page starts visible" },
    ]);
    const second = [...pages("questions"), ...hidden];
    ok(v2.pagesSchema)(second);
  });
});

// A repeating page's entries sit under its page key, so pages carry the keys
// #64 checks.
describe("v2 pages and keys", () => {
  const section = (id: string): v2.Page => ({
    id,
    role: "questions",
    title: "Section",
    repeat: { min: 1, max: 25, addLabel: "Add another?" },
    elements: [{ ...question(`${id}-date`), key: "date" }],
  });

  it("lets two repeating pages hold the same question key", () => {
    expect(
      v2.checkIdsAndKeys({
        steps: [section("section-b"), section("section-c")],
      }),
    ).toEqual([]);
  });

  it("keeps page keys unique across the form", () => {
    expect(
      v2.checkIdsAndKeys({
        steps: [
          section("section-b"),
          { ...section("section-c"), key: "section-b" },
        ],
      }),
    ).toEqual([
      {
        path: ["steps", 1],
        message: 'duplicate key "section-b" at form level',
      },
    ]);
  });
});
