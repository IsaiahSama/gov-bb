import {
  applyFieldOverrides,
  v2,
  type Primitive,
  type ValidationConfig,
} from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS, REGISTRY_COMPONENTS_V2 } from "./index";

const entries = Object.entries(REGISTRY_COMPONENTS_V2);

// #90's validator takes the registry in this shape.
const registry: Readonly<Record<string, v2.Component>> = REGISTRY_COMPONENTS_V2;

/**
 * Throws unless the component is one a ref can place: merged with no
 * overrides, it parses as a question (#8). The question schema is strict, so
 * logic (behaviours, conditional copy, logic rules) fails it, and so do two
 * rules with one id. An address lookup's targets are the form's to set (#84).
 */
const check = (ref: string, component: v2.Component) => {
  v2.applyOverrides(component, { type: "question", ref });
  if (component.kind === "address-lookup" && component.config?.targets)
    throw new Error("The form sets an address lookup's targets on its ref");
};

describe("REGISTRY_COMPONENTS_V2", () => {
  it("holds the 28 named components that are not choices (#61)", () =>
    expect(Object.keys(registry).sort()).toEqual(
      [
        "first-name",
        "middle-name",
        "last-name",
        "name",
        "address",
        "town",
        "bank",
        "account-name",
        "account-number",
        "passport-number",
        "national-id-number",
        "national-insurance-number",
        "tamis-number",
        "postcode",
        "email",
        "telephone",
        "contact-telephone",
        "mobile-telephone",
        "home-telephone",
        "work-telephone",
        "fax-number",
        "additional-details",
        "date-of-birth",
        "date",
        "money-bds",
        "upload-document",
        "address-lookup",
        "opening-hours",
      ]
        .map((name) => `components/${name}`)
        .sort(),
    ));

  it("has no generic, block, content or show-hide entry", () =>
    expect(
      Object.keys(registry).filter((ref) =>
        /^blocks\/|^components\/(generic-|content$|show-hide$)/.test(ref),
      ),
    ).toEqual([]));

  it.each(entries)("%s parses as a v2 component", (ref, component) =>
    expect(() => check(ref, component)).not.toThrow(),
  );

  describe("the check", () => {
    const base: v2.Component = { kind: "text", label: "A" };
    const rule = {
      id: "minLength",
      type: "minLength",
      value: 2,
      message: "Short",
    } as const;

    it("fails two rules with one id", () =>
      expect(() =>
        check("components/a", { ...base, validation: [rule, rule] }),
      ).toThrow("Each rule id must be unique within its question"));

    it.each([
      ["behaviours", { behaviours: [{ type: "fieldConditionalOn" }] }],
      ["conditional copy", { conditionalLabel: [] }],
      ["conditional copy", { conditionalHint: [] }],
      ["logic rules", { logic: [] }],
    ])("fails a component with %s", (_, logic) =>
      expect(() =>
        check("components/a", { ...base, ...logic } as v2.Component),
      ).toThrow("Unrecognized key"),
    );

    it("fails an address lookup that sets its targets", () =>
      expect(() =>
        check("components/a", {
          kind: "address-lookup",
          label: "A",
          config: { targets: { line2: "town" } },
        }),
      ).toThrow("targets"));
  });
});

// v1's rules as v2 writes them (form-types v2/validation.ts's table).
const toRule = (
  id: string,
  { value, error: message, ...unread }: ValidationConfig,
  kind: string,
) => {
  // Any other rule key (offsetMonths, transform, …) would be lost.
  if (Object.keys(unread).length)
    throw new Error(`Not converted: ${id}.${Object.keys(unread).join(", ")}`);
  switch (id) {
    case "minLength":
    case "maxLength":
      return { id, type: id, value, message };
    case "email":
    case "phone":
      return { id, type: id, message };
    case "min":
      return { id, type: "minimum", value, inclusive: true, message };
    case "past":
      return {
        id,
        type: "dateBefore",
        value: { context: "today" },
        inclusive: false,
        message,
      };
    case "pattern":
      // A number rule sees the number, not the text typed (#7).
      return kind === "number" && value === "^-?\\d+(\\.\\d{1,2})?$"
        ? { id, type: "maxDecimalPlaces", value: 2, message }
        : { id, type: "pattern", pattern: value, flags: "u", message };
  }
  throw new Error(`No v2 rule for v1's ${id}`);
};

const KINDS: Record<string, string> = { textarea: "long-text", tel: "phone" };
// What the conversion below reads; any other v1 key would be lost.
const READ = ["fieldId", "label", "hint", "htmlType", "validations", "ui"];
const CONFIG = ["mask", "step", "multiple", "placeholder"] as const;
const UI = ["width", "prefix"] as const;

// A hydrated v1 field as the v2 component it must equal (form-types
// v2/questions.ts's table).
const fromV1 = (field: Primitive) => {
  const unread = [
    ...Object.keys(field).filter(
      (key) =>
        !READ.includes(key) && !(CONFIG as readonly string[]).includes(key),
    ),
    ...Object.keys(field.ui ?? {})
      .filter((key) => !(UI as readonly string[]).includes(key))
      .map((key) => `ui.${key}`),
  ];
  if (unread.length) throw new Error(`Not converted: ${unread.join(", ")}`);
  const { required, ...rules } = field.validations ?? {};
  const kind = KINDS[field.htmlType] ?? field.htmlType;
  const validation = Object.entries(rules).map(([id, rule]) =>
    toRule(id, rule, kind),
  );
  const config = Object.fromEntries(
    [
      ...UI.map((key) => [key, field.ui?.[key]] as const),
      ...CONFIG.map((key) => [key, field[key]] as const),
    ].filter(([, value]) => value !== undefined),
  );
  return {
    label: field.label,
    hint: field.hint,
    required: required && { value: required.value, message: required.error },
    validation: validation.length ? validation : undefined,
    kind,
    config: Object.keys(config).length ? config : undefined,
  };
};

describe("v1 parity", () => {
  it.each(entries)("%s equals its hydrated v1 twin", (ref, component) => {
    const twin = REGISTRY_COMPONENTS[ref as `components/${string}`];
    if (!twin) throw new Error(`${ref} has no v1 twin`);
    // As the API hydrates a ref with no overrides (apps/api hydrate-form.ts),
    // less its clone, which only guards the singleton against mutation.
    const hydrated = applyFieldOverrides(twin, {});
    expect(component).toEqual(fromV1(hydrated));
  });
});
