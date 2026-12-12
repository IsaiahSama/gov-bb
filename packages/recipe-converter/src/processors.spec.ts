import { type ServiceContractRecipe } from "@govtech-bb/form-types";
import { SCHOOL_EMAILS, SCHOOL_EMAIL_FALLBACK } from "@govtech-bb/registry";
import {
  convertProcessors,
  convertRecipe,
  InvalidConversionError,
  type IdMapEntry,
} from "./index";

// What a conversion's id map holds for the questions these processors read.
// `details` asks a question of its own id, which is renamed (#64).
const ids: IdMapEntry[] = [
  ["details", "first-name"],
  ["details", "last-name"],
  ["details", "email"],
  ["details", "phone"],
  ["details", "details", "details-question"],
  ["school", "child-school"],
  ["place", "coordinates"],
  ["place", "parish"],
].map(([stepId, fieldId, id]) => ({
  stepId: stepId!,
  fieldId,
  id: id ?? fieldId!,
  key: fieldId!,
}));

const converted = (rest: Partial<ServiceContractRecipe>) =>
  convertProcessors(
    { formId: "f", title: "F", steps: [], ...rest } as ServiceContractRecipe,
    ids,
  );

const email = (config: object) => ({ type: "email", config }) as never;

const webhook = (config: object = {}, mapping: object = {}) =>
  ({
    type: "webhook",
    config: {
      mapping: {
        programmeCode: "FOOD_LICENCE",
        applicant: {
          name: ["details.first-name", "details.last-name"],
          email: "details.email",
          phone: "details.phone",
        },
        ...mapping,
      },
      ...config,
    },
  }) as never;

const ROUTING = {
  coordinatesField: "place.coordinates",
  parishField: "place.parish",
};

