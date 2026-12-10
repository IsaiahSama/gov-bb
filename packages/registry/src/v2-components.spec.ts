import {
  applyFieldOverrides,
  v2,
  type Option,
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
  it("holds the 40 named components (#61, #71, #75)", () =>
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
        "account-type",
        "title",
        "parish",
        "country",
        "nationality",
        "relationship",
        "marital-status",
        "primary-school",
        "secondary-school",
        "sex",
        "confirmation",
        "show-hide",
      ]
        .map((name) => `components/${name}`)
        .sort(),
    ));

  // Retired: a form writes content inline, as content blocks (#75).
  it("has no generic, block or content entry", () =>
    expect(
      Object.keys(registry).filter((ref) =>
        /^blocks\/|^components\/(generic-|content$)/.test(ref),
      ),
    ).toEqual([]));

  it.each(entries)("%s parses as a v2 component", (ref, component) =>
    expect(() => check(ref, component)).not.toThrow(),
  );

  // Stored definitions patch a component by rule id and option id (#8), so
  // changing or dropping an id needs a migration of stored definitions.
  const PINNED_IDS: Readonly<Record<string, string>> = {
    "components/account-name": "rules: minLength",
    "components/account-number": "rules: minLength",
    "components/account-type": "options: checking savings business joint",
    "components/additional-details": "",
    "components/address": "rules: minLength",
    "components/address-lookup": "rules: minLength",
    "components/bank": "rules: minLength",
    "components/confirmation": "options: confirmed",
    "components/contact-telephone": "rules: phone",
    "components/country":
      "options: barbados antigua-and-barbuda bahamas belize cuba dominica dominican-republic grenada guyana haiti jamaica saint-kitts-and-nevis saint-lucia saint-vincent-and-the-grenadines suriname trinidad-and-tobago afghanistan albania algeria andorra angola argentina armenia australia austria azerbaijan bangladesh belarus belgium bolivia bosnia-and-herzegovina brazil bulgaria cambodia cameroon canada chile china colombia costa-rica croatia czech-republic dr-congo denmark ecuador egypt eritrea estonia ethiopia finland france georgia germany ghana greece guatemala honduras hungary india indonesia iran iraq ireland israel italy japan jordan kazakhstan kenya kuwait latvia lebanon libya lithuania luxembourg malaysia mexico moldova morocco mozambique namibia nepal netherlands new-zealand nicaragua nigeria norway pakistan panama paraguay peru philippines poland portugal romania russia saudi-arabia senegal serbia sierra-leone singapore slovakia somalia south-africa south-korea spain sri-lanka sudan sweden switzerland syria taiwan tanzania thailand tunisia turkey uganda ukraine united-kingdom united-states uruguay uzbekistan venezuela vietnam yemen zambia zimbabwe other",
    "components/date": "",
    "components/date-of-birth": "rules: past",
    "components/email": "rules: email",
    "components/fax-number": "rules: phone",
    "components/first-name": "rules: minLength pattern",
    "components/home-telephone": "rules: phone",
    "components/last-name": "rules: minLength pattern",
    "components/marital-status": "options: single married divorced",
    "components/middle-name": "rules: minLength pattern",
    "components/mobile-telephone": "rules: phone",
    "components/money-bds": "rules: pattern min",
    "components/name": "rules: minLength pattern",
    "components/national-id-number": "rules: pattern",
    "components/national-insurance-number": "rules: pattern",
    "components/nationality":
      "options: barbadian antiguan-and-barbudan bahamian belizean cuban dominican grenadian guyanese haitian jamaican kittsian-and-nevisian saint-lucian surinamese trinidadian-and-tobagonian vincentian afghan albanian algerian american andorran angolan argentine armenian australian austrian azerbaijani bangladeshi belarusian belgian bolivian bosnian brazilian british bulgarian cambodian cameroonian canadian chilean chinese colombian congolese costa-rican croatian czech danish dutch ecuadorian egyptian eritrean estonian ethiopian filipino finnish french georgian german ghanaian greek guatemalan honduran hungarian indian indonesian iranian iraqi irish israeli italian ivorian japanese jordanian kazakhstani kenyan korean kuwaiti latvian lebanese libyan lithuanian luxembourgish malaysian maldivian mexican moldovan moroccan mozambican myanmar namibian nepalese new-zealander nicaraguan nigerian norwegian pakistani panamanian paraguayan peruvian polish portuguese romanian russian saudi-arabian senegalese serbian sierra-leonean singaporean slovak somali south-african spanish sri-lankan sudanese swedish swiss syrian taiwanese tanzanian thai tunisian turkish ugandan ukrainian uruguayan uzbekistani venezuelan vietnamese yemeni zambian zimbabwean other",
    "components/opening-hours": "rules: pattern",
    "components/parish":
      "options: christ-church st-andrew st-george st-james st-john st-joseph st-lucy st-michael st-peter st-philip st-thomas",
    "components/passport-number": "rules: minLength",
    "components/postcode": "rules: pattern",
    "components/primary-school":
      "options: a-dacosta-edwards all-saints-primary arthur-smith-primary bay-primary-school bayleys-primary belmont-primary blackman-gollop-primary charles-f-broome christ-church-girls cuthbert-moore-primary deacons-primary eagle-hall-primary eden-lodge ellerton-primary elliot-belgrave good-shepherd-primary gordon-greenidge-primary gordon-walters grantley-prescod-memorial grazettes-primary half-moon-fort hilda-skeene-primary hillaby-turners-hall hindsbury-primary holy-innocents-primary ignatius-byer-primary lawrence-t-gay luther-thorne-memorial milton-lynch-primary mount-tabor-primary-school new-horizon-academy reynold-weekes-primary-school roland-edwards-primary selah-primary-school sharon-primary st-albans-primary st-ambrose-primary st-bartholomew-primary st-bernards-primary st-catherines-primary st-christopher-primary st-elizabeth-primary st-george-primary st-giles-primary st-james-primary st-johns-primary st-joseph-primary st-judes-primary st-lawrence-primary st-lucys-primary st-lukes-brighton-primary st-margarets-primary-school st-marks-primary st-martins-mangrove st-marys-primary st-matthews-primary st-paul-primary st-philip-primary st-silas-primary st-stephens-primary the-ann-hill-school the-irving-wilson-school vauxhall-primary welches-primary wesley-hall-infants wesley-hall-junior west-terrace westbury-primary wilkie-cumberbatch workmans-primary",
    "components/relationship":
      "options: spouse parent child sibling grandparent grandchild friend colleague other",
    "components/secondary-school":
      "options: alexandra-school alleyne-school christ-church-foundation-school coleridge-parry-school combermere-school daryll-jordan-secondary-school deighton-griffith-secondary-school ellerslie-secondary-school grantley-adams-memorial-school graydon-sealy-secondary-school harrison-college parkinson-memorial-secondary-school princess-margaret-secondary-school queens-college springer-memorial-secondary-school frederick-smith-secondary-school lester-vaughan-school lodge-school st-george-secondary-school st-leonards-boys-secondary-school st-michael-school",
    "components/sex": "options: male female",
    "components/show-hide": "",
    "components/tamis-number": "rules: pattern minLength maxLength",
    "components/telephone": "rules: phone",
    "components/title": "options: mr miss ms mrs dr",
    "components/town": "rules: minLength",
    "components/upload-document": "",
    "components/work-telephone": "rules: phone",
  };

  it("pins each component's rule ids and option ids", () => {
    const ids = (label: string, list: { id: string }[] = []) =>
      list.length ? [`${label}: ${list.map(({ id }) => id).join(" ")}`] : [];
    expect(
      Object.fromEntries(
        entries.map(([ref, component]) => [
          ref,
          [
            ...ids(
              "rules",
              "validation" in component ? component.validation : undefined,
            ),
            ...ids(
              "options",
              component.kind === "choice" ? component.options : undefined,
            ),
          ].join("; "),
        ]),
      ),
    ).toEqual(PINNED_IDS);
  });

  // v1's `radio: { value: true }` does nothing, so Sex is optional unless a
  // form sets required (#71). editor_v2's mirror makes it required.
  it("leaves components/sex optional", () =>
    expect(registry["components/sex"]).not.toHaveProperty("required"));

  // The converter writes no `review` on a show-hide ref (#31), so the
  // question it places takes the component's.
  describe("components/show-hide placed by a ref", () => {
    const place = (overrides: v2.Overrides) =>
      v2.applyOverrides(registry["components/show-hide"], {
        type: "question",
        ref: "components/show-hide",
        id: "passport-toggle",
        overrides,
      });

    it("has no review row", () =>
      expect(
        place({
          label: "Use passport number instead",
          hint: "If you do not have a National ID",
        }),
      ).toMatchObject({ kind: "boolean", review: false }));

    it("lets a form give it one", () =>
      expect(place({ review: true })).toMatchObject({ review: true }));
  });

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

    it("fails two options with one id", () =>
      expect(() =>
        check("components/a", {
          kind: "choice",
          label: "A",
          options: [
            { id: "a", label: "A", value: "a" },
            { id: "a", label: "B", value: "b" },
          ],
          config: { selection: "single", presentation: "radio" },
        }),
      ).toThrow("Each option id must be unique within its question"));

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

  // The check above can't see references in a component's text, or the
  // validator's rules on what a ref places (#154's review). A form adds an
  // upload's file types (#2494), so this one does.
  it("places every component in a definition the validator accepts", () => {
    const page = (id: string, role: string, elements: unknown[] = []) => ({
      id,
      role,
      title: id,
      elements,
    });
    const definition = {
      schemaVersion: 2,
      id: "every-component",
      title: "Every component",
      mode: "application",
      locale: "en-GB",
      timeZone: "America/Barbados",
      settings: { visibility: "public", hiddenAnswers: "retain" },
      steps: [
        page(
          "components",
          "questions",
          entries.map(([ref, component]) => ({
            type: "question",
            ref,
            ...(component.kind === "file" && {
              overrides: {
                validation: {
                  fileTypes: {
                    type: "fileTypes",
                    value: [".pdf"],
                    message: "Upload a PDF",
                  },
                },
              },
            }),
          })),
        ),
        page("check-your-answers", "review"),
        page("submission-confirmation", "confirmation"),
      ],
    };
    expect(v2.validateDefinition(definition, registry)).toEqual([]);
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

// v1's radio rule checks the answer against a list of values. Given no list,
// its runner does nothing (form-validation rules/array.ts), so it is dropped.
const isDead = (id: string, { value }: ValidationConfig) =>
  id === "radio" && !Array.isArray(value);

// Other code reads the values, so each keeps its value and is its id (#71).
const toOption = ({ label, value, ...unread }: Option) => {
  if (Object.keys(unread).length)
    throw new Error(
      `Not converted: ${value}.${Object.keys(unread).join(", ")}`,
    );
  return { id: value, label, value };
};

const KINDS: Record<string, string> = {
  textarea: "long-text",
  tel: "phone",
  "show-hide": "boolean",
};
const PRESENTATIONS: Record<string, string> = {
  select: "dropdown",
  radio: "radio",
  checkbox: "checkboxes",
};
// What the conversion below reads; any other v1 key would be lost.
const READ = [
  "fieldId",
  "label",
  "hint",
  "htmlType",
  "validations",
  "ui",
  "options",
];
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
  const presentation = PRESENTATIONS[field.htmlType];
  const kind = presentation
    ? "choice"
    : (KINDS[field.htmlType] ?? field.htmlType);
  const validation = Object.entries(rules)
    .filter(([id, rule]) => !isDead(id, rule))
    .map(([id, rule]) => toRule(id, rule, kind));
  const config: Record<string, unknown> = Object.fromEntries(
    [
      ...UI.map((key) => [key, field.ui?.[key]] as const),
      ...CONFIG.map((key) => [key, field[key]] as const),
    ].filter(([, value]) => value !== undefined),
  );
  const options = "options" in field ? field.options?.map(toOption) : undefined;
  if (presentation) {
    // A dropdown is single, so v1's `multiple: false` goes. A one-option
    // checkbox is single too: it answers with its value (questions.ts).
    if (config.multiple) throw new Error("Not converted: multiple");
    delete config.multiple;
    config.selection =
      presentation === "checkboxes" && (options?.length ?? 0) > 1
        ? "multiple"
        : "single";
    config.presentation = presentation;
  }
  // A show-hide is a disclosure with no review row, as v1 shows none.
  if (kind === "boolean") config.presentation = "disclosure";
  return {
    label: field.label,
    hint: field.hint,
    required: required && { value: required.value, message: required.error },
    validation: validation.length ? validation : undefined,
    kind,
    options,
    config: Object.keys(config).length ? config : undefined,
    review: kind === "boolean" ? false : undefined,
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
