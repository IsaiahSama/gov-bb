import { hydrateForm, UnknownRefError } from "./hydrate-form";
import type {
  FieldOverrides,
  Primitive,
  ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { serviceContractRecipeSchema } from "@govtech-bb/form-types";
import { validateField } from "@govtech-bb/form-validation";
import { REGISTRY_COMPONENTS } from "@govtech-bb/registry";

// ─── helpers ─────────────────────────────────────────────────────────────────

function makeRecipe(
  overrides: Partial<ServiceContractRecipe> = {},
): ServiceContractRecipe {
  return {
    formId: "form-001",
    title: "Test Form",
    version: "1.0.0",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    steps: [],
    ...overrides,
  };
}

// ─── collectUnknownRefs ────────────────────────────────────────────────────────

// ─── hydrateForm ──────────────────────────────────────────────────────────────

describe("hydrateForm", () => {
  // Guard the deep clone: applyFieldOverrides shallow-spreads, so hydrated
  // elements must not alias the module-level REGISTRY_* singletons — otherwise a
  // single in-place mutation of a served element corrupts every later request.
  it("returns elements detached from the builtin registry (no singleton aliasing)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/account-name" }],
        },
      ],
    });

    const el = hydrateForm(recipe).steps[0].elements[0] as Primitive;
    const builtin = REGISTRY_COMPONENTS["components/account-name"] as Primitive;

    expect(el).toEqual(expect.objectContaining({ fieldId: builtin.fieldId }));
    // Structurally equal, but a distinct object — mutating `el` can't touch the singleton.
    expect(el.validations).not.toBe(builtin.validations);
  });

  it("preserves formId, title, and version", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe);

    expect(contract.formId).toBe("form-001");
    expect(contract.title).toBe("Test Form");
    expect(contract.version).toBe("1.0.0");
  });

  it("omits description when not present in recipe", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe);

    expect(contract.description).toBeUndefined();
  });

  it("forwards description when present in recipe", () => {
    const recipe = makeRecipe({ description: "A government form" });
    const contract = hydrateForm(recipe);

    expect(contract.description).toBe("A government form");
  });

  it("produces empty steps when recipe has no steps", () => {
    const recipe = makeRecipe({ steps: [] });
    const contract = hydrateForm(recipe);

    expect(contract.steps).toEqual([]);
  });

  it("expands a component ref to its primitive", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/generic-text" }],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements).toHaveLength(1);
    const field = contract.steps[0].elements[0];
    expect(field.fieldId).toBe("generic-text");
    expect(field.htmlType).toBe("text");
    expect(field.label).toBe("Text");
  });

  it("applies overrides on a component field (label override)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: { label: "Full Name" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].label).toBe("Full Name");
    expect(contract.steps[0].elements[0].fieldId).toBe("generic-text");
  });

  it("applies overrides on a component field (hint override)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-email",
              overrides: { hint: "Use work email" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].hint).toBe("Use work email");
  });

  it("keeps a conditionalHint override from the parsed recipe to the served field (#3637)", () => {
    const conditionalHint = [
      {
        targetStepId: "applying-with",
        targetFieldId: "applying-with",
        operator: "equal" as const,
        value: "with-another-person",
        hint: "Include land or property you own on your own or with someone else.",
      },
    ];
    // Parse first, as the recipe loader does: `fieldOverridesSchema` picks its
    // keys, so a key missing from that pick is stripped here.
    const recipe = serviceContractRecipeSchema.parse(
      makeRecipe({
        steps: [
          {
            stepId: "step-1",
            title: "Step 1",
            elements: [
              {
                ref: "components/generic-text",
                overrides: { conditionalHint },
              },
            ],
          },
        ],
      }),
    );

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].conditionalHint).toEqual(
      conditionalHint,
    );
  });

  it("carries a content block's variant/content/summary overrides onto the resolved primitive (#2873)", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/content",
              overrides: {
                variant: "details",
                summary: "What you will need",
                content: "Bring your **National ID**.",
              },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0]).toMatchObject({
      htmlType: "content",
      variant: "details",
      summary: "What you will need",
      content: "Bring your **National ID**.",
    });
  });

  it("applies isDisabled override on a component field", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-text", overrides: { isDisabled: true } },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].isDisabled).toBe(true);
  });

  it("deep-merges validations.required override on a component field", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/generic-text",
              overrides: { validations: { required: { error: "Required" } } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    // The override's `required` object replaces the base rule wholesale (the
    // deep-merge stops at the rule level), so only the supplied error remains.
    expect(contract.steps[0].elements[0].validations?.required).toEqual({
      error: "Required",
    });
  });

  // Regression (#487): a field that is required in the registry must be made
  // optional by a `required: { value: false }` override — otherwise the merge
  // falls back to the base `{ value: true }` and the field is always required.
  it("un-requires a base-required component via a required:{value:false} override", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/last-name",
              overrides: { validations: { required: { value: false } } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    // Sanity: the base really is required, so the override is doing the work.
    expect(
      REGISTRY_COMPONENTS["components/last-name"].validations?.required?.value,
    ).toBe(true);
    expect(contract.steps[0].elements[0].validations?.required?.value).toBe(
      false,
    );
  });

  // Regression (#789): an override touching one `ui` key must not clobber the
  // registry's other `ui` keys — overriding only `hideLabel` on National ID
  // used to silently discard the registry's `width: "short"`.
  it("deep-merges a partial ui override with the registry's ui defaults", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/national-id-number",
              overrides: { ui: { hideLabel: true } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].ui).toEqual({
      width: "short",
      hideLabel: true,
    });
  });

  it("lets a ui.width override win over the registry's ui.width default", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/national-id-number",
              overrides: { ui: { width: "long" } },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].ui).toEqual({ width: "long" });
  });

  it("keeps the registry ui when the override has no ui key", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/national-id-number",
              overrides: { label: "ID number" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].elements[0].ui).toEqual({ width: "short" });
  });

  it("expands a block ref to all child primitives", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "blocks/personal-information" }],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    // personal-information expands to its 8 registry children, in order.
    expect(contract.steps[0].elements).toHaveLength(8);
    expect(contract.steps[0].elements[0].fieldId).toBe("title");
    expect(contract.steps[0].elements[1].fieldId).toBe("first-name");
    expect(contract.steps[0].elements[3].fieldId).toBe("last-name");
  });

  it("applies per-child overrides on a block field", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "blocks/personal-information",
              overrides: {
                "first-name": { label: "Given Name" },
                "last-name": { label: "Family Name", isDisabled: true },
              },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    const elements = contract.steps[0].elements;
    const firstName = elements.find((e) => e.fieldId === "first-name");
    const lastName = elements.find((e) => e.fieldId === "last-name");

    expect(firstName?.label).toBe("Given Name");

    expect(lastName?.label).toBe("Family Name");
    expect(lastName?.isDisabled).toBe(true);
  });

  it("leaves un-overridden children at their original values in a block", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "blocks/personal-information",
              overrides: {
                "first-name": { label: "Given Name" },
                // last-name: no override
              },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    const lastName = contract.steps[0].elements.find(
      (e) => e.fieldId === "last-name",
    );
    expect(lastName?.label).toBe("Last name");
  });

  it("throws UnknownRefError pointing at an unknown ref's recipe path", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/unknown-widget" },
            { ref: "components/generic-text" },
          ],
        },
      ],
    });

    expect(() => hydrateForm(recipe)).toThrow(UnknownRefError);

    try {
      hydrateForm(recipe);
      throw new Error("expected hydrateForm to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownRefError);
      expect((err as UnknownRefError).unknownRefs).toEqual([
        {
          ref: "components/unknown-widget",
          path: "steps[step-1].elements[0].ref",
        },
      ]);
    }
  });

  // Regression (#515): the retired builtin catalog used to resolve refs like
  // `components/text` / `blocks/name` that exist in no runtime registry. They
  // must resolve nowhere.
  it("rejects a retired builtin ref that the live registry cannot resolve", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/text" }, { ref: "blocks/name" }],
        },
      ],
    });

    expect(() => hydrateForm(recipe)).toThrow(
      expect.objectContaining({
        unknownRefs: [
          { ref: "components/text", path: "steps[step-1].elements[0].ref" },
          { ref: "blocks/name", path: "steps[step-1].elements[1].ref" },
        ],
      }),
    );
  });

  it("collects every unknown ref across all steps before throwing", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-text" },
            { ref: "components/nope-one" },
          ],
        },
        {
          stepId: "step-2",
          title: "Step 2",
          elements: [{ ref: "blocks/nope-two" }],
        },
      ],
    });

    try {
      hydrateForm(recipe);
      throw new Error("expected hydrateForm to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownRefError);
      expect((err as UnknownRefError).unknownRefs).toEqual([
        { ref: "components/nope-one", path: "steps[step-1].elements[1].ref" },
        { ref: "blocks/nope-two", path: "steps[step-2].elements[0].ref" },
      ]);
    }
  });

  it("expands a custom component ref", () => {
    const custom = [
      {
        ref: "components/custom-my-widget",
        definition: {
          fieldId: "my-widget",
          label: "My Widget",
          htmlType: "text",
        },
      },
    ];

    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/custom-my-widget" }],
        },
      ],
    });

    const contract = hydrateForm(recipe, custom);
    expect(contract.steps[0].elements).toHaveLength(1);
    expect(contract.steps[0].elements[0].fieldId).toBe("my-widget");
    expect(contract.steps[0].elements[0].label).toBe("My Widget");
  });

  it("applies overrides on a custom component ref", () => {
    const custom = [
      {
        ref: "components/custom-my-widget",
        definition: {
          fieldId: "my-widget",
          label: "My Widget",
          htmlType: "text",
        },
      },
    ];

    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            {
              ref: "components/custom-my-widget",
              overrides: { label: "Custom Label" },
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe, custom);
    expect(contract.steps[0].elements[0].label).toBe("Custom Label");
  });

  it("forwards step description when present", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          description: "Fill in your details",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].description).toBe("Fill in your details");
  });

  it("omits step description when absent", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].description).toBeUndefined();
  });

  it("preserves step behaviours in output", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [],
          behaviours: [
            {
              type: "stepConditionalOn",
              targetFieldId: "status",
              targetStepId: "step-0",
              operator: "equal",
              value: "active",
            },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].behaviours).toEqual([
      {
        type: "stepConditionalOn",
        targetFieldId: "status",
        targetStepId: "step-0",
        operator: "equal",
        value: "active",
      },
    ]);
  });

  it("flattens a block after a component in the same step", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [
            { ref: "components/generic-email" },
            { ref: "blocks/personal-information" },
          ],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    // the leading component, then the block's 8 children, all flattened.
    expect(contract.steps[0].elements).toHaveLength(9);
    expect(contract.steps[0].elements[0].fieldId).toBe("generic-email");
    expect(contract.steps[0].elements[1].fieldId).toBe("title");
    expect(contract.steps[0].elements[2].fieldId).toBe("first-name");
  });

  it("carries contactDetails through to the hydrated contract (issue #452)", () => {
    const contactDetails = {
      title: "Ministry of Health",
      telephoneNumber: "+1 246 555 0100",
      email: "health@gov.bb",
      address: {
        line1: "Jemmotts Lane",
        city: "Bridgetown",
      },
    };
    const recipe = makeRecipe({ contactDetails });
    const contract = hydrateForm(recipe);

    expect(contract.contactDetails).toEqual(contactDetails);
  });

  it("omits contactDetails when not present in recipe", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe);

    expect(contract.contactDetails).toBeUndefined();
  });

  // ─── API-parity fields (hydration consolidation, #2024) ───────────────────
  // These lock the behaviours previously unique to the API's hydrateForm so the
  // single shared implementation stays prod-faithful.

  it("preserves the recipe's createdAt/updatedAt rather than regenerating them", () => {
    const recipe = makeRecipe({
      createdAt: "2025-03-04T09:00:00Z",
      updatedAt: "2025-06-11T14:30:00Z",
    });
    const contract = hydrateForm(recipe);

    expect(contract.createdAt).toBe("2025-03-04T09:00:00Z");
    expect(contract.updatedAt).toBe("2025-06-11T14:30:00Z");
  });

  it("carries a step's conditionalTitle through to the hydrated step (#871)", () => {
    const conditionalTitle = [
      {
        targetStepId: "applying-for-yourself",
        targetFieldId: "applying-for-yourself",
        operator: "equal" as const,
        value: "yes",
        title: "Provide your birth details",
      },
    ];
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "birth-details",
          title: "Provide the person's birth details",
          conditionalTitle,
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].conditionalTitle).toEqual(conditionalTitle);
  });

  it("omits step conditionalTitle when absent", () => {
    const recipe = makeRecipe({
      steps: [{ stepId: "step-1", title: "Step 1", elements: [] }],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].conditionalTitle).toBeUndefined();
  });

  it("carries a step's markdownContent through to the hydrated step", () => {
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Done",
          markdownContent: "## What you need to know\n\nContact us.",
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].markdownContent).toBe(
      "## What you need to know\n\nContact us.",
    );
  });

  it("omits step markdownContent when absent", () => {
    const recipe = makeRecipe({
      steps: [{ stepId: "step-1", title: "Step 1", elements: [] }],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].markdownContent).toBeUndefined();
  });

  it("carries a step's conditionalMarkdown through to the hydrated step (#2068)", () => {
    const conditionalMarkdown = [
      {
        token: "inspection",
        default: "An officer may arrange an inspection.",
        variants: [
          {
            targetStepId: "food-safety",
            targetFieldId: "has-food-licence",
            operator: "equal" as const,
            value: "no",
            content: "An officer will inspect your set-up.",
          },
        ],
      },
    ];
    const recipe = makeRecipe({
      steps: [
        {
          stepId: "submission-confirmation",
          title: "Application submitted",
          markdownContent: "Lead.\n\n{inspection}",
          conditionalMarkdown,
          elements: [],
        },
      ],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].conditionalMarkdown).toEqual(conditionalMarkdown);
  });

  it("omits step conditionalMarkdown when absent", () => {
    const recipe = makeRecipe({
      steps: [{ stepId: "step-1", title: "Step 1", elements: [] }],
    });

    const contract = hydrateForm(recipe);
    expect(contract.steps[0].conditionalMarkdown).toBeUndefined();
  });

  it("lifts meta.closingDateTime onto the served contract (#1936)", () => {
    const recipe = makeRecipe({
      meta: {
        visibility: "public",
        closingDateTime: "2026-07-09T23:59:00-04:00",
      },
    });

    const contract = hydrateForm(recipe);
    expect(contract.closingDateTime).toBe("2026-07-09T23:59:00-04:00");
  });

  it("omits closingDateTime when the recipe sets none", () => {
    const recipe = makeRecipe();
    const contract = hydrateForm(recipe);

    expect(contract.closingDateTime).toBeUndefined();
  });

  it("carries catchmentRouting through to the served contract", () => {
    const recipe = {
      formId: "f",
      title: "T",
      steps: [],
      createdAt: "2026-07-28T00:00:00Z",
      updatedAt: "2026-07-28T00:00:00Z",
      catchmentRouting: {
        coordinatesField: "event-details.event-address-coordinates",
        parishField: "event-details.event-parish",
      },
    };
    const contract = hydrateForm(recipe as never, {} as never);
    expect(contract.catchmentRouting?.parishField).toBe(
      "event-details.event-parish",
    );
  });

  it("omits catchmentRouting when the recipe has none", () => {
    const recipe = {
      formId: "f",
      title: "T",
      steps: [],
      createdAt: "2026-07-28T00:00:00Z",
      updatedAt: "2026-07-28T00:00:00Z",
    };
    expect(
      hydrateForm(recipe as never, {} as never).catchmentRouting,
    ).toBeUndefined();
  });

  // Custom components come from the custom_components table and can hold a
  // single field or a whole block. The API resolver this replaced expanded a
  // custom block (a definition with `blockId`) into its fields; the shared
  // path has to as well, or it serves the block object as one broken field.
  describe("custom components", () => {
    const customs = (definition: Record<string, unknown>) => [
      { ref: "components/acme/widget", definition },
    ];
    const recipeWith = (overrides?: Record<string, unknown>) =>
      makeRecipe({
        steps: [
          {
            stepId: "step-1",
            title: "Step 1",
            elements: [{ ref: "components/acme/widget", overrides }],
          },
        ],
      });

    it("hydrates a custom field as one element with its overrides", () => {
      const steps = hydrateForm(
        recipeWith({ label: "Widget code" }),
        customs({ fieldId: "widget", label: "Widget", htmlType: "text" }),
      ).steps;
      expect(steps[0].elements).toEqual([
        expect.objectContaining({ fieldId: "widget", label: "Widget code" }),
      ]);
    });

    it("expands a custom block into its fields, with overrides keyed by fieldId", () => {
      const steps = hydrateForm(
        recipeWith({ "widget-name": { label: "Name of widget" } }),
        customs({
          blockId: "widget-details",
          blockDescription: "Widget details",
          blockVersion: "1.0.0",
          elements: [
            { fieldId: "widget-name", label: "Name", htmlType: "text" },
            { fieldId: "widget-size", label: "Size", htmlType: "text" },
          ],
        }),
      ).steps;
      expect(steps[0].elements).toEqual([
        expect.objectContaining({
          fieldId: "widget-name",
          label: "Name of widget",
        }),
        expect.objectContaining({ fieldId: "widget-size", label: "Size" }),
      ]);
    });
  });
});

