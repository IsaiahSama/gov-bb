import { $static } from "@/editor/react";
import { $createChoiceInput } from "../canvas/field-nodes";
import { nativeField } from "../native";
import { createElement } from "react";
import { SealCheck } from "@phosphor-icons/react";
import { defineField } from "../field";
import { govbbCheckbox, govbbMarkerLabel } from "../../ui/govbb";
import { choicePresentation } from "./choice-options";
import { fieldModule, type FieldInsertion } from "../canvas/field-module";
import { SettingsGroup } from "../canvas/settings-controls";
import { InputStatus, InputHints, InputEnd, type FieldControlsProps } from "./field-controls";
import { OptionValues } from "./choice-options-controls";

/**
 * One checkbox that submits its option's value, as a string: a declaration or consent tick (#190). The contract allows
 * single selection on checkboxes only with one option, so a second option is refused, in the block menu and at export
 * (oneCheckbox, #242).
 */
export const declarationField = defineField({
  native: nativeField("declaration", {
    kind: "choice",
    valueType: "string",
    config: { selection: "single", presentation: "checkboxes" },
  }),
  kind: "declaration",
  label: "Declaration",
  untitled: "Unlabelled declaration",
  icon: createElement(SealCheck),
  gutterOffset: 3,
  source: {
    choice: true,
    storage: {
      type: "option",
      property: "kind",
      value: "declaration",
      defaultValue: "checkboxes",
    },
  },
  settings: { read: (raw) => ({ required: !!raw.required }), defaults: { required: true } },
  capabilities: {
    hideLabel: true,
    repeat: false,
    formula: true,
    comparisons: ["IS", "IS_NOT", "IS_EMPTY", "IS_NOT_EMPTY"],
  },
  choice: choicePresentation({
    kind: "declaration",
    multiple: false,
    classes: {
      dom: "pb-2",
      card: "relative flex max-w-full cursor-text items-start gap-4",
      add: "pt-3",
    },
    rowClass: "items-start gap-4",
    textClass: govbbMarkerLabel,
    optionalClass: govbbMarkerLabel,
    marker: () => $static("span", govbbCheckbox),
  }),
  turnInto: { group: "choice", order: 3, create: () => $createChoiceInput("declaration")[0]! },
});

function DeclarationControls({ m, a }: FieldControlsProps) {
  return (
    <SettingsGroup>
      <InputStatus m={m} />
      <InputHints m={m} a={a} />
      <OptionValues m={m} a={a} />
      <InputEnd m={m} a={a} />
    </SettingsGroup>
  );
}

/** The standard declaration agreed on #2920 (apps/api declaration-wording.spec.ts). */
const standardOption =
  "I confirm that the information I have provided is true and correct to the best of my knowledge.";

export const declarationInsertion: FieldInsertion = {
  id: "DECLARATION",
  order: 15,
  keywords: "declaration, confirm, consent, agree",
  create: () => $createChoiceInput("declaration", declarationField.defaults, [standardOption]),
  question: {
    description: "One checkbox people tick to confirm or agree. It submits the option's value.",
    label: "Agreement",
    options: [standardOption],
  },
  answer: {
    description:
      "One checkbox with no question label. Use it under an existing label: every GovBB field needs a visible label.",
    options: [standardOption],
  },
};

export const DeclarationModule = () =>
  fieldModule({
    field: declarationField,
    insertion: declarationInsertion,
    Controls: DeclarationControls,
  });
