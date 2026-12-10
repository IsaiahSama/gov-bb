import * as fs from "node:fs";
import * as path from "node:path";
import {
  buildMappedCasePayload,
  readPath,
  isTestProgrammeCode,
  programmeCodeFromProcessors,
  smokeAllowedProcessors,
  sendsToCams,
} from "./webhook-mapping";
import {
  v2,
  type ServiceContract,
  type WebhookMapping,
} from "@govtech-bb/form-types";
import { v2Definition } from "@/forms/form-definitions/__fixtures__/v2-definition";
import {
  WORKED_EXAMPLE_ANSWERS,
  submitV1,
  submitV2,
  v1Recipe,
} from "@/forms/form-definitions/__fixtures__/v2-submission";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { readBackV2 } from "../read-back-v2";
import { readAnswer } from "../answers";
import { referencePrefixFromProcessors } from "../reference-code";
import type { SubmissionValues } from "../submissions.types";

const VALUES: SubmissionValues = {
  "child-details": {
    "child-first-name": "Ada",
    "child-last-name": "Lovelace",
    "child-dob": "2015-01-01",
  },
  "contact-details": {
    "parent-email": "parent@example.bb",
    "parent-mobile-phone": "421-1234",
  },
  "your-interest": { motivation: "Robots" },
  declaration: { "declaration-confirmed": "confirmed" },
};

const MAPPING: WebhookMapping = {
  programmeCode: "SCIENCE2026",
  applicant: {
    name: ["child-details.child-first-name", "child-details.child-last-name"],
    email: "contact-details.parent-email",
    phone: "contact-details.parent-mobile-phone",
  },
  excludeSteps: ["declaration"],
  groupByStep: false,
};

