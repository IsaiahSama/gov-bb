// The legacy-ssb projection, moved out of tests/forms/formula-references.test.ts (#432). #40 deletes this file.
import { expect, test } from "vitest";
import { logicIssues } from "../../src/forms/formats/legacy-ssb/projection/capabilities";
import { finalizeLegacySsb } from "../../src/forms/formats/legacy-ssb/projection/finalize";

test("SSB reference validation does not mistake quoted formula text for a missing field", () => {
  const schema = finalizeLegacySsb(
    [
      {
        id: "start",
        stepId: "start-page",
        pageType: "questions",
        confirmation: false,
        blocks: [
          {
            type: "calculated-fields",
            id: "score",
            fields: [{ key: "score:total", name: "Score", type: "TEXT", value: "" }],
          },
          {
            type: "logic",
            id: "rule",
            logicalOperator: "AND",
            conditionals: [
              {
                id: "when",
                type: "SINGLE",
                field: "id",
                comparison: "IS_NOT_EMPTY",
              },
            ],
            actions: [
              {
                id: "then",
                type: "CALCULATE",
                calculate: {
                  field: "score:total",
                  operator: "FORMULA",
                  expression: '"{{removed-field}}" + {{formName}}',
                },
              },
            ],
          },
        ],
      },
    ],
    {},
    "Formula",
    "Formula",
  );

  expect(logicIssues(schema)).toEqual([]);
  const rule = schema.pages[0]!.blocks[1]!;

  if (rule.type !== "logic") throw Error("Missing fixture rule");
  rule.actions[0]!.calculate!.expression += " + {{removed-field}}";
  expect(logicIssues(schema)).toEqual([
    {
      code: "missing-reference",
      where: "rule",
      message: "Choose a field or block that still exists in this form.",
    },
  ]);
});
