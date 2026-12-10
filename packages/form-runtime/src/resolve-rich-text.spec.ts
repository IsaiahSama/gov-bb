import { POLYCLINIC_CONTACTS, type v2 } from "@govtech-bb/form-types";
import {
  Missing,
  type RichTextContext,
  type Segment,
  parseAnswer,
  polyclinicContactItems,
  resolveRichText,
  segmentsToHtml,
  segmentsToText,
} from "./index";

const question = (id: string, kind: string, fields = {}) =>
  ({ type: "question", id, label: id, kind, ...fields }) as v2.Question;

const choice = (
  id: string,
  selection: "single" | "multiple",
  options: [string, unknown][],
) =>
  question(id, "choice", {
    // An id unlike its value, so a lookup by id can't pass for one by value.
    options: options.map(([value, label]) => ({
      id: `option-${value}`,
      label,
      value,
    })),
    config: {
      selection,
      presentation: selection === "single" ? "radio" : "checkboxes",
    },
  });

const QUESTIONS = new Map(
  [
    question("name", "text"),
    question("fee", "number"),
    question("dob", "date"),
    question("agreed", "boolean"),
    question("children", "number", { repeat: { min: 1 } }),
    question("documents", "file"),
    choice("parish", "single", [
      ["st-michael", "St Michael"],
      ["christ-church", [{ text: "Christ Church", marks: ["bold"] }]],
    ]),
    choice("contact", "multiple", [
      ["email", "Email"],
      ["sms", "Text message"],
    ]),
  ].map((q) => [q.id, q]),
);
const ask = (id: string) => QUESTIONS.get(id) as v2.Question;

// Raw answers are parsed by their question's kind, as the runtime does (#106).
const resolve = (
  richText: unknown,
  raw: Record<string, unknown> = {},
  fields: Partial<RichTextContext> = {},
) =>
  resolveRichText(richText as v2.RichText, {
    answer: (id) => parseAnswer(ask(id), raw[id]),
    value: () => Missing,
    question: ask,
    today: "2026-10-04",
    ...fields,
  });

// One reference, as plain text.
const show = (
  reference: object,
  raw?: Record<string, unknown>,
  fields?: Partial<RichTextContext>,
) => segmentsToText(resolve([reference], raw, fields));

describe("resolveRichText", () => {
  it("keeps strings, marked text and line breaks", () => {
    expect(resolve("Plain")).toEqual([{ text: "Plain" }]);
    expect(
      resolve(["Hello ", { text: "there", marks: ["bold"] }, { break: true }]),
    ).toEqual([
      { text: "Hello " },
      { text: "there", marks: ["bold"] },
      { break: true },
    ]);
  });

  it("fills a reference, keeping its marks", () => {
    expect(
      resolve(["Hello ", { answer: "name", marks: ["bold"] }], { name: "Ann" }),
    ).toEqual([{ text: "Hello " }, { text: "Ann", marks: ["bold"] }]);
    expect(show({ value: "total" }, {}, { value: () => 42 })).toBe("42");
  });

  it("shows a value as stored when it has no format", () => {
    const raw = {
      name: "Ann",
      fee: 2015,
      dob: "2026-03-05",
      agreed: true,
      parish: "st-michael",
    };
    expect(show({ answer: "name" }, raw)).toBe("Ann");
    expect(show({ answer: "fee" }, raw)).toBe("2015");
    expect(show({ answer: "dob" }, raw)).toBe("2026-03-05");
    expect(show({ answer: "agreed" }, raw)).toBe("true");
    expect(show({ answer: "parish" }, raw)).toBe("st-michael");
  });

  it("shows each item of a list, formatted, and a file by its name", () => {
    const raw = {
      children: ["1", "2"],
      documents: [
        { name: "birth.pdf", size: 10 },
        { name: "id.png", size: 20 },
      ],
    };
    const digits = { type: "number", fractionDigits: 2 };
    expect(show({ answer: "children", format: digits }, raw)).toBe(
      "1.00, 2.00",
    );
    expect(show({ answer: "documents" }, raw)).toBe("birth.pdf, id.png");
  });

  it("shows the fallback for an Invalid answer", () => {
    expect(show({ answer: "fee", fallback: "unknown" }, { fee: "1e3" })).toBe(
      "unknown",
    );
  });
});

