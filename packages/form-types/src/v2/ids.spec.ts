import { z } from "zod";
import { v2 } from "../index";

type Element = { type: string; id: string; key?: string };

const question = (id: string, key?: string): Element => ({
  type: "question",
  id,
  key,
});
const page = (id: string, ...elements: Element[]) => ({ id, elements });
// What checkIdsAndKeys reports, without where: "locates each issue" checks
// the paths.
const check = (form: v2.FormIds) =>
  v2.checkIdsAndKeys(form).map(({ message }) => message);

describe("v2 idSchema and keySchema", () => {
  it("idSchema accepts a kebab-case id", () => {
    expect(v2.idSchema.safeParse("section-b-date").success).toBe(true);
  });

  // Every key the five recipes in #64 keep: today's step and field ids.
  it.each([
    "section-b",
    "date",
    "centre",
    "subtotal",
    "subject",
    "first-name",
    "last-name",
    "email",
    "parish",
    "telephone",
    "home-telephone",
    "national-id-number",
  ])("keySchema accepts today's id %s", (key) => {
    expect(v2.keySchema.safeParse(key).success).toBe(true);
  });

  // A key travels in payload paths split on ".", the forms app's composite
  // split on "_", and S3 upload keys split on "/". A step-qualified path such
  // as "applicant.email" is never an id or a key.
  it.each(["applicant.email", "first_name", "uploads/a", "Email", ""])(
    "both reject %j",
    (value) => {
      expect(v2.idSchema.safeParse(value).success).toBe(false);
      expect(v2.keySchema.safeParse(value).success).toBe(false);
    },
  );

  it("no v2 schema has a step-scoped reference property", () => {
    for (const schema of Object.values(v2).filter(
      (value) => value instanceof z.ZodType,
    ))
      expect(
        JSON.stringify(z.toJSONSchema(schema, { unrepresentable: "any" })),
      ).not.toMatch(/targetStepId|referenceStepId/);
  });
});

describe("v2 effectiveKey", () => {
  it("is the key when one is set", () => {
    expect(v2.effectiveKey({ id: "section-b-date", key: "date" })).toBe("date");
  });

  it("is the id otherwise", () => {
    expect(v2.effectiveKey({ id: "date" })).toBe("date");
  });

  it("is a component ref's effective id otherwise", () => {
    expect(v2.effectiveKey({ ref: "components/email" })).toBe("email");
    expect(v2.effectiveKey({ ref: "components/email", key: "work" })).toBe(
      "work",
    );
  });
});

describe("v2 effectiveId", () => {
  it("is a component ref's component name when it sets no id (#8)", () => {
    expect(v2.effectiveId({ ref: "components/first-name" })).toBe("first-name");
  });

  it("is the id a ref sets", () => {
    expect(
      v2.effectiveId({
        ref: "components/first-name",
        id: "emergency-contact-first-name",
      }),
    ).toBe("emergency-contact-first-name");
  });

  it("is any other element's id", () => {
    expect(v2.effectiveId({ id: "applicant" })).toBe("applicant");
  });
});