describe("convertProcessors", () => {
  it("converts each email recipient v1 has, with its subject and label", () => {
    expect(
      converted({
        processors: [
          email({
            recipientField: "details.email",
            subject: "We got it",
            label: "Applicant Email",
          }),
          email({ recipientField: "config.mdaEmail" }),
          email({ recipientField: "contactDetails.email" }),
          email({ recipientField: "licensing@health.gov.bb" }),
          email({ recipientField: "details.details" }),
          email({
            recipientField: {
              schoolEmail: { var: "values.school.child-school" },
            },
          }),
        ],
      }),
    ).toEqual([
      {
        type: "email",
        config: {
          recipient: { answer: "email" },
          subject: "We got it",
          label: "Applicant Email",
        },
      },
      { type: "email", config: { recipient: { context: "departmentEmail" } } },
      { type: "email", config: { recipient: { contact: "email" } } },
      { type: "email", config: { recipient: "licensing@health.gov.bb" } },
      { type: "email", config: { recipient: { answer: "details-question" } } },
      {
        type: "email",
        config: {
          // A missing school is "" here and "undefined" in v1: no school,
          // so both send to the fallback.
          recipient: {
            op: "lookup",
            args: [{ op: "coalesce", args: [{ answer: "child-school" }, ""] }],
            entries: Object.entries(SCHOOL_EMAILS).map(([key, value]) => ({
              key,
              value,
            })),
            fallback: SCHOOL_EMAIL_FALLBACK,
          },
        },
      },
    ]);
  });

  // Owner decision on #9: each receipt goes to the email the form asks, or
  // is dropped where it asks none. Only that form's receipt path moves.
  it.each([
    [
      "community-elder-care-programme-application",
      "recipient-details.email",
      [["address-and-contact", "email", "email"]],
      [{ answer: "email" }],
    ],
    [
      "request-assistance-transportation-disabilities",
      "applicant-details.applicant-email",
      [
        ["next-of-kin-contact-information", "email", "kin-email"],
        ["applicant-contact-information", "email", "email"],
      ],
      [{ answer: "email" }],
    ],
    [
      "bssee-form-b-defer-examination",
      "parent-guardian-information.guardian-email",
      [],
      [],
    ],
  ])(
    "applies #9's receipt fix to %s",
    (formId, from, questions, recipients) => {
      const map = [...questions, ["details", "email", "details-email"]].map(
        ([stepId, fieldId, id]) => ({ stepId, fieldId, id, key: fieldId }),
      ) as IdMapEntry[];
      const convert = (recipientField: string, id = formId) =>
        convertProcessors(
          {
            formId: id,
            title: "F",
            steps: [],
            processors: [
              email({ recipientField, subject: "Received" }),
              email({ recipientField: "config.mdaEmail" }),
            ],
          } as never,
          map,
        );
      expect(convert(from)).toEqual([
        ...recipients.map((recipient) => ({
          type: "email",
          config: { recipient, subject: "Received" },
        })),
        {
          type: "email",
          config: { recipient: { context: "departmentEmail" } },
        },
      ]);
      // Another receipt path on the form, and the path on another form, as
      // any other.
      expect(convert("details.email")[0]).toEqual({
        type: "email",
        config: { recipient: { answer: "details-email" }, subject: "Received" },
      });
      expect(() => convert(from, "f")).toThrow("path naming no question");
      // Once the path names a question, the receipt goes there, as v1
      // sends it.
      const [stepId, fieldId] = from.split(".");
      map.push({
        stepId,
        fieldId,
        id: "v1-receipt",
        key: fieldId,
      } as IdMapEntry);
      expect(convert(from)[0]).toEqual({
        type: "email",
        config: { recipient: { answer: "v1-receipt" }, subject: "Received" },
      });
    },
  );

  it("converts a mapped webhook to the CAMS connector, with the form's catchment routing", () => {
    expect(
      converted({
        catchmentRouting: ROUTING,
        processors: [
          webhook(
            {
              method: "POST",
              signatureHeader: "X-Webhook-Signature",
              timeoutMs: 10_000,
              // v1 ignores these on a mapped webhook.
              url: "https://example.invalid/cases",
              endpoint: { env: "CASES" },
              auth: { scheme: "none" },
              secret: "not-a-real-secret",
            },
            {
              mdaCode: "MOH",
              programmeShortCode: "FBL",
              applicant: {
                name: "details.details",
                email: "details.email",
                phone: "details.phone",
              },
              excludeSteps: ["declaration"],
              groupByStep: true,
            },
          ),
        ],
      }),
    ).toEqual([
      {
        type: "cams",
        config: {
          programmeCode: "FOOD_LICENCE",
          mdaCode: "MOH",
          programmeShortCode: "FBL",
          applicant: {
            name: ["details-question"],
            email: "email",
            phone: "phone",
          },
          excludeSteps: ["declaration"],
          groupByStep: true,
          catchmentRouting: { coordinates: "coordinates", parish: "parish" },
        },
      },
    ]);
  });

  it("leaves out v1's empty defaults", () => {
    expect(
      converted({
        processors: [webhook({}, { excludeSteps: [], groupByStep: false })],
      }),
    ).toEqual([
      {
        type: "cams",
        config: {
          programmeCode: "FOOD_LICENCE",
          applicant: {
            name: ["first-name", "last-name"],
            email: "email",
            phone: "phone",
          },
        },
      },
    ]);
  });

  describe("refuses what v1 does differently, or v2 can't hold, at its path", () => {
    it.each<[string, Partial<ServiceContractRecipe>, string, Path]>([
      [
        "a key on a processor",
        { processors: [{ ...(email({}) as object), foo: 1 } as never] },
        "foo",
        ["processors", 0, "foo"],
      ],
      [
        "an email option nothing converts",
        {
          processors: [email({ recipientField: "details.email", cc: "x" })],
        },
        "cc",
        ["processors", 0, "config", "cc"],
      ],
      [
        "a json-logic subject",
        {
          processors: [
            email({
              recipientField: "details.email",
              subject: { cat: ["Hi ", { var: "values.details.email" }] },
            }),
          ],
        },
        "json-logic subject",
        ["processors", 0, "config", "subject"],
      ],
      [
        "a json-logic recipient that isn't the school lookup",
        {
          processors: [
            email({ recipientField: { var: "values.details.email" } }),
          ],
        },
        "json-logic recipient",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "a school lookup with more to it",
        {
          processors: [
            email({
              recipientField: {
                schoolEmail: { var: "values.school.child-school" },
                if: [],
              },
            }),
          ],
        },
        "json-logic recipient",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "a school lookup naming no question",
        {
          processors: [
            email({
              recipientField: { schoolEmail: { var: "values.details.school" } },
            }),
          ],
        },
        "path naming no question",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "the catchment's inbox",
        { processors: [email({ recipientField: "catchment.mdaEmail" })] },
        "catchment.mdaEmail",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "a contact detail that isn't the email",
        { processors: [email({ recipientField: "contactDetails.phone" })] },
        "contactDetails.phone",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "a field on another step, which v1 reads as nothing",
        { processors: [email({ recipientField: "school.email" })] },
        "path naming no question",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "a path of three segments",
        { processors: [email({ recipientField: "details.email.x" })] },
        "path naming no question",
        ["processors", 0, "config", "recipientField"],
      ],
      [
        "a generic webhook",
        {
          processors: [
            {
              type: "webhook",
              config: { url: "https://example.invalid/hook" },
            } as never,
          ],
        },
        "webhook without a mapping",
        ["processors", 0, "type"],
      ],
      ...(["payment", "opencrvs", "spreadsheet"] as const).map(
        (type): [string, Partial<ServiceContractRecipe>, string, Path] => [
          `a ${type} processor`,
          { processors: [{ type, config: {} } as never] },
          `${type} processor`,
          ["processors", 0, "type"],
        ],
      ),
      ...(
        [
          ["method", "PUT"],
          ["signatureHeader", "X-Sig"],
          ["timeoutMs", 5_000],
        ] as const
      ).map(
        ([key, value]): [
          string,
          Partial<ServiceContractRecipe>,
          string,
          Path,
        ] => [
          `a mapped webhook's ${key} other than v1's default`,
          { processors: [webhook({ [key]: value })] },
          `${key} other than v1's default`,
          ["processors", 0, "config", key],
        ],
      ),
      [
        "a mapped webhook's custom headers, which v1 sends",
        { processors: [webhook({ headers: { "X-Source": "forms" } })] },
        "headers",
        ["processors", 0, "config", "headers"],
      ],
      [
        "a mapping key nothing converts",
        { processors: [webhook({}, { caseType: "x" })] },
        "caseType",
        ["processors", 0, "config", "mapping", "caseType"],
      ],
      [
        "an applicant key nothing converts",
        {
          processors: [
            webhook(
              {},
              {
                applicant: {
                  name: ["details.first-name"],
                  email: "details.email",
                  phone: "details.phone",
                  nid: "details.nid",
                },
              },
            ),
          ],
        },
        "nid",
        ["processors", 0, "config", "mapping", "applicant", "nid"],
      ],
      [
        "an applicant name part naming no question",
        {
          processors: [
            webhook(
              {},
              {
                applicant: {
                  name: ["details.first-name", "details.surname"],
                  email: "details.email",
                  phone: "details.phone",
                },
              },
            ),
          ],
        },
        "path naming no question",
        ["processors", 0, "config", "mapping", "applicant", "name", 1],
      ],
      [
        "an applicant phone naming no question",
        {
          processors: [
            webhook(
              {},
              {
                applicant: {
                  name: "details.first-name",
                  email: "details.email",
                  phone: "place.phone",
                },
              },
            ),
          ],
        },
        "path naming no question",
        ["processors", 0, "config", "mapping", "applicant", "phone"],
      ],
      [
        "catchment routing with no mapped webhook",
        {
          catchmentRouting: ROUTING,
          processors: [email({ recipientField: "config.mdaEmail" })],
        },
        "catchmentRouting without a mapped webhook",
        ["catchmentRouting"],
      ],
      [
        "a catchment routing key nothing converts",
        {
          catchmentRouting: { ...ROUTING, fallback: "x" } as never,
          processors: [webhook()],
        },
        "fallback",
        ["catchmentRouting", "fallback"],
      ],
      [
        "catchment routing naming no question",
        {
          catchmentRouting: { ...ROUTING, parishField: "details.parish" },
          processors: [webhook()],
        },
        "path naming no question",
        ["catchmentRouting", "parishField"],
      ],
    ])("%s", (_, rest, construct, path) => {
      expect(() => converted(rest)).toThrow(
        expect.objectContaining({
          name: "UnsupportedConstructError",
          construct,
          path,
        }),
      );
    });
  });
});