describe.each([
  ["number", "fee", { type: "number" }, 1234.5, "1,234.5"],
  ["currency", "fee", { type: "currency", currency: "BBD" }, 50, "$50.00"],
  [
    "date",
    "dob",
    { type: "date", style: "long" },
    "2026-03-05",
    "5 March 2026",
  ],
  [
    "choice-label",
    "parish",
    { type: "choice-label" },
    "st-michael",
    "St Michael",
  ],
  ["boolean-label", "agreed", { type: "boolean-label" }, true, "Yes"],
])("the %s format", (_, id, format, raw, shown) => {
  it("shows the answer formatted", () => {
    expect(show({ answer: id, format }, { [id]: raw })).toBe(shown);
  });

  it("shows the fallback, with the reference's marks, for a Missing answer", () => {
    expect(
      resolve([{ answer: id, format, fallback: "not given", marks: ["bold"] }]),
    ).toEqual([{ text: "not given", marks: ["bold"] }]);
  });

  it("shows nothing for a Missing answer with no fallback", () => {
    expect(resolve(["Before", { answer: id, format }, "after"])).toEqual([
      { text: "Before" },
      { text: "after" },
    ]);
  });
});

describe("the number format", () => {
  const number = (format: object, fields?: Partial<RichTextContext>) =>
    show(
      { answer: "fee", format: { type: "number", ...format } },
      { fee: 1234.5 },
      fields,
    );

  it("shows fractionDigits digits", () => {
    expect(number({ fractionDigits: 2 })).toBe("1,234.50");
    expect(number({ fractionDigits: 0 })).toBe("1,235");
  });

  it("reads in the form's locale", () => {
    expect(number({}, { locale: "de-DE" })).toBe("1.234,5");
  });
});

// Ported from packages/expressions/src/operations/currency.spec.ts.
describe("the currency format", () => {
  const money = (
    currency: unknown,
    amount = 50,
    fields?: Partial<RichTextContext>,
    fractionDigits?: number,
  ) =>
    show(
      { answer: "fee", format: { type: "currency", currency, fractionDigits } },
      { fee: amount },
      fields,
    );

  it("formats a number with the given currency code", () => {
    expect(money("BBD")).toBe("$50.00");
  });

  it("defaults to BBD when no code given", () => {
    expect(money(undefined, 100)).toBe("$100.00");
  });

  // #1826: a blank code made Intl.NumberFormat throw.
  it.each(["", "   ", undefined])(
    "falls back to BBD for the code %j",
    (code) => {
      expect(money(code)).toBe(money("BBD"));
    },
  );

  it.each(["US", "USDD", "12", "$5"])(
    "falls back to BBD for a malformed code %j",
    (code) => {
      expect(money(code)).toBe(money("BBD"));
    },
  );

  it("still formats a valid non-BBD code", () => {
    expect(money("USD")).toBe("US$50.00");
    expect(money("USD")).not.toBe(money("BBD"));
  });

  it("shows fractionDigits digits", () => {
    expect(money("BBD", 1234.5, {}, 0)).toBe("$1,235");
  });

  it("reads in en-BB whatever the form's locale, so BBD shows as $", () => {
    expect(money("BBD", 50, { locale: "en-GB" })).toBe("$50.00");
  });
});

describe("the date format", () => {
  const date = (style?: string, fields?: Partial<RichTextContext>) =>
    show(
      { answer: "dob", format: { type: "date", style } },
      { dob: "2026-03-05" },
      fields,
    );

  it.each([
    ["short", "05/03/2026"],
    ["medium", "5 Mar 2026"],
    ["long", "5 March 2026"],
    ["full", "Thursday, 5 March 2026"],
    [undefined, "05/03/2026"],
  ])("shows the %s style", (style, shown) => {
    expect(date(style)).toBe(shown);
  });

  it("reads in the form's locale", () => {
    expect(date("long", { locale: "en-US" })).toBe("March 5, 2026");
  });

  it("shows a date answer as its own day in any time zone", () => {
    expect(date("long", { timeZone: "Pacific/Kiritimati" })).toBe(
      "5 March 2026",
    );
    expect(date("long", { timeZone: "Pacific/Pago_Pago" })).toBe(
      "5 March 2026",
    );
  });

  it("shows a moment as its day in the form's time zone, America/Barbados by default", () => {
    // 23:30 on 8 December in Barbados.
    const submittedAt = "2026-12-09T03:30:00.000Z";
    const at = {
      context: "submittedAt",
      format: { type: "date", style: "long" },
    };
    expect(show(at, {}, { submittedAt })).toBe("8 December 2026");
    expect(show(at, {}, { submittedAt, timeZone: "Europe/London" })).toBe(
      "9 December 2026",
    );
  });

  it.each(["", "garbage"])(
    "shows the fallback for a submittedAt Date can't read, %j",
    (submittedAt) => {
      const fallback = "today";
      const date = { type: "date", style: "long" };
      expect(
        show(
          { context: "submittedAt", format: date, fallback },
          {},
          { submittedAt },
        ),
      ).toBe("today");
      expect(
        show({ context: "submittedAt", fallback }, {}, { submittedAt }),
      ).toBe("today");
    },
  );
});