describe("v2 checkIdsAndKeys", () => {
  describe("duties-performed-exam-claim: one key in three repeating pages", () => {
    const section = (name: string, ...keys: string[]) =>
      page(name, ...keys.map((key) => question(`${name}-${key}`, key)));

    it("accepts the keys once each page's questions have their own ids", () => {
      expect(
        check({
          steps: [
            section("section-b", "date", "centre", "subtotal"),
            section("section-c", "date", "centre", "subject", "subtotal"),
            section("section-d", "date", "centre", "subject", "subtotal"),
          ],
        }),
      ).toEqual([]);
    });

    it("rejects today's ids, which repeat across the pages", () => {
      expect(
        check({
          steps: [
            page("section-b", question("date")),
            page("section-c", question("date")),
            page("section-d", question("date")),
          ],
        }),
      ).toEqual(['duplicate id "date"', 'duplicate id "date"']);
    });
  });

  // project-dawn-application, ydp-performing-arts-registration-2025-2026 and
  // youth-cultural-training-registration-2025: the applicant's and the
  // emergency contact's details share field ids on two plain pages.
  describe("one key on two plain pages", () => {
    const keys = [
      "first-name",
      "last-name",
      "email",
      "parish",
      "telephone",
      "home-telephone",
    ];

    it("accepts the keys under different ids", () => {
      expect(
        check({
          steps: [
            page("personal-information", ...keys.map((key) => question(key))),
            page(
              "emergency-contact",
              ...keys.map((key) => question(`emergency-contact-${key}`, key)),
            ),
          ],
        }),
      ).toEqual([]);
    });

    it("rejects the same ids", () => {
      expect(
        check({
          steps: [
            page("personal-information", question("first-name")),
            page("emergency-contact", question("first-name")),
          ],
        }),
      ).toEqual(['duplicate id "first-name"']);
    });
  });

  // national-id-application: two blocks both expand to national-id-number.
  it("accepts national-id-number as the key on two pages", () => {
    expect(
      check({
        steps: [
          page("identity", question("national-id-number")),
          page(
            "personal-details",
            question("personal-national-id-number", "national-id-number"),
          ),
        ],
      }),
    ).toEqual([]);
  });

  // 51 questions share their step's id, such as section-b-total.
  describe("a question named after its page", () => {
    it("rejects the shared id", () => {
      expect(
        check({
          steps: [page("section-b-total", question("section-b-total"))],
        }),
      ).toEqual(['duplicate id "section-b-total"']);
    });

    it("accepts it when the question takes a new id and keeps its key", () => {
      expect(
        check({
          steps: [
            page(
              "section-b-total",
              question("section-b-total-amount", "section-b-total"),
            ),
          ],
        }),
      ).toEqual([]);
    });
  });

  it("rejects one key twice on one page", () => {
    expect(
      check({
        steps: [
          page("applicant", question("email"), question("work-email", "email")),
        ],
      }),
    ).toEqual(['duplicate key "email" on page "applicant"']);
  });

  it("rejects one page key twice in the form", () => {
    expect(
      check({
        steps: [
          { id: "applicant", elements: [] },
          { id: "applicant-2", key: "applicant", elements: [] },
        ],
      }),
    ).toEqual(['duplicate key "applicant" at form level']);
  });

  it("gives content an id but no key", () => {
    expect(
      check({
        steps: [
          page(
            "applicant",
            { type: "content", id: "help" },
            question("help-2", "help"),
          ),
          page("contact", { type: "content", id: "help" }),
        ],
      }),
    ).toEqual(['duplicate id "help"']);
  });

  describe("calculated values", () => {
    it("share the id namespace", () => {
      expect(
        check({
          steps: [page("fees", question("fee"))],
          calculated: [{ id: "fee", key: "total" }],
        }),
      ).toEqual(['duplicate id "fee"']);
    });

    it("key into the repeating page their scope names", () => {
      expect(
        check({
          steps: [page("section-b", question("section-b-rate", "rate"))],
          calculated: [
            { id: "section-b-subtotal", key: "subtotal", scope: "section-b" },
            { id: "section-b-rate-2", key: "rate", scope: "section-b" },
          ],
        }),
      ).toEqual(['duplicate key "rate" on page "section-b"']);
    });

    it("key in beside page keys when they have no scope", () => {
      expect(
        check({
          steps: [page("fees", question("fee"))],
          calculated: [
            { id: "total", key: "subtotal" },
            { id: "grand-total", key: "fees" },
          ],
        }),
      ).toEqual(['duplicate key "fees" at form level']);
    });
  });

  // Pages as pageSchema parses them, with #84's elements.
  describe("elements", () => {
    const parsed = (id: string, ...elements: unknown[]) =>
      v2.pageSchema.parse({ id, role: "questions", title: "A page", elements });
    const ref = (name: string, rest: object = {}) => ({
      type: "question",
      ref: `components/${name}`,
      ...rest,
    });
    const paragraph = (id: string) => ({
      id,
      type: "content",
      kind: "paragraph",
      content: "Some text",
    });

    // 18 refs in 5 recipes, such as first-name from both blocks.
    it("counts a ref as a question named after its component", () => {
      expect(
        check({
          steps: [
            parsed("personal-information", ref("first-name")),
            parsed("emergency-contact", ref("first-name")),
          ],
        }),
      ).toEqual(['duplicate id "first-name"']);
    });

    it("accepts a ref that sets its id and keeps its key", () => {
      expect(
        check({
          steps: [
            parsed("personal-information", ref("first-name")),
            parsed(
              "emergency-contact",
              ref("first-name", {
                id: "emergency-contact-first-name",
                key: "first-name",
              }),
            ),
          ],
        }),
      ).toEqual([]);
    });

    it("keys a ref on its page", () => {
      expect(
        check({
          steps: [
            parsed(
              "contact",
              ref("email"),
              ref("email", { id: "work-email", key: "email" }),
            ),
          ],
        }),
      ).toEqual(['duplicate key "email" on page "contact"']);
    });

    it("leaves inline rich text in hints out", () => {
      expect(
        check({
          steps: [
            parsed(
              "applicant",
              {
                type: "question",
                id: "name",
                kind: "text",
                label: "Name",
                hint: ["Your ", { text: "full", marks: ["bold"] }, " name"],
              },
              {
                type: "question",
                id: "email",
                kind: "email",
                label: "Email",
                hint: [{ answer: "name", fallback: "you" }, { break: true }],
              },
            ),
          ],
        }),
      ).toEqual([]);
    });

    it("reads content blocks in hints, callouts and expandables, not list items", () => {
      expect(
        v2.checkIdsAndKeys({
          steps: [
            parsed(
              "applicant",
              {
                type: "question",
                id: "name",
                kind: "text",
                label: "Name",
                hint: [paragraph("help")],
              },
              {
                id: "more",
                type: "content",
                kind: "expandable",
                content: "More about this",
                config: {
                  blocks: [
                    paragraph("help"),
                    {
                      id: "warning",
                      type: "content",
                      kind: "callout",
                      content: "Take care",
                      config: { blocks: [paragraph("name")] },
                    },
                    {
                      id: "steps",
                      type: "content",
                      kind: "list",
                      content: "",
                      config: { items: [{ id: "name", content: "Your name" }] },
                    },
                  ],
                },
              },
            ),
          ],
        }),
      ).toEqual([
        {
          path: ["steps", 0, "elements", 1, "config", "blocks", 0],
          message: 'duplicate id "help"',
        },
        {
          path: [
            ...["steps", 0, "elements", 1, "config", "blocks", 1],
            ...["config", "blocks", 0],
          ],
          message: 'duplicate id "name"',
        },
      ]);
    });

    // A component's own hint needs the registry: the validator reads it (#90).
    it("reads content blocks in a ref's override hint", () => {
      expect(
        v2.checkIdsAndKeys({
          steps: [
            parsed(
              "applicant",
              ref("email", { overrides: { hint: [paragraph("help")] } }),
              ref("telephone", { overrides: { hint: [paragraph("help")] } }),
            ),
          ],
        }),
      ).toEqual([
        {
          path: ["steps", 0, "elements", 1, "overrides", "hint", 0],
          message: 'duplicate id "help"',
        },
      ]);
    });
  });

  it("locates each issue at what uses the id or key again", () => {
    expect(
      v2.checkIdsAndKeys({
        steps: [
          page("applicant", question("name")),
          page("contact", question("email"), question("work-email", "email")),
          page("name"),
        ],
        calculated: [{ id: "total", key: "contact" }],
      }),
    ).toEqual([
      {
        path: ["steps", 1, "elements", 1],
        message: 'duplicate key "email" on page "contact"',
      },
      { path: ["steps", 2], message: 'duplicate id "name"' },
      {
        path: ["calculated", 0],
        message: 'duplicate key "contact" at form level',
      },
    ]);
  });
});
