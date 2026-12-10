import type { v2 } from "@govtech-bb/form-types";
import { answerText, readAnswer, writeAnswer } from "./answers";
import type { SubmissionValues } from "./submissions.types";

const VALUES = {
  "about-you": { email: "ada@example.bb", phones: ["421-1234", " ", "230"] },
  children: [{ name: "Ada" }, { name: "Grace" }],
} as SubmissionValues;

// A v2 form whose keys differ from its ids, so a read by id alone fails.
const FORM: v2.CamsForm = {
  steps: [
    {
      id: "about-you-page",
      key: "about-you",
      elements: [
        { id: "intro", type: "content" },
        { id: "your-email", key: "email", type: "question" },
      ],
    },
    {
      id: "child-page",
      key: "children",
      repeat: { min: 1, addLabel: "Add another child?" },
      elements: [{ id: "child-name", key: "name", type: "question" }],
    },
  ],
};

const at = (
  answer: string,
  scope?: "form" | "current",
  entry?: { page: string; index: number },
) => ({ reference: { answer, scope }, form: FORM, entry });

describe("readAnswer", () => {
  describe("a v1 path", () => {
    it("reads a stepId.fieldId path", () => {
      expect(readAnswer(VALUES, "about-you.email")).toBe("ada@example.bb");
    });

    it("is undefined for a missing answer, step or field", () => {
      expect(readAnswer(VALUES, "about-you.missing")).toBeUndefined();
      expect(readAnswer(VALUES, "no-such-step.email")).toBeUndefined();
      expect(readAnswer(VALUES, "about-you")).toBeUndefined();
    });

    // v1 readers never read into a repeating step by "stepId.fieldId"; the
    // email processor relies on it to fail such a recipient as unresolved.
    it("is undefined for stepId.fieldId on a repeating step", () => {
      expect(readAnswer(VALUES, "children.name")).toBeUndefined();
      expect(readAnswer(VALUES, "children.0")).toBeUndefined();
    });

    // v1's payment walk read a longer path to its end, lists included.
    it("walks a longer path into a repeat entry or a list answer", () => {
      expect(readAnswer(VALUES, "children.1.name")).toBe("Grace");
      expect(readAnswer(VALUES, "children.2.name")).toBeUndefined();
      expect(readAnswer(VALUES, "about-you.phones.0")).toBe("421-1234");
      expect(readAnswer(VALUES, "about-you.email.0")).toBeUndefined();
    });
  });

  describe("a v2 answer reference", () => {
    it("reads the answer under its page key and question key", () => {
      expect(readAnswer(VALUES, at("your-email"))).toBe("ada@example.bb");
      expect(readAnswer(VALUES, at("your-email", "form"))).toBe(
        "ada@example.bb",
      );
    });

    // A ref with no id takes its component's name (#8, #53).
    it("reads a component ref with no id by its component's name", () => {
      const form: v2.CamsForm = {
        steps: [
          {
            id: "contact",
            elements: [{ type: "question", ref: "components/email" }],
          },
        ],
      };
      const values = { contact: { email: "ada@example.bb" } };
      expect(readAnswer(values, { reference: { answer: "email" }, form })).toBe(
        "ada@example.bb",
      );
    });

    it("is undefined for an unanswered question or an unknown id", () => {
      expect(readAnswer({}, at("your-email"))).toBeUndefined();
      expect(readAnswer(VALUES, at("no-such-question"))).toBeUndefined();
    });

    it("reads the current entry of a repeat", () => {
      const entry = { page: "child-page", index: 1 };
      expect(readAnswer(VALUES, at("child-name", undefined, entry))).toBe(
        "Grace",
      );
      expect(readAnswer(VALUES, at("child-name", "current", entry))).toBe(
        "Grace",
      );
    });

    // Nothing reads one entry of a repeat from outside it (#68).
    it("is undefined for a repeat's answer read from outside its entry", () => {
      expect(readAnswer(VALUES, at("child-name"))).toBeUndefined();
      expect(
        readAnswer(
          VALUES,
          at("child-name", undefined, { page: "other-page", index: 0 }),
        ),
      ).toBeUndefined();
      expect(
        readAnswer(
          VALUES,
          at("child-name", "form", { page: "child-page", index: 0 }),
        ),
      ).toBeUndefined();
    });
  });
});

describe("writeAnswer", () => {
  it("sets a v1 path's answer without mutating the input", () => {
    const out = writeAnswer(VALUES, "about-you.email", "new@example.bb");

    expect(out["about-you"]).toEqual({
      email: "new@example.bb",
      phones: ["421-1234", " ", "230"],
    });
    expect(VALUES["about-you"]).toMatchObject({ email: "ada@example.bb" });
  });

  it("creates the step when it is absent, and replaces a repeat's list as v1 does", () => {
    expect(writeAnswer({}, "a.b", 1)).toEqual({ a: { b: 1 } });
    expect(writeAnswer(VALUES, "children.name", "x").children).toEqual({
      name: "x",
    });
  });

  it("leaves the values unchanged when the path names no field", () => {
    expect(writeAnswer(VALUES, "about-you", "x")).toBe(VALUES);
    expect(writeAnswer(VALUES, at("no-such-question"), "x")).toBe(VALUES);
  });

  it("sets a v2 reference's answer", () => {
    expect(writeAnswer({}, at("your-email"), "e")).toEqual({
      "about-you": { email: "e" },
    });
  });

  // Nothing writes inside a repeat yet: the catchment fill writes a step's
  // own field.
  it("refuses a v2 reference on a repeating page and a longer v1 path", () => {
    const entry = { page: "child-page", index: 1 };
    expect(() =>
      writeAnswer(VALUES, at("child-name", undefined, entry), "x"),
    ).toThrow(/"child-name" is not a page's own answer/);
    expect(() => writeAnswer(VALUES, at("child-name"), "x")).toThrow();
    expect(() => writeAnswer(VALUES, "children.0.name", "x")).toThrow(
      /"children.0.name" is not a page's own answer/,
    );
  });
});

describe("answerText", () => {
  it("trims a string, null when blank or not text", () => {
    expect(answerText("  ada@example.bb ")).toBe("ada@example.bb");
    expect(answerText("   ")).toBeNull();
    expect(answerText(undefined)).toBeNull();
    expect(answerText(42)).toBeNull();
  });

  // CAMS joins a multi-value answer (#2317) rather than losing it.
  it("joins a list's non-blank text entries with a comma", () => {
    expect(answerText(readAnswer(VALUES, "about-you.phones"))).toBe(
      "421-1234, 230",
    );
    expect(answerText(["", " ", 3])).toBeNull();
  });
});
