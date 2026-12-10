import { Menu as BaseMenu } from "@base-ui/react/menu";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getRoot } from "lexical";
import { createElement } from "react";
import { EyeSlash } from "@phosphor-icons/react";
import mark from "@phosphor-icons/core/assets/bold/eye-slash-bold.svg?raw";
import { $static } from "@/editor/react";
import { cn } from "../../cn";
import { row } from "../../ui/surface";
import { fieldModule } from "../canvas/field-module";
import { SettingsGroup } from "../canvas/settings-controls";
import { $native } from "../formats/native/native-state";
import { defineField } from "../field";
import { nativeField } from "../native";
import type { AddressLookupConfig } from "./address-lookup";
import type { FieldControlsProps } from "./field-controls";

/** What the canvas says about a hidden question: people never see it, and what fills it. */
export const hiddenHelp =
  "Not shown on the form. An address lookup can fill it with the coordinates of the address the applicant chooses.";

/**
 * A hidden question (#84, #191): the form never shows it and it has no review row, but it is always submitted. An
 * address lookup fills it, as its `coordinates` target, for catchment routing. It holds only its label, id and key.
 */
export const hiddenField = defineField({
  native: nativeField("hidden-answer", { kind: "hidden", valueType: "string" }),
  kind: "hidden-answer",
  label: "Hidden answer",
  untitled: "Unlabelled hidden answer",
  icon: createElement(EyeSlash),
  gutterOffset: 0,
  source: {
    storage: { type: "input", property: "kind", value: "hidden-answer", defaultValue: "text" },
  },
  settings: { read: () => ({}), defaults: {} },
  capabilities: {
    hideLabel: false,
    repeat: false,
    formula: true,
    comparisons: ["IS", "IS_NOT", "CONTAINS", "IS_EMPTY", "IS_NOT_EMPTY"],
  },
  // No box, as people never see one: a note, read out, of what fills it
  draw: () => {
    const note = $static(
      "p",
      "flex items-center gap-2 rounded-sm border-2 border-dashed border-line px-3 py-2 text-16 leading-6 text-muted",
      { "data-drawn": "", "aria-hidden": "false" },
    );

    note.innerHTML = mark.replace("<svg ", '<svg width="18" height="18" aria-hidden="true" ');
    note.append(hiddenHelp);

    return note;
  },
});

/** The label of the address lookup whose coordinates fill the hidden question `id`, if one does. */
export function $fillingLookup(id: string): string | undefined {
  const lookup = $getRoot()
    .getChildren()
    .map((node) => $native(node).question)
    .find(
      (question) =>
        question?.kind === "address-lookup" &&
        // SAFETY: an address lookup's config is the one the contract checked on import.
        (question.config as AddressLookupConfig | undefined)?.targets?.coordinates === id,
    );

  if (!lookup) return;

  const label = $getRoot()
    .getChildren()
    .find((node) => $native(node).owner === lookup.id && $native(node).part === "label");

  return label?.getTextContent().trim() || "Unlabelled address lookup";
}

export function HiddenControls({ m }: FieldControlsProps) {
  const [editor] = useLexicalComposerContext();
  const id = m.fieldId?.id;
  const lookup = id ? editor.getEditorState().read(() => $fillingLookup(id)) : undefined;

  // An item, though it does nothing, so arrow keys reach it and a screen reader reads it out
  return (
    <SettingsGroup>
      <BaseMenu.Item
        disabled
        className={cn(row, "cursor-default leading-5 data-disabled:opacity-100")}
      >
        {lookup
          ? `Not shown on the form. The address lookup “${lookup}” fills it with the coordinates of the address the applicant chooses.`
          : "No address lookup fills it, so you can’t save the form. Undo the change that removed its address lookup, or delete this hidden answer."}
      </BaseMenu.Item>
    </SettingsGroup>
  );
}

/**
 * No insertion: a hidden question needs an address lookup to name it as its coordinates, which the canvas can't set
 * yet, so one only arrives by import.
 */
export const HiddenModule = () => fieldModule({ field: hiddenField, Controls: HiddenControls });
