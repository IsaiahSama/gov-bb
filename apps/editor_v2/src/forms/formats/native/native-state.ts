import { $getState, $setState, createState, type LexicalNode } from "lexical";
import type {
  AnyPlacedForm,
  AnyFormBlock,
  QuestionBase,
  QuestionOption,
  PageBlock,
  ContentBase,
  LogicBlock,
  CalculatedBlock,
} from "./schema/types";
import { v2 } from "./schema/engine";

/** Native identities are independent of Markdown anchors and Lexical session keys. */
export type NativeNodeData = {
  version?: 1;
  form?: Omit<AnyPlacedForm, "title" | "steps" | "logic" | "calculated">;
  page?: Omit<PageBlock, "title" | "description">;
  question?: Omit<QuestionBase, "label" | "hint" | "options">;
  option?: { id: string; value: string | number | boolean; visible?: boolean; disabled?: boolean };
  options?: QuestionOption[];
  content?: Omit<ContentBase, "content">;
  logic?: LogicBlock;
  calculated?: CalculatedBlock;
  owner?: string;
  part?: "label" | "hint" | "input" | "option" | "list-item" | "list-content";
  // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- hintShape is a persisted Markdown metadata key; renaming would discard saved hint representation.
  hintShape?: "rich" | "blocks";
  hintOwner?: string;
  listItem?: { id: string; visible?: boolean };
  container?: string;
  // The choice question a block sits under itself, not its last option, which it shows nested under (#296)
  under?: string;
};

export const nativeState = createState("native", {
  parse: (value): NativeNodeData =>
    // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- NodeState retains incomplete native metadata so drafts stay editable; validateFormDefinition, not this storage parser, authorizes export.
    value && typeof value === "object" && !Array.isArray(value) ? (value as NativeNodeData) : {},
});

export const $native = (node: LexicalNode): NativeNodeData => $getState(node, nativeState);

/** Unlike legacy settings, an explicit false is data. Only undefined removes a property. */
export function $setNative<T extends LexicalNode>(node: T, patch: Partial<NativeNodeData>): T {
  return $setState(node, nativeState, (previous) => {
    const next = { ...previous };

    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) Reflect.deleteProperty(next, key);
      else Object.assign(next, { [key]: structuredClone(value) });
    }

    return next;
  });
}

export const nativeBlockId = (state: NativeNodeData): string | undefined =>
  state.question?.id ??
  state.page?.id ??
  state.content?.id ??
  state.logic?.id ??
  state.calculated?.id;

/**
 * The question a block's id makes it a statement of: `<question>-statements` or `<question>-statements-<digits>`. A
 * ticked one-option checkbox's email row lists the blocks so named on its page (#294, submission-summary's
 * `statementsText`).
 */
export function statementOf(id: string) {
  const match = /^(.+)-statements(-\d+)?$/.exec(id);

  return match && { question: match[1]!, suffix: match[2] ?? "" };
}

/**
 * Whether the email lists the statements of the question whose label is at `label`: it does for a one-option
 * checkbox (#373). Its answers are the ones after its label, up to its next label: a question nested under one of its
 * options sits among them.
 */
export function listsStatements(natives: readonly NativeNodeData[], label: number) {
  const { owner } = natives[label]!,
    next = natives.findIndex(
      (native, index) => index > label && native.part === "label" && native.owner === owner,
    ),
    answers = natives
      .slice(label + 1, next < 0 ? undefined : next)
      .filter((native) => native.owner === owner && native.question);

  return !!answers[0] && v2.isOneOptionCheckbox({ ...answers[0].question!, options: answers });
}

/**
 * For each block among a question's statements, the index of the question's label (#353). They are the page blocks
 * directly above the label, from the first named as its statement, of a question whose email lists them. A block held
 * in an inset or details is in that block's text, so it is passed over; any other block ends them.
 */
export function statementRuns(natives: readonly NativeNodeData[]) {
  const labels: (number | undefined)[] = [];

  let run: number[] = [];

  natives.forEach(({ container, content, owner, part }, index) => {
    if (part === "label" && owner && listsStatements(natives, index)) {
      const first = run.findIndex(
        (at) => statementOf(natives[at]!.content!.id)?.question === owner,
      );

      if (first >= 0) for (const at of run.slice(first)) labels[at] = index;
    }

    if (!container) run = content ? [...run, index] : [];
  });

  return labels;
}

export type NativeRawNode = {
  type: string;
  version: number;
  children?: NativeRawNode[];
  $?: { native?: NativeNodeData; [key: string]: unknown };
  [key: string]: unknown;
};

export const rawNative = (node: NativeRawNode): NativeNodeData => node.$?.native ?? {};

export function withNative(node: NativeRawNode, native: NativeNodeData) {
  return { ...node, $: { ...node.$, native: structuredClone(native) } };
}

export function nativeMetadata<T extends AnyFormBlock>(
  block: T,
  ...textKeys: (keyof T)[]
): Omit<T, "label" | "hint" | "options" | "content" | "title" | "description"> {
  const value = structuredClone(block);

  for (const key of textKeys) delete value[key];

  return value;
}