type Path = (string | number)[];

describe("convertRecipe with processors", () => {
  const recipe = (processors: unknown[]) =>
    ({
      formId: "apply-for-a-thing",
      title: "Apply for a thing",
      steps: [
        {
          stepId: "details",
          title: "Your details",
          elements: [
            {
              ref: "components/generic-email",
              overrides: { fieldId: "email", label: "Email" },
            },
          ],
        },
        { stepId: "submission-confirmation", title: "Sent", elements: [] },
      ],
      processors,
    }) as ServiceContractRecipe;

  it("writes the converted processors into the definition", () => {
    const { definition } = convertRecipe(
      recipe([
        email({ recipientField: "details.email" }),
        email({ recipientField: "config.mdaEmail" }),
      ]),
    );
    expect(definition.processors).toEqual([
      { type: "email", config: { recipient: { answer: "email" } } },
      { type: "email", config: { recipient: { context: "departmentEmail" } } },
    ]);
  });

  it("refuses a fixed recipient that isn't one address, which v2 can't send to", () => {
    expect(() =>
      convertRecipe(
        recipe([email({ recipientField: "a@health.gov.bb, b@health.gov.bb" })]),
      ),
    ).toThrow(InvalidConversionError);
  });

  it("refuses a second mapped webhook, which would post a second case", () => {
    const cams = {
      type: "webhook",
      config: {
        mapping: {
          programmeCode: "A",
          applicant: {
            name: "details.email",
            email: "details.email",
            phone: "details.email",
          },
        },
      },
    };
    expect(() => convertRecipe(recipe([cams]))).not.toThrow();
    expect(() => convertRecipe(recipe([cams, cams]))).toThrow(
      InvalidConversionError,
    );
  });
});
