import { Menu as BaseMenu } from "@base-ui/react/menu";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { $getRoot } from "lexical";
import { cn } from "../../cn";
import { row } from "../../ui/surface";
import { $native } from "../formats/native/native-state";
import { isExpressionBound } from "../settings/define-setting";
import { FIELD_WIDTHS } from "../model/field-settings";
import { SettingsGroup, Switch, Pick, useStore } from "../canvas/settings-controls";
import {
  InputStatus,
  InputHints,
  RepeatAnswer,
  InputEnd,
  type FieldControlsProps,
} from "./field-controls";
import { useId, useState } from "react";
import { Input } from "../../ui/input";
import { positiveIncrementError } from "./field-increments";

export function NumberControls({ m, a }: FieldControlsProps) {
  return (
    <SettingsGroup>
      <InputStatus m={m} />
      <NumberIncrement />
      <InputHints m={m} a={a} />
      {m.header && (
        <Switch label="Default answer" on="hasDefaultAnswer" value="defaultAnswer" type="number" />
      )}
      <Switch label="Min number" on="hasMinNumber" value="minNumber" type="number" />
      <Switch label="Max number" on="hasMaxNumber" value="maxNumber" type="number" />
      <ExpressionBounds id={m.fieldId?.id} />
      <Switch
        label="Max decimal places"
        on="hasMaxDecimalPlaces"
        value="maxDecimalPlaces"
        type="number"
      />
      <RepeatAnswer m={m} a={a} />
      {m.header && (
        <Pick label="Field width" value="width" options={FIELD_WIDTHS} fallback="long" />
      )}
      <InputEnd m={m} a={a} />
    </SettingsGroup>
  );
}

/**
 * A bound on another answer or a calculation (#272), such as an end year after the start year: the canvas has no
 * control to build one, so it says what the bound is and keeps it as it is. A Min or Max number set beside it is a
 * rule of its own, so the answer must meet both.
 */
export function $expressionBoundNotes(id: string): string[] {
  const nodes = $getRoot().getChildren();
  const question = nodes.map((node) => $native(node).question).find((item) => item?.id === id);

  const label = (answer: string) =>
    nodes
      .find((node) => $native(node).owner === answer && $native(node).part === "label")
      ?.getTextContent()
      .trim() || answer;

  return (question?.validation ?? []).flatMap((rule) =>
    (rule.type === "minimum" || rule.type === "maximum") && isExpressionBound(rule)
      ? [
          `${rule.type === "minimum" ? "Min" : "Max"} number: ${
            rule.inclusive === false
              ? rule.type === "minimum"
                ? "more than"
                : "less than"
              : rule.type === "minimum"
                ? "at least"
                : "at most"
          } ${
            // oxlint-disable-next-line anti-slop/no-runtime-typeof -- isExpressionBound checked that the value is an object.
            typeof rule.value === "object" && "answer" in rule.value
              ? `the answer to “${label(rule.value.answer)}”`
              : "a calculation"
          }. The canvas keeps it, but can’t change it yet. Turning on ${
            rule.type === "minimum" ? "Min" : "Max"
          } number adds a second limit, and both apply.`,
        ]
      : [],
  );
}

function ExpressionBounds({ id }: { id: string | undefined }) {
  const [editor] = useLexicalComposerContext();
  const notes = id ? editor.getEditorState().read(() => $expressionBoundNotes(id)) : [];

  // Items, though they do nothing, so arrow keys reach them and a screen reader reads them out (as hidden.tsx)
  return notes.map((note) => (
    <BaseMenu.Item
      key={note}
      disabled
      className={cn(row, "cursor-default leading-5 data-disabled:opacity-100")}
    >
      {note}
    </BaseMenu.Item>
  ));
}

function NumberIncrement() {
  const { settings, set } = useStore();
  const [draft, setDraft] = useState<string | null>(null);
  const id = useId();
  const text = draft ?? (settings.step === undefined ? "" : String(settings.step));
  const value = text.trim() ? Number(text) : undefined;
  const error = positiveIncrementError(value);

  const update = (next: string) => {
    setDraft(next);
    const value = next.trim() ? Number(next) : undefined;

    if (!positiveIncrementError(value)) set({ step: value });
  };

  return (
    <div
      className="px-3.5 py-1.5"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          setDraft(null);

          return;
        }

        event.stopPropagation();
      }}
    >
      <label htmlFor={id} className="block pb-1 text-14">
        Increment
      </label>

      <Input
        size="sm"
        id={id}
        type="text"
        inputMode="decimal"
        value={text}
        placeholder="Default"
        aria-invalid={!!error}
        aria-describedby={error ? id + "-error" : undefined}
        onChange={(event) => update(event.target.value)}
      />

      {error && (
        <p id={id + "-error"} className="pt-1 text-12 text-error">
          {error}
        </p>
      )}
    </div>
  );
}