describe("the choice-label format", () => {
  const label = { type: "choice-label" };

  it("shows a single choice's option label, as plain text", () => {
    expect(
      show({ answer: "parish", format: label }, { parish: "christ-church" }),
    ).toBe("Christ Church");
  });

  it("shows each label of a multiple choice", () => {
    expect(
      show({ answer: "contact", format: label }, { contact: ["sms", "email"] }),
    ).toBe("Text message, Email");
  });

  it.each([
    ["no option holds the answer", "parish", "nope"],
    ["the question is not a choice", "name", "Ann"],
  ])("throws when %s", (_, id, answer) => {
    expect(() =>
      show({ answer: id, format: label }, {}, { answer: () => answer }),
    ).toThrow(`"${id}" has no option "${answer}"`);
  });
});

describe("the boolean-label format", () => {
  const yesNo = (value: boolean, format = {}) =>
    show(
      { answer: "agreed", format: { type: "boolean-label", ...format } },
      { agreed: value },
    );

  it("shows Yes or No by default", () => {
    expect(yesNo(true)).toBe("Yes");
    expect(yesNo(false)).toBe("No");
  });

  it("shows trueLabel or falseLabel", () => {
    const labels = { trueLabel: "Agreed", falseLabel: "Declined" };
    expect(yesNo(true, labels)).toBe("Agreed");
    expect(yesNo(false, labels)).toBe("Declined");
  });
});

// F4: the contexts confirmation copy reads (form-types' v2/rich-text.ts).
describe("contexts", () => {
  it("shows today, pinned or in the form's time zone", () => {
    const today = { context: "today", format: { type: "date", style: "long" } };
    expect(show(today)).toBe("4 October 2026");
    expect(show({ context: "today" }, {}, { today: undefined })).toMatch(
      /^\d{4}-\d{2}-\d{2}$/,
    );
  });

  it("shows the submission reference once submitted, else the fallback", () => {
    const reference = { context: "submissionReference", fallback: "pending" };
    expect(show(reference, {}, { submissionReference: "ABC-123" })).toBe(
      "ABC-123",
    );
    expect(show(reference)).toBe("pending");
  });

  it("shows the polyclinic, bold, or today's fallback, bold", () => {
    const polyclinic = [
      "Contact ",
      {
        context: "polyclinic",
        marks: ["bold"],
        fallback: "your local polyclinic",
      },
    ];
    expect(
      resolve(polyclinic, {}, { polyclinic: "Eunice Gibson Polyclinic" }),
    ).toEqual([
      { text: "Contact " },
      { text: "Eunice Gibson Polyclinic", marks: ["bold"] },
    ]);
    expect(resolve(polyclinic)).toEqual([
      { text: "Contact " },
      { text: "your local polyclinic", marks: ["bold"] },
    ]);
  });

  it.each([
    ["https://dev.alpha.gov.bb//", "https://dev.alpha.gov.bb/business/permits"],
    ["", "https://alpha.gov.bb/business/permits"],
    [undefined, "https://alpha.gov.bb/business/permits"],
  ])(
    "links the landing site's origin %j, trimmed, plus the path",
    (landingUrl, link) => {
      const text = [
        {
          link: { context: "landingUrl", path: "/business/permits" },
          content: "permits",
        },
      ];
      expect(resolve(text, {}, { landingUrl })).toEqual([
        { link, content: [{ text: "permits" }] },
      ]);
    },
  );
});

