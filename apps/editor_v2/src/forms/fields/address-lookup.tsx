import { $drawInputBox } from "../canvas/drawn-input";
import { nativeField } from "../native";
import { createElement } from "react";
import { MagnifyingGlass } from "@phosphor-icons/react";
import search from "@phosphor-icons/core/assets/bold/magnifying-glass-bold.svg?raw";
import { defineField } from "../field";
import type { Settings } from "../model/settings";
import { widthIssues, nonRepeatableIssues } from "./field-setting-checks";
import { $createDrawnInput } from "../canvas/field-nodes";
import { fieldModule, type FieldInsertion } from "../canvas/field-module";
import { AddressLookupControls } from "./address-lookup-controls";
import { characterLimits } from "./field-rule-settings";
import type { v2 } from "../formats/native/schema/engine";

export type AddressLookupConfig = NonNullable<
  Extract<v2.Question, { kind: "address-lookup" }>["config"]
>;

export type AddressLookupSettings = { required: boolean; width?: string };

export const readAddressLookupSettings = (raw: Settings): AddressLookupSettings => ({
  required: !!raw.required,
  width: typeof raw.width === "string" ? raw.width : undefined,
});

export const addressLookupField = defineField({
  native: nativeField("address-lookup", {
    kind: "address-lookup",
    valueType: "string",
    // The questions a chosen address fills (#84) follow a rename or copy, as every reference does (#41)
    references: (block, visit) => {
      // SAFETY: this module claims address-lookup questions, whose config the contract checked.
      const config = block.config as AddressLookupConfig | undefined;

      if (!config?.targets) return block;

      const targets = Object.entries(config.targets).map(([slot, id]) => [
        slot,
        visit({ kind: "question", id, path: ["config", "targets", slot] }),
      ]);

      return { ...block, config: { ...config, targets: Object.fromEntries(targets) } };
    },
  }),
  kind: "address-lookup",
  label: "Address lookup",
  untitled: "Unlabelled address lookup",
  icon: createElement(MagnifyingGlass),
  gutterOffset: 0,
  source: {
    storage: { type: "input", property: "kind", value: "address-lookup", defaultValue: "text" },
  },
  settings: {
    read: readAddressLookupSettings,
    defaults: {
      width: "long",
      hasMinCharacters: true,
      minCharacters: 5,
      ref: "components/address-lookup",
      sourceFieldId: "address-lookup",
      sourceLabel: "Address",
      errors: {
        required: "Address is required",
        minLength: "Address must be at least 5 characters",
      },
      required: true,
    },
    own: characterLimits,
  },
  capabilities: {
    hideLabel: true,
    repeat: false,
    width: "long",
    formula: true,
    comparisons: [
      "IS",
      "IS_NOT",
      "CONTAINS",
      "DOES_NOT_CONTAIN",
      "STARTS_WITH",
      "DOES_NOT_START_WITH",
      "ENDS_WITH",
      "DOES_NOT_END_WITH",
      "IS_EMPTY",
      "IS_NOT_EMPTY",
    ],
  },
  draw: () => $drawInputBox({ svg: search, help: "Address lookup" }),
  validate: (_settings, raw, where) => [
    ...widthIssues(raw, where),
    ...nonRepeatableIssues(raw, where),
  ],
});

export const addressLookupInsertion: FieldInsertion = {
  id: "ADDRESS_LOOKUP",
  order: 11,
  keywords: "address, search",
  create: () => [$createDrawnInput("address-lookup", addressLookupField.defaults)],
  question: {
    description: "People search for an address and submit one text answer.",
    label: "Address",
  },
  answer: { description: "An address search box under an existing question label." },
};

export const addressLookupEntry = {
  id: addressLookupInsertion.id,
  title: addressLookupField.label,
  icon: addressLookupField.icon,
  kind: addressLookupField.kind,
  keywords: addressLookupInsertion.keywords,
  create: addressLookupInsertion.create,
  description: addressLookupInsertion.answer.description,
};

export const AddressLookupModule = () =>
  fieldModule({
    field: addressLookupField,
    insertion: addressLookupInsertion,
    Controls: AddressLookupControls,
  });
