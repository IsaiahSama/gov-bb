export type BehaviourScope = "field" | "step";

export type ParamKind =
  | "fieldRef" // renders a FieldRefPicker
  | "stepRef" // renders a StepRefPicker
  | "operator" // renders an operator dropdown
  | "value" // renders a value input
  | "number" // renders a number input
  | "fieldRefArray" // renders a checkbox list of the current step's fields (for sharedFields.fieldIds, #792)
  | "transform" // renders the date→number transform dropdown, shown only for numeric operators (#1020)
  | "text"; // renders a plain text input (free text, e.g. addAnotherLabel)

export interface BehaviourParamDescriptor {
  name: string; // parameter key in the behaviour object
  label: string; // display label
  kind: ParamKind;
  optional?: boolean;
  // For "text" params: shown as the input placeholder, so authors can see the
  // runtime default they'd be overriding (e.g. "Add another?").
  placeholder?: string;
  // For "number" params (#771):
  defaultValue?: number; // initial value on add (falls back to 0)
  minValue?: number; // hard floor: applied as input min attr and onChange clamp
  atLeastParam?: string; // floor is another param's current value (e.g. max >= min)
}

export interface BehaviourTypeDescriptor {
  type: string; // matches Behaviour["type"]
  label: string; // display name
  scopes: BehaviourScope[];
  params: BehaviourParamDescriptor[];
  // When set, the behaviour only works on fields whose htmlType is listed —
  // the editor offers it disabled (with a reason) on other field types instead
  // of letting authors ship a silently-inert behaviour (#2317). Absent = all
  // field types.
  supportedHtmlTypes?: string[];
}

// The params of a condition (form-types `Condition`), shared by every
// condition-driven behaviour. Target Step precedes Target Field: the editor
// scopes (and gates) the field picker on the selected step (#519).
const CONDITION_PARAMS: BehaviourParamDescriptor[] = [
  {
    name: "targetStepId",
    label: "Target Step",
    kind: "stepRef",
    optional: true,
  },
  { name: "targetFieldId", label: "Target Field", kind: "fieldRef" },
  { name: "operator", label: "Operator", kind: "operator" },
  // Optional date→number derivation, surfaced only for numeric operators
  // (gte/lte/gt/lt) — e.g. gate on an age derived from a DOB. (#1020)
  { name: "transform", label: "Transform", kind: "transform", optional: true },
  { name: "value", label: "Value", kind: "value" },
];

export const BEHAVIOUR_TYPE_DESCRIPTORS: BehaviourTypeDescriptor[] = [
  {
    type: "fieldConditionalOn",
    label: "Field Conditional On",
    scopes: ["field"],
    params: CONDITION_PARAMS,
  },
  {
    // Relaxes `required` when the condition matches, without hiding the
    // field (#625) — e.g. National ID becomes optional once the "use
    // passport instead" toggle is on. Same param shape as fieldConditionalOn,
    // so it inherits the #519 step-gated field picker and the #565
    // boolean-aware value control.
    type: "optionalIf",
    label: "Optional If",
    scopes: ["field"],
    params: CONDITION_PARAMS,
  },
  {
    type: "stepConditionalOn",
    label: "Step Conditional On",
    scopes: ["step"],
    // A step condition always names the step it reads.
    params: [
      { name: "targetStepId", label: "Target Step", kind: "stepRef" },
      ...CONDITION_PARAMS.slice(1),
    ],
  },
  {
    type: "repeatable",
    label: "Repeatable",
    scopes: ["step"],
    params: [
      {
        name: "min",
        label: "Min",
        kind: "number",
        defaultValue: 1,
        minValue: 1,
      },
      {
        name: "max",
        label: "Max",
        kind: "number",
        defaultValue: 5,
        minValue: 1,
        atLeastParam: "min",
      },
      // Optional override for the runtime's auto-generated "Add another?"
      // radio label (form-types repeatableBehaviourSchema.addAnotherLabel).
      // Blank means absent: the editor deletes the key so the runtime
      // fallback applies — it must never store "".
      {
        name: "addAnotherLabel",
        label: "Add another label",
        kind: "text",
        optional: true,
        placeholder: "Add another?",
      },
      // Optional noun marking repeat instances beyond the first (form-types
      // repeatableBehaviourSchema.instanceLabel), e.g. "Dependent" → the
      // second instance renders "Dependent 2". Blank means absent: the
      // runtime auto-numbers the step title instead.
      {
        name: "instanceLabel",
        label: "Instance label",
        kind: "text",
        optional: true,
        placeholder: "e.g. Dependent",
      },
    ],
  },
  {
    // One question answered several times (e.g. middle names) — the runtime
    // repeats the single control with an "Add Another" link. Author-facing
    // copy avoids the "Field Array" jargon and reads as what the applicant
    // experiences; min is a render floor (how many boxes to start with),
    // never a validation rule (#2317).
    type: "fieldArray",
    label: "Answer more than once",
    scopes: ["field"],
    // The runtime only repeats the renderers that go through
    // renderRepeatableOrSingle (apps/forms field-renderer): the text-like
    // inputs and textarea. Everything else must not offer it.
    supportedHtmlTypes: ["text", "number", "time", "tel", "email", "textarea"],
    params: [
      {
        name: "min",
        label: "Start with",
        kind: "number",
        defaultValue: 1,
        minValue: 1,
      },
      {
        name: "max",
        label: "Allow up to",
        kind: "number",
        defaultValue: 4,
        minValue: 1,
        atLeastParam: "min",
      },
      // Optional override for the runtime's hardcoded "Add Another" link
      // text. Blank means absent: the editor deletes the key so the runtime
      // fallback applies — it must never store "".
      {
        name: "addAnotherLabel",
        label: '"Add another" link text',
        kind: "text",
        optional: true,
        placeholder: "Add Another",
      },
    ],
  },
  {
    type: "sharedFields",
    label: "Shared Fields",
    scopes: ["step"],
    params: [{ name: "fieldIds", label: "Field IDs", kind: "fieldRefArray" }],
  },
];
