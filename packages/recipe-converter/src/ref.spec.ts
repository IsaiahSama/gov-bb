import { applyFieldOverrides, v2 } from "@govtech-bb/form-types";
import {
  REGISTRY_COMPONENTS,
  REGISTRY_COMPONENTS_V2,
} from "@govtech-bb/registry";
import { convertField } from "./question";
import { componentRef } from "./ref";

type Name = `components/${string}`;
type Overrides = Parameters<typeof applyFieldOverrides>[1];

// v1's hydrated field for a ref, and the inline question it converts to.
const hydrate = (ref: Name, overrides: Overrides = {}) => {
  const field = applyFieldOverrides(REGISTRY_COMPONENTS[ref]!, overrides);
  return { field, question: convertField(field) };
};
const refFor = (
  ref: Name,
  overrides?: Overrides,
  edit: (question: v2.Question) => v2.Question = (q) => q,
) => {
  const { field, question } = hydrate(ref, overrides);
  return componentRef(
    ref,
    REGISTRY_COMPONENTS_V2[ref]!,
    edit(question),
    field,
    ["o"],
  );
};

describe("componentRef", () => {
  it.each<Name>([
    "components/email",
    "components/money-bds",
    "components/upload-document",
    "components/parish",
    "components/show-hide",
  ])("writes %s as v1 has it with no overrides", (ref) => {
    expect(refFor(ref)).toEqual({ type: "question", ref });
  });

  it("gives an id only when the field id isn't the component's name", () => {
    expect(
      refFor("components/email", { fieldId: "contact-email", label: "Email" }),
    ).toEqual({
      type: "question",
      ref: "components/email",
      id: "contact-email",
      overrides: { label: "Email" },
    });
  });

  it("writes a required v1 dropped whole, with v1's message", () => {
    expect(
      refFor("components/address", {
        validations: { required: { value: false } },
      }).overrides,
    ).toEqual({
      required: { value: false, message: "This field is required" },
    });
  });

  it("writes a restated rule whole and nulls a dropped one (#143)", () => {
    const { overrides } = refFor(
      "components/first-name",
      { validations: { minLength: { value: 3, error: "Too short" } } },
      (q) =>
        ({
          ...q,
          validation: (
            q as { validation?: v2.ValidationRule[] }
          ).validation?.filter(({ id }) => id !== "pattern"),
        }) as v2.Question,
    );
    expect(overrides?.validation).toEqual({
      minLength: { type: "minLength", value: 3, message: "Too short" },
      pattern: null,
    });
    // In the schema's key order.
    expect(
      Object.keys((overrides!.validation as Record<string, object>).minLength!),
    ).toEqual(["message", "type", "value"]);
  });

  it("patches relabelled and appended options by id", () => {
    const { question } = hydrate("components/sex");
    const options = question.kind === "choice" ? question.options : [];
    expect(
      refFor("components/sex", undefined, (q) => ({
        ...q,
        options: [
          { ...options[0]!, label: "Man" },
          options[1]!,
          { id: "other", label: "Other", value: "other" },
        ],
      })).overrides?.options,
    ).toEqual({
      male: { label: "Man" },
      other: { label: "Other", value: "other" },
    });
  });

  it("replaces options that move", () => {
    const { question } = hydrate("components/sex");
    const reversed =
      question.kind === "choice" ? [...question.options].reverse() : [];
    expect(
      refFor("components/sex", undefined, (q) => ({ ...q, options: reversed }))
        .overrides?.options,
    ).toEqual(reversed);
  });

  it("refuses a question no override set places", () => {
    // Overrides merge config key by key, so they can't drop `width`.
    expect(() =>
      refFor(
        "components/parish",
        undefined,
        (q) =>
          ({
            ...q,
            config: { selection: "single", presentation: "dropdown" },
          }) as v2.Question,
      ),
    ).toThrow(
      expect.objectContaining({
        construct: "an override v2 can't express",
        path: ["o"],
      }),
    );
  });
});