describe("links", () => {
  it("fills the references in a link's text", () => {
    const text = [
      {
        link: "mailto:ehd@health.gov.bb",
        content: ["Email ", { answer: "name" }],
      },
    ];
    expect(resolve(text, { name: "Ann" })).toEqual([
      {
        link: "mailto:ehd@health.gov.bb",
        content: [{ text: "Email " }, { text: "Ann", marks: undefined }],
      },
    ]);
  });

  it.each([
    ["javascript:alert(1)", {}],
    ["JAVASCRIPT:alert(1)", {}],
    ["data:text/html,<script>alert(1)</script>", {}],
    ["vbscript:msgbox(1)", {}],
    [
      { context: "landingUrl", path: "/x" },
      { landingUrl: "javascript:alert(1)//" },
    ],
  ])("shows a link to %j as its text alone", (link, fields) => {
    expect(resolve([{ link, content: "click" }], {}, fields)).toEqual([
      { text: "click" },
    ]);
  });
});

describe("segmentsToHtml and segmentsToText", () => {
  const segments: Segment[] = [
    { text: "All ", marks: ["bold", "italic"] },
    { text: "marks", marks: ["underline", "strikethrough", "code"] },
    { break: true },
    {
      link: 'https://example.com/?a=1&b="x"',
      content: [{ text: "a " }, { text: "link", marks: ["bold"] }],
    },
  ];

  it("writes marks, breaks and links as HTML, escaping the href", () => {
    expect(segmentsToHtml(segments)).toBe(
      "<strong><em>All </em></strong><u><s><code>marks</code></s></u><br>" +
        '<a href="https://example.com/?a=1&amp;b=&quot;x&quot;">a <strong>link</strong></a>',
    );
  });

  it("writes plain text: a break is a newline, a link its text", () => {
    expect(segmentsToText(segments)).toBe("All marks\na link");
  });

  // An answer can never add markup, links or markdown (#114).
  it("shows an answer holding HTML or markdown as literal text in both", () => {
    const hostile =
      `<script>alert("x")</script> <a href="https://evil.example">click</a> ` +
      `& 'quoted' **bold** [link](https://evil.example) <b>`;
    const resolved = resolve(["Name: ", { answer: "name", marks: ["bold"] }], {
      name: hostile,
    });
    expect(segmentsToText(resolved)).toBe(`Name: ${hostile}`);
    expect(segmentsToHtml(resolved)).toBe(
      "Name: <strong>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; " +
        "&lt;a href=&quot;https://evil.example&quot;&gt;click&lt;/a&gt; " +
        "&amp; &#39;quoted&#39; **bold** [link](https://evil.example) &lt;b&gt;</strong>",
    );
  });

  it("escapes the definition's own text and fallbacks too", () => {
    const resolved = resolve([
      { text: "<i>&</i>" },
      { answer: "name", fallback: "<none>" },
    ]);
    expect(segmentsToHtml(resolved)).toBe(
      "&lt;i&gt;&amp;&lt;/i&gt;&lt;none&gt;",
    );
  });
});

// Built once for the email and the confirmation page (#67, #78).
describe("polyclinicContactItems", () => {
  const routed = POLYCLINIC_CONTACTS["Maurice Byer Polyclinic"] as string;

  it("gives the routed line as text and links", () => {
    expect(polyclinicContactItems(routed)).toEqual([
      [
        "Maurice Byer Polyclinic - ",
        { link: "tel:+12465363214", content: "(246) 536-3214" },
        ", ",
        {
          link: "mailto:MBPC.apps@health.gov.bb",
          content: "MBPC.apps@health.gov.bb",
        },
      ],
    ]);
  });

  it("gives every polyclinic's line, in name order, with none routed", () => {
    for (const contact of [undefined, ""]) {
      const items = polyclinicContactItems(contact);
      expect(items).toHaveLength(Object.keys(POLYCLINIC_CONTACTS).length);
      expect(items.map((item) => resolve(item)[0])).toEqual(
        Object.keys(POLYCLINIC_CONTACTS).map((name) => ({
          text: `${name} - `,
        })),
      );
    }
  });

  it("renders as v1's markdown did, every link kept", () => {
    expect(segmentsToHtml(resolve(polyclinicContactItems(routed)[0]))).toBe(
      'Maurice Byer Polyclinic - <a href="tel:+12465363214">(246) 536-3214</a>, ' +
        '<a href="mailto:MBPC.apps@health.gov.bb">MBPC.apps@health.gov.bb</a>',
    );
  });
});