// components/money-bds (#3638) as a recipe would serve it: hydrated through
// the shared resolver, then validated with the same rules the forms app and
// the api run.
function hydrateMoney(overrides?: FieldOverrides): Primitive {
  const contract = hydrateForm(
    makeRecipe({
      steps: [
        {
          stepId: "step-1",
          title: "Step 1",
          elements: [{ ref: "components/money-bds", overrides }],
        },
      ],
    }),
  );
  return contract.steps[0].elements[0];
}

describe("components/money-bds", () => {
  it("keeps the BDS $ prefix when a recipe overrides other ui keys", () => {
    const field = hydrateMoney({
      fieldId: "monthly-rent",
      label: "Monthly rent",
      ui: { width: "medium" },
    });
    expect(field.ui).toEqual({ prefix: "BDS $", width: "medium" });
  });

  it.each(["1250.50", "1250", "0", "0.5", " 99.99 "])("accepts %j", (value) => {
    expect(validateField(hydrateMoney(), value, {})).toEqual([]);
  });

  it.each(["-1", "abc", "1,250", "12.345", "$12", "1e3"])(
    "rejects %j",
    (value) => {
      expect(validateField(hydrateMoney(), value, {})).not.toEqual([]);
    },
  );

  it("names the rule a wrong amount breaks", () => {
    const first = (value: string) =>
      validateField(hydrateMoney(), value, {})[0];
    expect(first("-1")).toBe("The amount must be 0 or more");
    expect(first("abc")).toBe(
      "Enter the amount as a number, like 1250 or 1250.50",
    );
  });

  it("names the field when the amount is missing", () => {
    expect(validateField(hydrateMoney(), "", {})).toEqual(["Enter the amount"]);
  });
});