describe("webhook-mapping", () => {
  describe("readPath", () => {
    it("reads a stepId.fieldId path, trimming, null when absent/blank", () => {
      expect(readPath(VALUES, "contact-details.parent-email")).toBe(
        "parent@example.bb",
      );
      expect(readPath(VALUES, "contact-details.missing")).toBeNull();
      expect(readPath(VALUES, "no-dot")).toBeNull();
    });

    it("returns null for a missing step or a repeatable (array) step", () => {
      expect(readPath(VALUES, "no-such-step.field")).toBeNull();
      expect(readPath({ rep: [{ a: "1" }] } as never, "rep.a")).toBeNull();
    });

    // v1 read nothing at a path with more than one "." (#51 keeps it).
    it("returns null for a path with more than one dot", () => {
      expect(readPath({ rep: [{ a: "1" }] } as never, "rep.0.a")).toBeNull();
      expect(
        readPath({ s: { f: { sub: "x" } } } as never, "s.f.sub"),
      ).toBeNull();
    });

    // A fieldArray answer is a string array (#2317). An applicant path is also
    // dropped from form_data, so returning null here would lose the answer
    // outright — the food business licence's "add another telephone number"
    // field is exactly that shape.
    it("joins a fieldArray answer, null when every entry is blank", () => {
      const values = {
        "about-you": { "your-telephone": ["421-1234", "  ", "230-9876"] },
        blank: { "your-telephone": ["", "  "] },
      } as unknown as SubmissionValues;
      expect(readPath(values, "about-you.your-telephone")).toBe(
        "421-1234, 230-9876",
      );
      expect(readPath(values, "blank.your-telephone")).toBeNull();
    });
  });

  describe("buildMappedCasePayload — variants", () => {
    it("accepts a single-string name path", () => {
      const p = buildMappedCasePayload({
        mapping: {
          programmeCode: "X",
          applicant: {
            name: "child-details.child-first-name",
            email: "contact-details.parent-email",
            phone: "contact-details.parent-mobile-phone",
          },
          excludeSteps: [],
          groupByStep: false,
        },
        values: VALUES,
        referenceCode: "X-1",
        submittedAt: "2026-06-18T09:00:00.000Z",
      });
      expect(p.applicant.name).toBe("Ada");
    });

    it("passes repeatable (array) steps through under their stepId", () => {
      const p = buildMappedCasePayload({
        mapping: MAPPING,
        values: {
          ...VALUES,
          "collection-persons": [{ "collection-person-first-name": "Bob" }],
        },
        referenceCode: "X-2",
        submittedAt: "2026-06-18T09:00:00.000Z",
      });
      expect(p.form_data["collection-persons"]).toEqual([
        { "collection-person-first-name": "Bob" },
      ]);
    });
  });

  describe("buildMappedCasePayload", () => {
    const payload = buildMappedCasePayload({
      mapping: MAPPING,
      values: VALUES,
      referenceCode: "SCIENCE2026-2606-Y5RPJEP",
      submittedAt: "2026-06-18T09:00:00.000Z",
    });

    it("uses the submission referenceCode as the code (not a minted one)", () => {
      expect(payload.code).toBe("SCIENCE2026-2606-Y5RPJEP");
      expect(payload.programme_code).toBe("SCIENCE2026");
      expect(payload.submitted_at).toBe("2026-06-18T09:00:00.000Z");
    });

    it("joins the name paths and reads email/phone from config", () => {
      expect(payload.applicant).toEqual({
        name: "Ada Lovelace",
        email: "parent@example.bb",
        phone: "421-1234",
      });
    });

    it("flattens form_data: excludes process steps + the mapped applicant fields", () => {
      // content fields hoisted...
      expect(payload.form_data).toMatchObject({
        "child-dob": "2015-01-01",
        motivation: "Robots",
      });
      // excluded step dropped...
      expect(payload.form_data).not.toHaveProperty("declaration-confirmed");
      // applicant fields already surfaced under `applicant` are dropped...
      expect(payload.form_data).not.toHaveProperty("child-first-name");
      expect(payload.form_data).not.toHaveProperty("parent-email");
      expect(payload.form_data).not.toHaveProperty("parent-mobile-phone");
    });
  });

  describe("buildMappedCasePayload — groupByStep", () => {
    const payload = buildMappedCasePayload({
      mapping: { ...MAPPING, groupByStep: true },
      values: {
        ...VALUES,
        "collection-persons": [{ "collection-person-first-name": "Bob" }],
      },
      referenceCode: "SCIENCE2026-2606-Y5RPJEP",
      submittedAt: "2026-06-18T09:00:00.000Z",
    });

    it("nests content fields under their step id instead of hoisting", () => {
      expect(payload.form_data).toMatchObject({
        "child-details": { "child-dob": "2015-01-01" },
        "your-interest": { motivation: "Robots" },
      });
      // not hoisted to the top level
      expect(payload.form_data).not.toHaveProperty("child-dob");
      expect(payload.form_data).not.toHaveProperty("motivation");
    });

    it("still drops excluded steps and applicant fields, omitting empty groups", () => {
      expect(payload.form_data).not.toHaveProperty("declaration");
      // contact-details only held applicant email/phone → group is empty → omitted
      expect(payload.form_data).not.toHaveProperty("contact-details");
      // applicant name fields removed from their step group
      expect(payload.form_data["child-details"]).not.toHaveProperty(
        "child-first-name",
      );
    });

    it("passes repeatable steps through under their stepId unchanged", () => {
      expect(payload.form_data["collection-persons"]).toEqual([
        { "collection-person-first-name": "Bob" },
      ]);
    });
  });

  describe("a v2 submission's calculated values (#181)", () => {
    const calculated = { total: 15, crew: [{ fee: 20 }, {}] };
    const values = { ...VALUES, _calculated: calculated } as SubmissionValues;

    it.each([false, true])(
      "keeps `_calculated` under its key in form_data, never hoisted (groupByStep %s)",
      (groupByStep) => {
        const { form_data } = buildMappedCasePayload({
          mapping: { ...MAPPING, groupByStep },
          values,
          referenceCode: "SCIENCE2026-2606-Y5RPJEP",
          submittedAt: "2026-06-18T09:00:00.000Z",
        });
        expect(form_data._calculated).toEqual(calculated);
        expect(form_data).not.toHaveProperty("total");
      },
    );

    it("reads `_calculated.<key>` as a path", () => {
      expect(readAnswer(values, "_calculated.total")).toBe(15);
    });
  });

  describe("buildMappedCasePayload — option value→label resolution (#842)", () => {
    const OPTION_VALUES: SubmissionValues = {
      "child-details": { parish: "christ-church", "child-dob": "2015-01-01" },
      "your-interest": { topics: ["robotics", "space"] },
      "collection-persons": [{ relationship: "guardian" }],
    };

    const OPTION_MAPPING: WebhookMapping = {
      programmeCode: "X",
      applicant: { name: "a.b", email: "a.c", phone: "a.d" },
      excludeSteps: [],
      groupByStep: false,
    };

    const CONTRACT = {
      steps: [
        {
          stepId: "child-details",
          elements: [
            {
              fieldId: "parish",
              htmlType: "radio",
              options: [
                { label: "Christ Church", value: "christ-church" },
                { label: "St. Michael", value: "st-michael" },
              ],
            },
            { fieldId: "child-dob", htmlType: "date" },
          ],
        },
        {
          stepId: "your-interest",
          elements: [
            {
              fieldId: "topics",
              htmlType: "checkbox",
              options: [
                { label: "Robotics", value: "robotics" },
                { label: "Space", value: "space" },
              ],
            },
          ],
        },
        {
          stepId: "collection-persons",
          elements: [
            {
              fieldId: "relationship",
              htmlType: "radio",
              options: [
                { label: "Parent", value: "parent" },
                { label: "Guardian", value: "guardian" },
              ],
            },
          ],
        },
      ],
    } as unknown as ServiceContract;

    it("resolves option value-slugs to display labels when a contract is given", () => {
      const p = buildMappedCasePayload({
        mapping: OPTION_MAPPING,
        values: OPTION_VALUES,
        referenceCode: "R",
        submittedAt: "2026-07-28T00:00:00Z",
        contract: CONTRACT,
      });
      // radio → label; checkbox → array of labels; non-option field stays raw
      expect(p.form_data).toMatchObject({
        parish: "Christ Church",
        topics: ["Robotics", "Space"],
        "child-dob": "2015-01-01",
      });
      // repeatable step instances resolve too
      expect(p.form_data["collection-persons"]).toEqual([
        { relationship: "Guardian" },
      ]);
    });

    it("passes raw value-slugs through when no contract is given (back-compat)", () => {
      const p = buildMappedCasePayload({
        mapping: OPTION_MAPPING,
        values: OPTION_VALUES,
        referenceCode: "R",
        submittedAt: "2026-07-28T00:00:00Z",
      });
      expect(p.form_data).toMatchObject({
        parish: "christ-church",
        topics: ["robotics", "space"],
      });
      expect(p.form_data["collection-persons"]).toEqual([
        { relationship: "guardian" },
      ]);
    });
  });

  describe("buildMappedCasePayload — programmeCodeOverride", () => {
    it("uses programmeCodeOverride when provided", () => {
      const payload = buildMappedCasePayload({
        mapping: {
          programmeCode: "STATIC",
          applicant: { name: "a.b", email: "a.c", phone: "a.d" },
          excludeSteps: [],
          groupByStep: false,
        },
        values: {},
        referenceCode: "R",
        submittedAt: "2026-07-28T00:00:00Z",
        programmeCodeOverride: "TEMP_RESTAURANT_PERMIT_WINSTON_SCOTT",
      });
      expect(payload.programme_code).toBe(
        "TEMP_RESTAURANT_PERMIT_WINSTON_SCOTT",
      );
    });

    it("falls back to the static programmeCode when no override", () => {
      const payload = buildMappedCasePayload({
        mapping: {
          programmeCode: "STATIC",
          applicant: { name: "a.b", email: "a.c", phone: "a.d" },
          excludeSteps: [],
          groupByStep: false,
        },
        values: {},
        referenceCode: "R",
        submittedAt: "2026-07-28T00:00:00Z",
      });
      expect(payload.programme_code).toBe("STATIC");
    });
  });

  // The CMS renders raw form_data keys, so a reviewer sees "CHILD DOB" and a
  // date exploded into DAY / YEAR / MONTH while the MDA email for the same
  // submission reads cleanly. Send the email's sections alongside form_data.
  describe("labelled sections (#2587)", () => {
    const SECTION_CONTRACT = {
      formId: "science-camp",
      title: "Science Camp",
      version: "1.2.0",
      steps: [
        {
          stepId: "child-details",
          title: "About the child",
          elements: [
            {
              fieldId: "child-first-name",
              label: "Child's first name",
              htmlType: "text",
            },
            { fieldId: "child-dob", label: "Date of birth", htmlType: "date" },
            {
              fieldId: "consent-form",
              label: "Signed consent form",
              htmlType: "file",
            },
          ],
        },
        {
          stepId: "your-interest",
          title: "Why you are applying",
          elements: [
            {
              fieldId: "motivation",
              label: "Why do you want to take part?",
              htmlType: "text",
            },
            {
              fieldId: "bursary",
              label: "Do you need a bursary?",
              htmlType: "text",
            },
          ],
        },
      ],
    } as unknown as ServiceContract;

    const SECTION_VALUES = {
      "child-details": {
        "child-first-name": "Ada",
        "child-dob": { day: "5", month: "6", year: "2015" },
        "consent-form": [{ key: "uploads/abc", name: "consent.pdf" }],
      },
      "your-interest": { motivation: "Robots", bursary: "Yes" },
    } as unknown as SubmissionValues;

    const VISIBILITY = {
      activeStepIds: ["child-details", "your-interest"],
      hiddenStepIds: [],
      activeFieldIds: {},
      hiddenFieldIds: {},
    };

    const build = (over: Record<string, unknown> = {}) =>
      buildMappedCasePayload({
        mapping: MAPPING,
        values: SECTION_VALUES,
        referenceCode: "R",
        submittedAt: "2026-06-18T09:00:00.000Z",
        contract: SECTION_CONTRACT,
        visibility: VISIBILITY,
        ...over,
      });

    it("names the form whose contract rendered the sections", () => {
      expect(build().form_id).toBe("science-camp");
    });

    // Recipe versioning was retired by ADR 0097 (#1196): the served contract
    // carries no version, so a form_version key would be permanently absent.
    // Asserted here so nobody re-adds a field the CMS could never rely on.
    it("sends no form_version — recipes are versionless", () => {
      expect(build()).not.toHaveProperty("form_version");
    });

    it("sends each step's questions in contract order, with their labels", () => {
      const p = build();
      expect(p.sections?.map((s) => [s.stepId, s.title])).toEqual([
        ["child-details", "About the child"],
        ["your-interest", "Why you are applying"],
      ]);
      expect(p.sections?.[1].fields).toEqual([
        {
          fieldId: "motivation",
          label: "Why do you want to take part?",
          value: "Robots",
        },
        { fieldId: "bursary", label: "Do you need a bursary?", value: "Yes" },
      ]);
    });

    it("formats a date instead of shipping day/month/year parts", () => {
      const dob = build().sections?.[0].fields.find(
        (f) => f.fieldId === "child-dob",
      );
      expect(dob?.value).toBe("5 June 2015");
    });

    it("keeps file answers as nodes so the CMS can still link and thumbnail them", () => {
      const file = build().sections?.[0].fields.find(
        (f) => f.fieldId === "consent-form",
      );
      expect(file?.value).toEqual([
        { key: "uploads/abc", name: "consent.pdf" },
      ]);
    });

    it("leaves out a question the applicant never saw", () => {
      const p = build({
        visibility: {
          ...VISIBILITY,
          hiddenFieldIds: { "your-interest": ["bursary"] },
        },
      });
      expect(p.sections?.[1].fields.map((f) => f.fieldId)).toEqual([
        "motivation",
      ]);
    });

    it("leaves form_data exactly as it was — sections are additive", () => {
      expect(build().form_data).toEqual(
        buildMappedCasePayload({
          mapping: MAPPING,
          values: SECTION_VALUES,
          referenceCode: "R",
          submittedAt: "2026-06-18T09:00:00.000Z",
          contract: SECTION_CONTRACT,
        }).form_data,
      );
    });

    it("omits sections for a submission with no audit trail", () => {
      expect(build({ visibility: undefined }).sections).toBeUndefined();
    });

    // `mapping.excludeSteps` is the recipe's statement of which steps are
    // process-only, and every mapped recipe lists `declaration` — a checkbox
    // the applicant does tick, so it renders to a real row rather than
    // dropping out empty the way `check-your-answers` does. It has always
    // governed `form_data`; sections honour the same list, so adding this
    // block cannot put a step in front of the CMS that the recipe kept out.
    it("drops a step the mapping excludes from sections, not only form_data", () => {
      const payload = build({
        contract: {
          ...SECTION_CONTRACT,
          steps: [
            ...SECTION_CONTRACT.steps,
            {
              stepId: "declaration",
              title: "Declaration",
              elements: [
                {
                  fieldId: "declaration-confirmed",
                  label: "I confirm the information given is true",
                  htmlType: "checkbox",
                },
              ],
            },
          ],
        } as unknown as ServiceContract,
        values: {
          ...SECTION_VALUES,
          declaration: { "declaration-confirmed": "I confirm" },
        } as unknown as SubmissionValues,
        visibility: {
          ...VISIBILITY,
          activeStepIds: [...VISIBILITY.activeStepIds, "declaration"],
        },
      });

      expect(payload.sections?.map((s) => s.stepId)).toEqual([
        "child-details",
        "your-interest",
      ]);
      expect(payload.form_data).not.toHaveProperty("declaration");
    });
  });

  describe("isTestProgrammeCode (#3533)", () => {
    it("matches the reserved E2E_ prefix", () => {
      expect(isTestProgrammeCode("E2E_MAINTENANCE_CHECK")).toBe(true);
      expect(isTestProgrammeCode("E2E_PUBLISH_CHECK")).toBe(true);
    });

    it("does not match real MDA programme codes or missing codes", () => {
      expect(isTestProgrammeCode("BYAC")).toBe(false);
      expect(isTestProgrammeCode("FOOD_BUSINESS_LICENCE")).toBe(false);
      expect(isTestProgrammeCode("")).toBe(false);
      expect(isTestProgrammeCode(undefined)).toBe(false);
    });
  });

  describe("smokeAllowedProcessors (#3533)", () => {
    it("keeps only a webhook on a test programme code, dropping all else", () => {
      const testWebhook = {
        type: "webhook",
        config: { mapping: { programmeCode: "E2E_X" } },
      };
      const kept = smokeAllowedProcessors([
        { type: "email", config: {} },
        { type: "payment", config: {} },
        { type: "webhook", config: { mapping: { programmeCode: "BYAC" } } },
        { type: "webhook", config: { url: "https://hook" } }, // no mapping
        testWebhook,
      ]);
      expect(kept).toEqual([testWebhook]);
    });

    it("returns nothing when no webhook targets a test programme", () => {
      expect(
        smokeAllowedProcessors([
          { type: "email", config: {} },
          { type: "webhook", config: { mapping: { programmeCode: "BYAC" } } },
        ]),
      ).toEqual([]);
    });

    it("classifies the override (the sent code) over the static mapping when given", () => {
      const webhooks = [
        { type: "webhook", config: { mapping: { programmeCode: "E2E_X" } } },
        { type: "webhook", config: { mapping: { programmeCode: "ENV_REAL" } } },
      ];
      // A real composed override → every mapped webhook is dropped, even the E2E one.
      expect(
        smokeAllowedProcessors(webhooks, "ENV_REAL_BRANFORD_TAITT"),
      ).toEqual([]);
      // A test composed override → all kept.
      expect(smokeAllowedProcessors(webhooks, "E2E_X_BRANFORD_TAITT")).toEqual(
        webhooks,
      );
      // A webhook with no mapping is a generic POST, never kept — even under a test override.
      expect(
        smokeAllowedProcessors(
          [{ type: "webhook", config: { url: "https://hook" } }],
          "E2E_X_BRANFORD_TAITT",
        ),
      ).toEqual([]);
    });

    it("keeps the e2e-j4-case-check recipe's webhook under a smoke submission (#3861)", () => {
      // J4's whole point is that a smoke submission still webhooks to CaMS. The
      // journey can't run until case-management#812 is provisioned, so this is the
      // only guard that an edit lowering the recipe's E2E_ programme code (or
      // dropping the mapping) would make the smoke filter silently drop it.
      const recipe = JSON.parse(
        fs.readFileSync(
          path.resolve(
            __dirname,
            "../../form-definitions/recipes/e2e-j4-case-check.json",
          ),
          "utf8",
        ),
      ) as { processors: { type: string; config?: unknown }[] };
      const webhooks = recipe.processors.filter((p) => p.type === "webhook");
      expect(webhooks).toHaveLength(1);
      expect(smokeAllowedProcessors(recipe.processors)).toEqual(webhooks);
    });
  });

  describe("sendsToCams (#3046, #3419)", () => {
    it("is true when a webhook processor carries a mapping", () => {
      expect(
        sendsToCams([
          { type: "email", config: {} },
          { type: "webhook", config: { mapping: { programmeCode: "MOH" } } },
        ]),
      ).toBe(true);
    });

    it("is false for a webhook without a mapping (a generic POST, not CaMS)", () => {
      expect(
        sendsToCams([{ type: "webhook", config: { url: "https://x.test" } }]),
      ).toBe(false);
    });

    it("is false when no processor is a webhook", () => {
      expect(sendsToCams([{ type: "email", config: { mapping: {} } }])).toBe(
        false,
      );
    });

    it("is false for no processors", () => {
      expect(sendsToCams([])).toBe(false);
    });
  });

  describe("the v2 CAMS connector (#73)", () => {
    type Processors = { type: string; config?: any }[];

    /**
     * The processors of #5's worked example (#88), a v2 definition with a CAMS
     * connector, and of its v1 recipe, whose mapped webhook it converts.
     */
    async function twins(): Promise<{ v1: Processors; v2: Processors }> {
      const recipe = JSON.parse(
        fs.readFileSync(
          path.resolve(
            __dirname,
            "../../form-definitions/recipes/apply-for-offensive-matter-licence.json",
          ),
          "utf8",
        ),
      );
      return {
        v1: recipe.processors,
        v2: (await v2Definition()).processors,
      };
    }

    it("gives a v2 form the tracking, programme code and prefix its v1 twin gets", async () => {
      const { v1, v2 } = await twins();
      const answers = (processors: Processors) => [
        sendsToCams(processors),
        programmeCodeFromProcessors(processors),
        referencePrefixFromProcessors(processors),
      ];

      expect(answers(v2)).toEqual(answers(v1));
      expect(answers(v2)).toEqual([
        true,
        "OFFENSIVE_MATTER_LICENCE",
        "MOH-OMT",
      ]);
    });

    it("keeps a v2 form's connector for a smoke submission exactly when it keeps its twin's webhook", async () => {
      const { v1, v2 } = await twins();
      const webhook = v1.find((p) => p.type === "webhook")!;
      const cams = v2.find((p) => p.type === "cams")!;

      // A real programme, or a catchment code composed from one: dropped.
      expect(smokeAllowedProcessors(v1)).toEqual([]);
      expect(smokeAllowedProcessors(v2)).toEqual([]);
      expect(smokeAllowedProcessors(v1, "OFFENSIVE_MATTER_LICENCE_X")).toEqual(
        [],
      );
      expect(smokeAllowedProcessors(v2, "OFFENSIVE_MATTER_LICENCE_X")).toEqual(
        [],
      );
      // A test code sent by catchment routing: only the CAMS hand-off is kept.
      expect(smokeAllowedProcessors(v1, "E2E_X_BRANFORD_TAITT")).toEqual([
        webhook,
      ]);
      expect(smokeAllowedProcessors(v2, "E2E_X_BRANFORD_TAITT")).toEqual([
        cams,
      ]);
      // A test programme on the hand-off itself: the same.
      webhook.config.mapping.programmeCode = "E2E_X";
      cams.config.programmeCode = "E2E_X";
      expect(smokeAllowedProcessors(v1)).toEqual([webhook]);
      expect(smokeAllowedProcessors(v2)).toEqual([cams]);
    });

    it("never treats a v2 generic webhook as CAMS, and always drops it for a smoke submission", async () => {
      const webhook = v2.processorSchema.parse({
        type: "webhook",
        config: { endpoint: { env: "FORM_WEBHOOK_PERMITS", path: "permits" } },
      });
      // A v2 webhook can't carry a CAMS mapping.
      expect(
        v2.processorSchema.safeParse({
          type: "webhook",
          config: { ...webhook.config, mapping: { programmeCode: "E2E_X" } },
        }).success,
      ).toBe(false);

      expect(sendsToCams([webhook])).toBe(false);
      expect(programmeCodeFromProcessors([webhook])).toBeUndefined();
      expect(referencePrefixFromProcessors([webhook])).toBeUndefined();
      expect(smokeAllowedProcessors([webhook], "E2E_X")).toEqual([]);

      // Beside a CAMS connector on a test programme, only the connector stays.
      const { v2: processors } = await twins();
      const cams = processors.find((p) => p.type === "cams")!;
      cams.config.programmeCode = "E2E_X";
      expect(smokeAllowedProcessors([webhook, ...processors])).toEqual([cams]);
    });
  });

  // #88's worked example and its v1 recipe, answered alike, through the v1
  // recipe's mapping: v2 keys equal v1's ids.
  describe("a v2 submission's case (#67)", () => {
    it.each([false, true])(
      "is its v1 twin's case, with sections and option labels (groupByStep %s)",
      async (groupByStep) => {
        const { recipe, contract } = v1Recipe();
        const mapping = {
          ...recipe.processors.find((p) => p.type === "webhook")!.config
            .mapping,
          groupByStep,
        } as WebhookMapping;
        const definition = hydrateDefinition(
          (await v2Definition()) as v2.FormDefinition,
        );
        const stored = await submitV2(definition, WORKED_EXAMPLE_ANSWERS);
        const v1 = submitV1(contract, WORKED_EXAMPLE_ANSWERS, stored);
        const common = {
          mapping,
          referenceCode: "REF-1",
          submittedAt: stored.meta.submittedAt,
        };

        const v2Case = buildMappedCasePayload({
          ...common,
          values: stored.values,
          readBack: readBackV2(definition, stored),
        });

        expect(v2Case).toEqual(
          buildMappedCasePayload({
            ...common,
            values: v1.values,
            contract,
            visibility: v1.meta,
          }),
        );
        expect(v2Case.form_id).toBe(definition.id);
        expect(v2Case.sections?.map((s) => s.stepId)).toEqual([
          "applying-for",
          "personal-and-contact-details",
          "person-details",
          "operator-address",
          "vehicle-details",
          "vehicle-details",
        ]);
        expect(JSON.stringify(v2Case.form_data)).toContain(
          '"applying-for":"Another person"',
        );
      },
    );
  });
});
