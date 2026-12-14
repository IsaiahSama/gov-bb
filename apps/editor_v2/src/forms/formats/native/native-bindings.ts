import type { SerializedEditorState, SerializedLexicalNode } from "lexical";
import { validatePageSettings } from "../../model/pages";
import type { FormEditorDefinition } from "../../definition";
import { resolveNativeContent, resolveNativeField, type NativeContentBlock } from "../../native";
import type {
  AnyFormDefinition,
  AnyFormBlock,
  ContentBase,
  QuestionBase,
  RichText,
  PageBlock,
} from "./schema/types";
import { nativeSemanticEqual } from "./schema/semantics";
import {
  nativeFormFromBlocks,
  nativePlacedForm,
  nativePlacedSteps,
  visitNativeBlockReferences,
} from "./schema/references";
import {
  nativeRefElement,
  nativeRefFits,
  nativeRefKnown,
  nativeRefParses,
  nativeRefQuestion,
} from "./schema/component-refs";
import type { NativeDiagnostic } from "./schema/diagnostics";
import {
  listsStatements,
  nativeMetadata,
  rawNative,
  statementOf,
  statementRuns,
  withNative,
  type NativeRawNode,
  type NativeNodeData,
} from "./native-state";
import {
  nativeElement,
  nativeTextToNodes,
  nodesToNativeText,
  NativeTextError,
} from "./native-text";
import { nativeQuestionSettings, optionsShownByRule } from "./native-settings";
import { nativeFormSettings } from "./native-form-settings";
import { $withDefaultMessages } from "./native-field-controls";
import { isAuthoredMessage } from "../../model/validation-messages";

export class NativeBindingError extends Error {
  constructor(readonly diagnostic: NativeDiagnostic) {
    super(diagnostic.message);
  }
}

function fail(message: string, blockId?: string, path: (string | number)[] = []): never {
  throw new NativeBindingError({
    code: "native-binding",
    severity: "error",
    message,
    path,
    ...(blockId && { blockId }),
  });
}

/** Why a question label with no answer right under it isn't saved: export refuses it, and its menu says so (#363). */
export const strayLabel =
  "This question has no answer right under it. Put one there, or undo your change.";

/**
 * What an older draft's choice may still hold that a v2 definition has no place for (#84): a default answer, or a
 * dropdown's placeholder. The canvas no longer offers either (#193). Export refuses the question, and its menu says
 * the same and offers to remove it with `patch`.
 */
export function unheldSetting(
  question: Pick<QuestionBase, "kind" | "default" | "config"> | undefined,
) {
  if (question?.kind !== "choice") return;

  if (question.default !== undefined)
    return {
      problem: "A choice can't have a default answer. Remove it to save this question.",
      action: "Remove default answer",
      patch: { hasDefaultAnswer: undefined, defaultAnswer: undefined },
    };

  if (Object.hasOwn(Object(question.config), "placeholder"))
    return {
      problem: "A dropdown can't have placeholder text. Remove it to save this question.",
      action: "Remove placeholder",
      patch: { placeholder: undefined },
    };
}

/** The question a hint's line or block belongs to: a text hint's line is owned by it, a hint's block names it. */
const hintOf = ({ hintOwner, part, owner }: NativeNodeData) =>
  hintOwner ?? (part === "hint" ? owner : undefined);

const movedOut = (kind = "") =>
  `This ${blockNames.get(kind) ?? "block"} has moved out of its question's hint. Undo your change.`;

/**
 * Why export refuses a line or block of a hint whose question has gone, its answer deleted or its id changed (#349).
 * The block menu asks too, so it says the same (#376).
 */
export function hintGone<T>(nodes: readonly T[], node: T, native: (node: T) => NativeNodeData) {
  const own = native(node),
    question = hintOf(own);

  if (question && !nodes.some((n) => native(n).question?.id === question))
    return `This ${own.hintOwner ? (blockNames.get(own.content?.kind ?? "") ?? "block") : "text"} is the hint of a question that isn't on this form any more. Undo your change.`;
}

/**
 * Why export refuses a line or block of a hint that has moved out of it, into the form's text (#349). A hint sits
 * between its question's label and its first answer; with no label, the question starts at its answer, as on the
 * canvas, so every line of its hint is outside it (#368). The block menu asks too, so it says the same (#376).
 */
export function hintMoved<T>(nodes: readonly T[], node: T, native: (node: T) => NativeNodeData) {
  const question = hintOf(native(node));

  if (!question) return;

  const members = nodes.filter((n) => native(n).owner === question),
    answer = members.find((n) => native(n).question),
    start = members.find((n) => native(n).part === "label") ?? answer,
    at = (n?: T) => (n ? nodes.indexOf(n) : -1);

  if (at(node) < at(start) || at(node) > at(answer)) return movedOut(native(node).content?.kind);
}

/**
 * Why export refuses a list's line that has moved into another question's hint (#321). Export writes a list whole,
 * where its introduction is, or with none its first line, so a line in another hint from that has left its list. The
 * block menu asks too, so it says the same (#380).
 */
export function hintLeft<T>(nodes: readonly T[], node: T, native: (node: T) => NativeNodeData) {
  const { part, owner, hintOwner } = native(node);

  if (part !== "list-item") return;

  const head =
    nodes.find((n) => native(n).owner === owner && native(n).part === "list-content") ??
    nodes.find((n) => native(n).owner === owner);

  if (head && native(head).hintOwner !== hintOwner) return movedOut("list");
}

/**
 * Why export refuses a list's introduction that isn't right above its first item (#362). Authoring removes an empty
 * one parted from its lines; one with text has nowhere to go. The block menu asks too, so it says the same.
 */
export function introParted<T>(nodes: readonly T[], node: T, native: (node: T) => NativeNodeData) {
  const { part, owner } = native(node);

  if (part !== "list-content") return;

  const first = nodes.find((n) => native(n).owner === owner && native(n).part === "list-item");

  if (first && nodes[nodes.indexOf(node) + 1] !== first)
    return "A list's introduction has to sit right above its first item. Undo your change.";
}

/**
 * Why export refuses a block right under a list's nested item (#392). Layout names only the list, and a block under a
 * list sits a level under its first line, as under any block, so it would reload a level out. A hint's block has no
 * layout, so in a hint no block can sit under its list, nested item or not: it would reload at the hint's level
 * (#399). The block menu asks too, so it says the same.
 */
export function underNestedItem<T>(
  nodes: readonly T[],
  node: T,
  native: (node: T) => NativeNodeData,
  depthOf: (node: T) => number,
) {
  const depth = depthOf(node),
    { hintOwner } = native(node);

  // A text hint's line is written in its question's hint, and is never under a block
  if (!depth || native(node).part === "hint") return;

  const host = nodes.slice(0, nodes.indexOf(node)).findLast((n) => depthOf(n) < depth);

  if (!host) return;

  const list = native(host).content;

  if (list?.kind !== "list" || native(node).content?.id === list.id) return;

  if (hintOwner || native(host).hintOwner)
    // A hint's block moved out of its hint, or a line out of its list, is refused as that (#349, #321)
    return hintOwner &&
      native(host).hintOwner === hintOwner &&
      !hintMoved(nodes, node, native) &&
      !hintLeft(nodes, node, native)
      ? "A hint's block can't sit under a list in the hint. Move it out from under the list, or undo your change."
      : undefined;

  if (depthOf(host) > depthOf(nodes.find((n) => native(n).content?.id === list.id)!))
    return "A block can't sit under a list's nested item. Move it out from under the item, or undo your change.";
}

/**
 * Why export refuses a block under one its details or inset or warning text holds (#340): layout can't name a held
 * block, so nothing can go under one. `containers` is heldBlocks'. The block menu asks too, so it says the same (#400).
 */
export function underHeld<T>(
  nodes: readonly T[],
  node: T,
  native: (node: T) => NativeNodeData,
  depthOf: (node: T) => number,
  containers: ReadonlyMap<T, string>,
) {
  const depth = depthOf(node);

  if (!depth || containers.has(node) || native(node).hintOwner) return;

  const host = nodes.slice(0, nodes.indexOf(node)).findLast((n) => depthOf(n) < depth),
    holder = host && containers.get(host);

  // A held list's nested item is its own line, written with the list
  if (!holder || native(node).content?.id === native(host).content?.id) return;

  return nodes.some(
    (n) => native(n).content?.id === holder && native(n).content!.kind === "callout",
  )
    ? "Inset and warning text can't hold a block under one of its paragraphs. Undo your change."
    : "Details can't hold a block under another of its blocks. Undo your change.";
}

/**
 * The blocks each details or callout holds, by its id, and those it can't hold where they are, by its kind: between two
 * held ones (#273), or at the end of a hint's, which can't place them under it (#350). Export and the block menu both
 * ask, so they say the same of a content block. A stray label between two held ones is refused as a label, which the
 * menu says instead.
 */
export function heldBlocks<T>(
  nodes: readonly T[],
  native: (node: T) => NativeNodeData,
  depthOf: (node: T) => number,
) {
  const containers = new Map<T, string>(),
    misplaced = new Map<T, string>();

  const ancestors: {
    id: string;
    depth: number;
    kind: string;
    hint: boolean;
    free: T[];
    foreign: T[];
  }[] = [];

  for (const node of nodes) {
    const depth = depthOf(node),
      { content, part, container, hintOwner } = native(node),
      // A question starts at its label line
      label = part === "label";

    while (ancestors.length && ancestors.at(-1)!.depth >= depth) ancestors.pop();

    const holder = ancestors.at(-1),
      holds =
        !label &&
        !!content &&
        (holder?.kind === "callout"
          ? ["paragraph"]
          : ["paragraph", "heading", "list", "callout"]
        ).includes(content.kind);

    // A held block that Turn into made a kind its container can't hold is placed like an unmarked one (#291).
    // One a level deeper sits under another block, not in the container, even when Turn into made that block a kind
    // that holds nothing (#340). A hint's callout or details holds its hint's lines under it, the last one too: a
    // hint's block can't sit under another, so the line would leave it (#350)
    if (holder && depth === holder.depth + 1 && (container || holder.hint) && holds) {
      containers.set(node, holder.id);
      // A line the author adds between two held ones, or the half of one split with Enter, is held too (#273)
      holder.free.forEach((line) => containers.set(line, holder.id));
      holder.foreign.forEach((block) => misplaced.set(block, holder.kind));
    } else if (holder && depth === holder.depth + 1 && (content || label)) {
      if (holds) holder.free.push(node);
      // A hint's callout or details can't hold it, nor place it under itself: refused, not moved out (#350). A label
      // there is refused as a label with no answer (#339)
      else if (holder.hint && !label && content?.kind !== "question-label")
        misplaced.set(node, holder.kind);
      else holder.foreign.push(node);
    }

    if (content?.kind === "expandable" || content?.kind === "callout")
      ancestors.push({
        id: content.id,
        depth,
        kind: content.kind,
        hint: !!hintOwner,
        free: [],
        foreign: [],
      });
  }

  return { containers, misplaced };
}

/** Why export refuses a block its details or callout (`holder`, by kind) can't hold where it is. */
export function misplacedReason(holder: string | undefined, { content, part }: NativeNodeData) {
  if (!holder) return;

  const name = part === "label" ? "question" : (blockNames.get(content!.kind) ?? "block");

  return holder === "callout"
    ? `Inset and warning text hold only paragraphs. Move this ${name} below the last paragraph.`
    : `Details can't hold ${name === "details block" ? "another" : "this"} ${name}. Move it below the details' last block.`;
}

/**
 * Why export refuses a block moved into a question's text hint while a rule, or a statement's email, still names it
 * (#390). In the hint it is that hint's text, with no id of its own, so nothing can name it. A statement turned into a
 * block there keeps its id, but the email lists only the statements on its page, not a hint's (#397). The block menu
 * asks too, so it says the same.
 */
export function hintNamed<T>(nodes: readonly T[], node: T, native: (node: T) => NativeNodeData) {
  const { part, content, hintOwner } = native(node);

  if (!content || (part !== "hint" && !hintOwner)) return;

  // A hint's block moved out of its hint, or a line out of its list, is refused as that, by its question (#349, #321)
  if (hintOwner && (hintMoved(nodes, node, native) || hintLeft(nodes, node, native))) return;

  let named = false;

  // A hint's block has its own id, which a rule can name
  if (part === "hint")
    for (const n of nodes) {
      const { logic } = native(n);

      if (logic)
        visitNativeBlockReferences(logic, (reference) => {
          named ||= reference.kind === "block" && reference.id === content.id;
        });
    }

  if (named)
    return `This ${blockNames.get(content.kind) ?? "block"} has moved into its question's hint, but a rule still names it. Undo your change, or change the rule.`;

  // A statement is named by its id too, in the email of the question it's for (#294, #353)
  if (statementOf(content.id))
    return "This statement has moved into its question's hint, where the submission email can't list it. Undo your change.";
}

/**
 * Why export refuses a question whose answer is on a Check your answers, confirmation or result page, which hold only
 * content (#389). Its label and hint go with it. The block menu asks too, so it says the same.
 */
export function askedOnPage<T>(nodes: readonly T[], node: T, native: (node: T) => NativeNodeData) {
  const own = native(node),
    question = own.question?.id ?? (own.part === "label" ? own.owner : hintOf(own)),
    answer = question ? nodes.findIndex((n) => native(n).question?.id === question) : -1,
    page = answer < 0 ? undefined : nodes.slice(0, answer).findLast((n) => native(n).page),
    role = page && native(page).page?.role;

  if (role === "review" || role === "confirmation" || role === "result")
    return `A ${role === "review" ? "Check your answers" : role} page can't ask questions. Move this question to another page, or delete it.`;
}

/**
 * Why export refuses a choice asked with every option hidden (#387): a rule shows one of them, which the canvas can't
 * draw under a hidden question, or it came that way. The block menu asks too, so it says the same.
 */
export function optionsHidden<T>(
  nodes: readonly T[],
  node: T,
  native: (node: T) => NativeNodeData,
) {
  const { owner } = native(node),
    options = nodes.filter((n) => owner && native(n).owner === owner && native(n).option);

  if (
    !options.length ||
    options.some((n) => native(n).option!.visible !== false) ||
    native(options[0]!).question?.visible === false
  )
    return;

  return optionsShownByRule(nodes, owner!, native).size
    ? "Every option of this question is hidden, and a rule shows one of them, so until it does people would see the question with nothing to choose. Show one of its options, or hide the question."
    : "Every option of this question is hidden, so people would see it with nothing to choose. Show one of its options, or hide the question.";
}

/**
 * Why export refuses a declaration with more than one option (#242): the contract allows single selection on checkboxes
 * only with one. The block menu says the same, and Turn into offers Declaration only where it holds.
 */
export const oneCheckbox = (kind: string, options: number) =>
  kind === "declaration" && options > 1
    ? "A declaration has one checkbox. Use Checkboxes for more."
    : undefined;

const properties = (type: string, property?: string, value?: string) => ({
  type,
  ...(property && { [property]: value }),
});

const data = (
  node: NativeRawNode,
  native: NativeNodeData,
  id: string,
  depth = 0,
): NativeRawNode & { $: NonNullable<NativeRawNode["$"]> } => ({
  ...withNative(node, native),
  $: { ...node.$, native: structuredClone(native), id, depth },
});

type ListItem = { id: string; content: RichText; visible?: boolean; items?: ListItem[] };

const rawSettings = (node: NativeRawNode): Record<string, unknown> =>
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Lexical NodeState retains raw authored settings; assertOwnedRaw and validateFormDefinition reject unsupported data at export.
  (node.$?.settings ?? {}) as Record<string, unknown>;

const plain = (node: NativeRawNode): string =>
  node.type === "linebreak"
    ? "\n"
    : typeof node.text === "string"
      ? node.text
      : (node.children ?? []).map(plain).join("");

const editorSettings = [
  "field",
  "sourceKey",
  "sourceExplicit",
  "sourceFieldId",
  "sourceLabel",
  "sourcePreset",
  "ref",
  "folded",
  "logicVersion",
];

const questionSettings = new Set([
  ...editorSettings,
  "fieldId",
  "required",
  "hidden",
  "hideLabel",
  "isDisabled",
  "hasDefaultAnswer",
  "defaultAnswer",
  "width",
  "placeholder",
  "mask",
  "fieldArray",
  "errors",
  "optionValue",
  "sourceOptionValue",
  "nativeOptions",
  "nativeGroups",
  "groups",
]);

const builtInQuestions = new Set([
  "text",
  "long-text",
  "email",
  "phone",
  "number",
  "time",
  "date",
  "choice",
  "boolean",
  "file",
  "address-lookup",
  "opening-hours",
]);

const builtInContents = new Set([
  "paragraph",
  "question-label",
  "heading",
  "callout",
  "list",
  "expandable",
]);

const blockNames = new Map([
  ["heading", "heading"],
  ["list", "list"],
  ["callout", "inset or warning text"],
  ["expandable", "details block"],
  // A question with no answer yet
  ["question-label", "question"],
]);

function assertOwnedRaw(node: NativeRawNode, settings: ReadonlySet<string>, blockId: string) {
  for (const key of Object.keys(rawNative(node)))
    if (
      ![
        "version",
        "form",
        "page",
        "question",
        "option",
        "options",
        "content",
        "logic",
        "calculated",
        "owner",
        "part",
        "hintShape",
        "hintOwner",
        "listItem",
        "container",
        "under",
      ].includes(key)
    )
      fail(`This block's native ${key} state has no form representation`, blockId, ["native", key]);

  for (const key of Object.keys(node.$ ?? {}))
    if (
      ![
        "native",
        "id",
        "depth",
        "settings",
        "index",
        "listIndex",
        "listEnd",
        "sourceAnchor",
        "nativeSourceDepth",
      ].includes(key)
    )
      fail(`This block's ${key} state has no native form representation`, blockId, ["state", key]);

  for (const key of Object.keys(rawSettings(node)))
    if (!settings.has(key))
      fail(`This block's ${key} setting has no native form representation`, blockId, [
        "settings",
        key,
      ]);

  const properties = new Set([
    "type",
    "version",
    "children",
    "$",
    "direction",
    "format",
    "indent",
    "tag",
    "kind",
    "widget",
    "index",
    "textFormat",
    "textStyle",
  ]);

  for (const key of Object.keys(node))
    if (!properties.has(key))
      fail(`This block's ${key} property has no native form representation`, blockId, [key]);

  if (node.direction || (node.format && node.format !== 0) || node.indent)
    fail("This block's text alignment or direction has no native form representation", blockId);
}

/** Lower blocks directly for registry fragments and page insertion through installed module handlers. */
export function nativeBlocksToSerialized(
  blocks: readonly AnyFormBlock[],
  definition: FormEditorDefinition,
): NativeRawNode[] {
  function importQuestion(question: QuestionBase, fieldKind: string): SerializedLexicalNode[] {
    const field = definition.fields.find((field) => field.kind === fieldKind);

    if (!field?.native)
      return fail(`Install the ${fieldKind} field to import this question`, question.id);
    const metadata = nativeMetadata(question, "label", "hint", "options");

    // A key equal to the id is no key: it follows the id when the id is renamed (#41)
    if (metadata.key === metadata.id) delete metadata.key;

    const labelNode = data(
      nativeElement("question", nativeTextToNodes(question.label)),
      { owner: question.id, part: "label" },
      `label:${question.id}`,
    );

    if (question.parts?.label?.visible !== undefined)
      labelNode.$.settings = { hidden: !question.parts.label.visible };
    const nodes: NativeRawNode[] = [labelNode];

    if (question.hint !== undefined) {
      const structured =
        Array.isArray(question.hint) &&
        question.hint.length > 0 &&
        typeof question.hint[0] === "object" &&
        "type" in question.hint[0] &&
        question.hint[0].type === "content";

      if (structured)
        // SAFETY: hint is rich text or a uniform content-block array; the first item's content discriminator selects the latter.
        for (const hint of question.hint as ContentBase[]) {
          for (const node of lower(hint))
            nodes.push(
              // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- hintShape is a persisted Markdown metadata key; renaming would discard saved hint representation.
              withNative(node, { ...rawNative(node), hintOwner: question.id, hintShape: "blocks" }),
            );
        }
      else
        nodes.push(
          data(
            // SAFETY: the content-block variant was handled above; an empty array is also valid rich text.
            nativeElement("paragraph", nativeTextToNodes(question.hint as RichText)),
            // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- hintShape is a persisted Markdown metadata key; renaming would discard saved hint representation.
            { owner: question.id, part: "hint", hintShape: "rich" },
            `hint:${question.id}`,
          ),
        );
    }

    if (question.parts?.hint?.visible !== undefined)
      for (const node of nodes)
        if (rawNative(node).part === "hint" || rawNative(node).hintOwner === question.id)
          node.$ = {
            ...node.$,
            settings: { ...rawSettings(node), hidden: !question.parts.hint.visible },
          };
    const storage = field.source.storage;
    const settings = nativeQuestionSettings(metadata, definition);

    const input = () =>
      storage.type === "widget"
        ? {
            ...properties(storage.type, storage.property, storage.value),
            version: 1,
          }
        : nativeElement(
            storage.type,
            [],
            properties(storage.type, storage.property, storage.value),
          );

    if (field.source.choice) {
      for (const option of question.options ?? []) {
        const { label, ...optionMetadata } = option;

        const node = data(
          { ...input(), children: nativeTextToNodes(label) },
          { question: metadata, option: optionMetadata, owner: question.id, part: "option" },
          `option:${question.id}:${option.id}`,
        );

        node.$.settings = {
          ...settings,
          optionValue: option.value,
          ...(option.visible !== undefined && { hidden: !option.visible }),
        };
        nodes.push(node);
      }

      if (!question.options?.length) fail("A choice question needs options", question.id);
    } else {
      const node = data(
        input(),
        {
          question: metadata,
          owner: question.id,
          part: "input",
          ...(question.options && { options: question.options }),
        },
        `input:${question.id}`,
      );

      node.$.settings = settings;
      nodes.push(node);
    }

    return nodes;
  }

  function importContent(block: NativeContentBlock, contentKind: string): SerializedLexicalNode[] {
    const content = definition.contents.find((content) => content.kind === contentKind);

    if (!content?.native)
      return fail(`Install the ${contentKind} block to import this content`, block.id);
    const storage = content.source.storage;

    if (block.type === "logic" || block.type === "calculated") {
      const node = data(
        { ...properties(storage.type, storage.property, storage.value), version: 1 },
        { [block.type]: block },
        block.id,
      );

      node.$.settings = { native: block };

      return [node];
    }

    const metadata = nativeMetadata(block, "content");
    // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Module configuration is opaque at this adapter boundary; built-in import validation or the installed module owns its schema.
    const config = (block.config ?? {}) as Record<string, unknown>;

    if (block.kind === "list") {
      // Items read from a context stay in the list's config. The canvas shows one empty line for them, which says
      // where they come from, and can't change them (#271)
      const fromContext = !Array.isArray(config.items);
      // SAFETY: Native import validation checked the list item records before the built-in list renderer lowers them.
      const items = (fromContext ? [] : config.items) as ListItem[];

      if (!fromContext && !items.length) fail("A list needs at least one item", block.id);
      const { items: _items, ...configuration } = config;
      const listMetadata = { ...metadata, config: fromContext ? config : configuration };

      const introduction = data(
        nativeElement("paragraph", nativeTextToNodes(block.content)),
        { content: listMetadata, owner: block.id, part: "list-content" },
        block.id,
      );

      if (block.visible !== undefined) introduction.$.settings = { hidden: !block.visible };

      // An item's own items are the lines one deeper beneath it (#271)
      const line = (item: ListItem | undefined, depth: number) => {
        const node = data(
          nativeElement(
            storage.type,
            nativeTextToNodes(item?.content ?? ""),
            properties(storage.type, storage.property, storage.value),
          ),
          {
            content: listMetadata,
            ...(item && {
              listItem: {
                id: item.id,
                ...(item.visible !== undefined && { visible: item.visible }),
              },
            }),
            owner: block.id,
            part: "list-item",
          },
          item ? `item:${block.id}:${item.id}` : `items:${block.id}`,
          depth,
        );

        if (item?.visible !== undefined || block.visible !== undefined)
          node.$.settings = { hidden: item?.visible === false || block.visible === false };

        return node;
      };

      return [
        introduction,
        ...(fromContext
          ? [line(undefined, 0)]
          : items.flatMap((item) => [
              line(item, 0),
              ...(item.items ?? []).map((child) => line(child, 1)),
            ])),
      ];
    }

    const node = data(
      nativeElement(
        storage.type,
        nativeTextToNodes(block.content),
        properties(storage.type, storage.property, storage.value),
      ),
      { content: metadata },
      block.id,
    );

    if (block.visible !== undefined) node.$.settings = { hidden: !block.visible };

    // An expandable's blocks, and a callout's further paragraphs (#273), sit one level deeper, right after it
    if (
      block.kind !== "expandable" &&
      !(block.kind === "callout" && Array.isArray(config.blocks) && config.blocks.length)
    )
      return [node];
    const { blocks: nested, ...configuration } = config;
    node.$.native = { content: { ...metadata, config: configuration } };

    return [
      node,
      // SAFETY: Native import validation checked expandable.config.blocks before recursively lowering this built-in container.
      ...((nested as ContentBase[]) ?? []).flatMap((child) =>
        lower(child).map((n) => ({
          ...withNative(n, { ...rawNative(n), container: rawNative(n).container ?? block.id }),
          $: {
            ...n.$,
            native: { ...rawNative(n), container: rawNative(n).container ?? block.id },
            depth: Number(n.$?.depth ?? 0) + 1,
          },
        })),
      ),
    ];
  }

  function lower(block: Exclude<AnyFormBlock, PageBlock>): NativeRawNode[] {
    if (block.type === "question") {
      const field = resolveNativeField(block, definition);

      if (!field?.native) return fail(`No installed field handles ${block.kind}`, block.id);

      // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Extension imports expose serialized Lexical nodes; the headless hydration and native export proof validate their full node payloads.
      return field.native.import(block, { importQuestion }) as NativeRawNode[];
    }

    const content = resolveNativeContent(block, definition);

    if (!content?.native)
      return fail(
        `No installed content handles ${block.type === "content" ? block.kind : block.type}`,
        block.id,
      );

    // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Extension imports expose serialized Lexical nodes; the headless hydration and native export proof validate their full node payloads.
    return content.native.import(block, { importContent }) as NativeRawNode[];
  }

  const nodes = blocks.flatMap((block) =>
    block.type === "page" ? nativePageToSerialized(block) : lower(block),
  );

  for (const block of blocks) {
    if (!("layout" in block) || !block.layout) continue;
    const under = block.layout.under;

    const own = nodes.filter((node) => {
      const native = rawNative(node);

      return (
        native.question?.id === block.id ||
        native.content?.id === block.id ||
        native.owner === block.id ||
        native.hintOwner === block.id
      );
    });

    const containers = new Set([block.id]);

    for (const node of nodes)
      if (rawNative(node).container && containers.has(rawNative(node).container!)) {
        if (!own.includes(node)) own.push(node);

        if (rawNative(node).content) containers.add(rawNative(node).content!.id);
      }

    const host =
      "question" in under
        ? nodes.find(
            (node) =>
              rawNative(node).question?.id === under.question &&
              rawNative(node).option?.id === under.option,
          )
        : nodes.findLast((node) => {
            const native = rawNative(node);

            return native.question?.id === under.block || native.content?.id === under.block;
          });

    if (!host || !own.length) continue;

    // A block under a list sits a level under its first line, as under any block: its nested items are deeper (#392)
    const list = rawNative(host).content?.kind === "list" && rawNative(host).content!.id,
      head = (list && nodes.find((node) => rawNative(node).content?.id === list)) || host;

    const shift = Number(head.$?.depth ?? 0) + 1 - Number(own[0]?.$?.depth ?? 0),
      // A choice's last option shows what sits under the question itself, after that option's own blocks (#296)
      itself = "block" in under && rawNative(host).option ? under.block : undefined;

    for (const node of own) {
      nodes.splice(nodes.indexOf(node), 1);
      node.$ = { ...node.$, depth: Number(node.$?.depth ?? 0) + shift };
    }

    if (itself) own[0]!.$ = { ...own[0]!.$, native: { ...rawNative(own[0]!), under: itself } };

    let at = nodes.indexOf(host) + 1;

    const depth = Number(head.$?.depth ?? 0),
      // An option's own block comes before those under its question itself
      before = (node: NativeRawNode) =>
        !itself &&
        !!rawNative(node).under &&
        rawNative(node).under === rawNative(host).question?.id;

    while (nodes[at] && Number(nodes[at]!.$?.depth ?? 0) > depth && !before(nodes[at]!)) at++;
    nodes.splice(at, 0, ...own);
  }

  return nodes;
}

function nativePageToSerialized(block: PageBlock): NativeRawNode[] {
  const page = nativeMetadata(block, "title", "description");
  const start = data({ type: "widget", widget: "page-break", version: 1 }, { page }, block.id);

  const settings: import("../../model/settings").Settings = {
    pageId: block.id,
    ...(block.role === "confirmation"
      ? { confirmation: true }
      : block.role === "review"
        ? { pageType: "check-answers" }
        : block.role !== "questions"
          ? { pageType: block.role }
          : {}),
  };

  if (block.visible !== undefined) settings.hidden = !block.visible;

  if (block.navigation?.nextLabel !== undefined) settings.button = block.navigation.nextLabel;

  if (block.navigation?.backLabel !== undefined) settings.backButton = block.navigation.backLabel;

  if (block.repeat)
    settings.repeatable = {
      min: block.repeat.min,
      ...(block.repeat.max !== undefined && { max: block.repeat.max }),
      addAnotherLabel: block.repeat.addLabel,
      ...(block.repeat.itemLabel !== undefined && { instanceLabel: block.repeat.itemLabel }),
    };

  start.$.settings = settings;

  return [
    start,
    data(
      nativeElement("page-title", nativeTextToNodes(block.title)),
      { owner: block.id },
      `title:${block.id}`,
    ),
    ...(block.description !== undefined
      ? [
          data(
            nativeElement("page-description", nativeTextToNodes(block.description)),
            { owner: block.id },
            `description:${block.id}`,
          ),
        ]
      : []),
  ];
}

/** The service-name node owns the first page boundary in a complete editor document. */
export function nativeFormToSerialized(
  form: AnyFormDefinition,
  definition: FormEditorDefinition,
): SerializedEditorState {
  const {
    title: formTitle,
    steps: _,
    logic: __,
    calculated: ___,
    ...formMetadata
  } = nativePlacedForm(form);

  const placed = nativePlacedSteps(form),
    back = nativeFormFromBlocks(
      { ...formMetadata, title: formTitle, steps: [] },
      placed.flatMap(({ elements, ...page }) => [page, ...elements]),
    );

  // The canvas shows rules and values in page order: refuse one it can't place in order, where it is (#43)
  for (const key of ["logic", "calculated"] as const)
    form[key]?.forEach((item, index) => {
      const again = back[key]?.[index];

      if (again?.id !== item.id || again.scope !== item.scope)
        fail(
          "The canvas can't place this in its order: list rules and values in page order.",
          item.id,
          [key, index],
        );
    });

  // Each page lowers to a page boundary followed by its elements, so the editing document stays flat (#42), and
  // form-level logic and calculated values follow the page the canvas places them on (#43)
  const [firstPage, ...body] = placed.flatMap(({ elements, ...page }) =>
    nativeBlocksToSerialized([page, ...elements], definition),
  );

  if (!firstPage || !rawNative(firstPage).page)
    return fail("The first native block must be a page");

  const title = data(
    nativeElement("form-title", nativeTextToNodes(formTitle)),
    { ...rawNative(firstPage), version: 1, form: formMetadata },
    `form:${form.id}`,
  );

  title.$.settings = {
    ...rawSettings(firstPage),
    logicVersion: 2,
    formSettings: nativeFormSettings(formMetadata),
  };

  // SAFETY: nativeElement constructs the root with type, version, children, format, indent and direction required by SerializedEditorState.
  return { root: nativeElement("root", [title, ...body]) } as SerializedEditorState;
}

/** Reads editable text and current native feature state; does not assign identities or normalize. */
export function serializedToNativeForm(
  state: SerializedEditorState,
  definition: FormEditorDefinition,
  diagnostics?: NativeDiagnostic[],
): AnyFormDefinition {
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- The editor export carries retained NodeState beyond Lexical base node types; native export checks the provisional metadata before publishing.
  const nodes = state.root.children as NativeRawNode[];
  const first = nodes[0];
  const form = first && rawNative(first).form;

  if (!first || first.type !== "form-title" || !form)
    return fail("This draft needs native form bindings before JSON export");
  const consumed = new Set<NativeRawNode>();
  const blocks: AnyFormBlock[] = [];

  // A block belongs to the page boundary before it
  const addElement = (element: Exclude<AnyFormBlock, PageBlock>) => {
    if (!blocks.length) return fail("Every block must belong to a page.", element.id);

    if (element.type === "question" && element.component) {
      if (!nativeRefKnown(element.component.ref))
        fail(
          `This question uses ${element.component.ref}, which isn't in the component registry.`,
          element.id,
        );

      if (!nativeRefFits(element))
        fail(
          `This question uses ${element.component.ref}, and overrides can't say this change. Undo it to save the form.`,
          element.id,
        );
    }

    blocks.push(element);
  };

  const { containers, misplaced } = heldBlocks(nodes, rawNative, (n) => Number(n.$?.depth ?? 0));

  function refuseMisplaced(node: NativeRawNode) {
    const native = rawNative(node),
      reason = misplacedReason(misplaced.get(node), native);

    if (reason) fail(reason, native.part === "label" ? native.owner : native.content!.id);
  }

  /**
   * Under a choice's option, a block sits under the question itself from the first one marked there onwards (#296),
   * so a line the author adds after it is there too, and one added before it is under the option. Import marks the first
   * line of each, under the last option; options added or moved later don't move the line.
   */
  function underItself(host: number, at: number, question: string) {
    const depth = Number(nodes[at]!.$?.depth ?? 0);

    return nodes
      .slice(host + 1, at + 1)
      .some((n) => Number(n.$?.depth ?? 0) === depth && rawNative(n).under === question);
  }

  function readLayout(node: NativeRawNode, result: QuestionBase | ContentBase) {
    if (containers.has(node) || rawNative(node).hintOwner) return;
    const depth = Number(node.$?.depth ?? 0);
    delete result.layout;

    if (!depth) return;
    const nested = underNestedItem(nodes, node, rawNative, (n) => Number(n.$?.depth ?? 0));

    if (nested) fail(nested, result.id);
    const held = underHeld(nodes, node, rawNative, (n) => Number(n.$?.depth ?? 0), containers);

    if (held) fail(held, result.id);
    const at = nodes.indexOf(node);

    for (let index = at - 1; index >= 0; index--) {
      const previous = nodes[index]!;

      if (Number(previous.$?.depth ?? 0) >= depth) continue;

      const native = rawNative(previous);

      if (native.question && native.option)
        result.layout = {
          under: underItself(index, at, native.question.id)
            ? { block: native.question.id }
            : { question: native.question.id, option: native.option.id },
        };
      else if (native.question) result.layout = { under: { block: native.question.id } };
      else if (native.content) result.layout = { under: { block: native.content.id } };
      break;
    }
  }

  function exportQuestion(node: NativeRawNode, fieldKind: string): QuestionBase {
    const question = rawNative(node).question!;
    const members = nodes.filter((n) => rawNative(n).owner === question.id);
    const label = members.find((n) => rawNative(n).part === "label");

    const hints = nodes.filter(
      (n) =>
        rawNative(n).hintOwner === question.id ||
        (rawNative(n).owner === question.id && rawNative(n).part === "hint"),
    );

    const inputs = members.filter((n) => rawNative(n).question);

    // Besides the settings every question has, the settings only its field has (see defineSetting)
    const own = definition.fields
      .find((field) => field.kind === fieldKind)
      ?.ownSettings.flatMap((setting) => setting.keys);

    if (builtInQuestions.has(question.kind))
      for (const member of members)
        assertOwnedRaw(
          member,
          rawNative(member).question
            ? new Set([...questionSettings, ...(own ?? [])])
            : new Set([...editorSettings, "hidden"]),
          question.id,
        );

    for (const input of inputs)
      if (!nativeSemanticEqual(rawNative(input).question, question))
        fail("Options disagree about their shared question settings", question.id);
    members.forEach((n) => consumed.add(n));
    const unheld = unheldSetting(question);

    if (unheld) fail(unheld.problem, question.id);

    const result: QuestionBase = {
      ...structuredClone(question),
      label: nodesToNativeText(label?.children ?? []),
    };

    readLayout(label ?? node, result);

    if (hints.length) {
      // A hint is either text or blocks: Turn into made a line of a text hint a block (#321)
      const block = hints.find((n) => rawNative(n).hintShape === "blocks");

      if (block && hints.some((n) => rawNative(n).hintShape !== "blocks"))
        fail(
          "This hint's lines can't mix text and blocks. Undo your change.",
          rawNative(block).content!.id,
        );

      // A hint moved out, into the form's text, is refused rather than saved in the hint (#349)
      for (const n of hints) {
        const moved = hintMoved(nodes, n, rawNative);

        if (moved) fail(moved, rawNative(n).content?.id ?? String(n.$?.id ?? ""));
      }

      // A list's line moved into another question's hint has left its list: refused rather than dropped (#321)
      for (const n of hints) {
        const left = hintLeft(nodes, n, rawNative);

        if (left) fail(left, rawNative(n).content!.id);
      }

      if (block)
        // A list's first line, or its introduction, writes the whole list, so its other lines are skipped
        // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Draft hint blocks may still be incomplete; retain their metadata until validateFormDefinition checks the assembled exported question.
        result.hint = hints.flatMap((n) =>
          rawNative(n).content && !containers.has(n) && !consumed.has(n)
            ? // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Draft hint blocks may still be incomplete; retain their metadata until validateFormDefinition checks the assembled exported question.
              [exportContent(n) as ContentBase]
            : [],
        ) as QuestionBase["hint"];
      else
        result.hint = nodesToNativeText(
          hints.flatMap((n, index) => [
            ...(index ? [{ type: "linebreak", version: 1 }] : []),
            ...(n.children ?? []),
          ]),
        );
    }

    const field = definition.fields.find((field) => field.kind === fieldKind),
      empty = optionsHidden(nodes, node, rawNative);

    if (empty) fail(empty, question.id);
    const many = oneCheckbox(fieldKind, inputs.length);

    if (many) fail(many, question.id);

    if (field?.source.choice)
      result.options = inputs.map((input) => {
        const option = rawNative(input).option;

        if (!option) return fail("This option needs a stable ID and submitted value", question.id);

        return { ...structuredClone(option), label: nodesToNativeText(input.children ?? []) };
      });
    else if (rawNative(node).options) result.options = structuredClone(rawNative(node).options);

    return result;
  }

  function exportContent(node: NativeRawNode): NativeContentBlock {
    const native = rawNative(node);
    consumed.add(node);

    if (native.logic) {
      if (native.logic.type !== "logic")
        fail("This conditional logic block needs a valid logic payload", String(node.$?.id ?? ""));
      assertOwnedRaw(
        node,
        new Set([
          ...editorSettings,
          "native",
          "hidden",
          "logicalOperator",
          "conditionals",
          "actions",
        ]),
        native.logic.id,
      );

      return structuredClone(native.logic);
    }

    if (native.calculated) {
      if (native.calculated.type !== "calculated")
        fail("This calculated value needs a valid calculation payload", String(node.$?.id ?? ""));
      assertOwnedRaw(
        node,
        new Set([...editorSettings, "native", "hidden", "calculatedFields"]),
        native.calculated.id,
      );

      return structuredClone(native.calculated);
    }

    if (!native.content)
      return fail("This content needs a native binding", String(node.$?.id ?? ""));

    const result: ContentBase = {
      ...structuredClone(native.content),
      content: nodesToNativeText(node.children ?? []),
    };

    if (builtInContents.has(result.kind))
      assertOwnedRaw(node, new Set([...editorSettings, "hidden"]), result.id);
    readLayout(node, result);

    if (result.kind === "list") {
      const lines = nodes.filter(
        (n) => rawNative(n).owner === result.id && rawNative(n).part === "list-item",
      );

      const introduction = nodes.find(
        (n) => rawNative(n).owner === result.id && rawNative(n).part === "list-content",
      );

      result.content = nodesToNativeText(introduction?.children ?? []);

      if (introduction) consumed.add(introduction);
      // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- List export combines the retained draft config with live items; validateFormDefinition checks the assembled content block.
      const config = result.config as { items?: unknown };

      for (const n of lines) {
        assertOwnedRaw(n, new Set([...editorSettings, "hidden"]), result.id);
        consumed.add(n);
      }

      // An introduction moved under a held block leaves the list's first line: refused, as the menu says (#400)
      const heldIntro =
        introduction &&
        underHeld(nodes, introduction, rawNative, (n) => Number(n.$?.depth ?? 0), containers);

      if (heldIntro) fail(heldIntro, result.id);
      const parted = introduction && introParted(nodes, introduction, rawNative);

      if (parted) fail(parted, result.id);

      // Authoring joins lines that run on from another list's onto it, item ids and all (#362)
      const ids = lines.flatMap((n) => rawNative(n).listItem?.id ?? []);

      if (new Set(ids).size !== ids.length)
        fail(
          "An item moved into this list has the same id as an item already in it. Undo your change.",
          result.id,
        );

      // Items read from a context: the list keeps its one line for them, empty, and nothing is added (#271)
      if (config.items) {
        if (lines.length !== 1)
          fail(
            "The form fills in this list with the applicant’s polyclinic contact details, so its line has to stay, on its own. Undo your change.",
            result.id,
          );

        if (lines.some((n) => rawNative(n).listItem || n.children?.length))
          fail(
            "The form fills in this list with the applicant’s polyclinic contact details, so you can’t write in it. Undo your change.",
            result.id,
          );
      } else {
        const depths = lines.map((n) => Number(n.$?.depth ?? 0)),
          // The list's own depth: inside an expandable, say, its lines are deeper than the page's
          base = Math.min(...depths),
          items: ListItem[] = [];

        lines.forEach((n, index) => {
          const item = { ...rawNative(n).listItem!, content: nodesToNativeText(n.children ?? []) };

          const parent = items.at(-1),
            level = depths[index]! - base;

          // A line one deeper is an item of the item above it: v2 has one level of these (#81)
          if (level > 1 || (level === 1 && !parent))
            fail("A list item can hold items one level deep only. Undo your change.", result.id);

          if (level === 1) (parent!.items ??= []).push(item);
          else items.push(item);
        });
        result.config = { ...config, items };
      }
    }

    if (result.kind === "expandable" || result.kind === "callout") {
      const held = nodes.flatMap((n) =>
        rawNative(n).content && containers.get(n) === result.id && !consumed.has(n)
          ? [exportContent(n)]
          : [],
      );

      // A callout without further paragraphs has none to write (#273)
      if (result.kind === "expandable" || held.length)
        result.config = {
          // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Export combines retained draft config with live children; validateFormDefinition checks the assembled content block.
          ...(result.config as object),
          blocks: held,
        };
    }

    return result;
  }

  for (const [index, node] of nodes.entries()) {
    if (consumed.has(node)) continue;

    try {
      const native = rawNative(node);

      // A question on a page that holds only content is refused once, at its answer, with its label and hint, as
      // the block menu says (#389)
      if (!native.question && askedOnPage(nodes, node, rawNative)) continue;

      refuseMisplaced(node);

      if (native.page) {
        const error = validatePageSettings(node.$?.settings);

        if (error) return fail(error, native.page.id);
        assertOwnedRaw(
          node,
          new Set([
            ...editorSettings,
            "pageId",
            "hidden",
            "confirmation",
            "pageType",
            "button",
            "backButton",
            "repeatable",
            "formSettings",
          ]),
          native.page.id,
        );
        const title = nodes[index + 1];
        const description = nodes[index + 2];

        if (title?.type !== "page-title")
          return fail("A page heading must follow its page boundary", native.page.id);
        assertOwnedRaw(title, new Set(editorSettings), native.page.id);
        consumed.add(title);

        const page: PageBlock = {
          ...structuredClone(native.page),
          title: nodesToNativeText(title.children ?? []),
        };

        if (description?.type === "page-description") {
          assertOwnedRaw(description, new Set(editorSettings), native.page.id);
          page.description = nodesToNativeText(description.children ?? []);
          consumed.add(description);
        }

        blocks.push(page);
      } else if (native.hintOwner) {
        // A hint whose question has gone is refused once rather than dropped (#349)
        const gone = hintGone(nodes, node, rawNative);

        if (gone) {
          for (const n of nodes) if (rawNative(n).hintOwner === native.hintOwner) consumed.add(n);
          fail(gone, native.content?.id ?? String(node.$?.id ?? ""));
        }

        // A block under its hint's list would reload at the hint's level (#399)
        const under = underNestedItem(nodes, node, rawNative, (n) => Number(n.$?.depth ?? 0));

        if (under) fail(under, native.content!.id);

        // A statement turned into a block in a hint (#397)
        const named = hintNamed(nodes, node, rawNative);

        if (named) fail(named, native.content!.id);

        continue;
      } else if (native.question) {
        const question: QuestionBase = { ...native.question, label: "" };
        const field = resolveNativeField(question, definition);
        // Every question is written here: one on a page that holds only content is refused by name (#389)
        const asked = askedOnPage(nodes, node, rawNative);

        // Once for the question, not again at each of its options
        if (asked) {
          for (const n of nodes) if (rawNative(n).question?.id === question.id) consumed.add(n);
          fail(asked, question.id);
        }

        if (!field?.native) return fail(`No installed field handles ${question.kind}`, question.id);
        addElement(
          field.native.export({
            nodes: nodes.filter(
              (member) =>
                rawNative(member).owner === question.id ||
                rawNative(member).hintOwner === question.id,
            ),
            exportQuestion: (kind) => exportQuestion(node, kind),
          }),
        );
      } else if (native.part === "hint") {
        // A text hint's line is written in its question's hint and nowhere else, a block that was content before it
        // moved in too (#390). One whose question has gone is refused once, as a hint of blocks is (#349, #363)
        const gone = hintGone(nodes, node, rawNative);

        if (gone) {
          for (const n of nodes)
            if (rawNative(n).part === "hint" && rawNative(n).owner === native.owner)
              consumed.add(n);
          fail(gone, String(node.$?.id ?? ""));
        }

        const named = hintNamed(nodes, node, rawNative);

        if (named) fail(named, native.content!.id);
      } else if (native.content?.kind === "question-label") {
        // A label with no answer, typed alone or left by its answer, is refused rather than dropped (#363)
        fail(strayLabel, native.content.id);
      } else if (native.content || native.logic || native.calculated) {
        if (native.logic && native.logic.type !== "logic")
          fail(
            "This conditional logic block needs a valid logic payload",
            String(node.$?.id ?? ""),
          );

        if (native.calculated && native.calculated.type !== "calculated")
          fail("This calculated value needs a valid calculation payload", String(node.$?.id ?? ""));
        const block = native.logic ?? native.calculated ?? { ...native.content!, content: "" };
        const content = resolveNativeContent(block, definition);

        if (!content?.native) return fail(`No installed content handles ${block.type}`, block.id);
        addElement(
          content.native.export({
            nodes: nodes.filter(
              (member) =>
                member === node ||
                rawNative(member).owner === block.id ||
                rawNative(member).container === block.id,
            ),
            exportContent: () => exportContent(node),
          }),
        );
      } else if (!native.owner && !(node.type === "paragraph" && !plain(node))) {
        fail(`This ${node.type} block needs a native binding`, String(node.$?.id ?? ""), [
          "blocks",
          index,
        ]);
      }
    } catch (error) {
      const diagnostic =
        error instanceof NativeBindingError
          ? error.diagnostic
          : error instanceof NativeTextError
            ? {
                code: "native-text",
                severity: "error" as const,
                message: error.message,
                path: ["blocks", index],
                blockId: String(node.$?.id ?? ""),
              }
            : undefined;

      if (!diagnostic) throw error;

      if (!diagnostics) throw new NativeBindingError(diagnostic);
      diagnostics.push(diagnostic);
    }
  }

  let serviceName: RichText;

  try {
    serviceName = nodesToNativeText(first.children ?? []);
  } catch (error) {
    if (error instanceof NativeTextError)
      throw new NativeBindingError({
        code: "native-text",
        severity: "error",
        message: error.message,
        path: ["title"],
        blockId: form.id,
      });
    throw error;
  }

  if (typeof serviceName !== "string")
    return fail("The service name must be plain text in the native form format", form.id, [
      "title",
    ]);

  return nativeFormFromBlocks({ ...structuredClone(form), title: serviceName, steps: [] }, blocks);
}

/** A label's words as the canvas shows them: a line break is a space, an answer reference its fallback. */
const labelText = (text: RichText): string =>
  typeof text === "string"
    ? text
    : text
        .map((part) =>
          typeof part === "string"
            ? part
            : "text" in part
              ? part.text
              : "link" in part
                ? labelText(part.content)
                : "break" in part
                  ? " "
                  : (part.fallback ?? ""),
        )
        .join("");

/**
 * An opened form, a v1 recipe's conversion or a v2 file, as the canvas holds it. Its messages were written, so one
 * that reads as none written, such as `error: ""` (#346, #359), is kept as one rich-text part: the canvas holds it as
 * written, and export writes it back as it was ($withDefaultMessages). An optional question's required message is
 * shown nowhere, so it stays none: made required, the question's message is worded from its label.
 */
export function nativeKeptMessages(form: AnyFormDefinition): AnyFormDefinition {
  const next = structuredClone(form);

  for (const { elements } of next.steps)
    for (const element of elements) {
      if (element.type !== "question") continue;
      const asked = "ref" in element ? element.overrides : element;

      for (const held of [
        asked?.required?.value && asked.required,
        ...Object.values(asked?.validation ?? {}),
      ])
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A message is the contract's RichText: a string or a list of parts.
        if (held && typeof held.message === "string" && !isAuthoredMessage(held.message))
          held.message = [held.message];
    }

  return next;
}

/**
 * The form as exported: each question's messages that nobody wrote are worded from its current label
 * ($withDefaultMessages), so a published form says “Enter your National ID number”, never “Enter an answer”.
 * A key equal to its question's or page's id is left out: the key defaults to the id (#41, #65).
 */
export function $withDefaultFormMessages(
  form: AnyFormDefinition,
  definition: FormEditorDefinition,
): AnyFormDefinition {
  // Export leaves out an empty logic or calculated list, which v2 allows (#43)
  const { logic, calculated, ...rest } = form;

  return {
    ...rest,
    ...(!!logic?.length && { logic }),
    ...(!!calculated?.length && { calculated }),
    steps: form.steps.map(({ id, key: pageKey, ...step }) => ({
      id,
      ...(pageKey !== undefined && pageKey !== id && { key: pageKey }),
      ...step,
      elements: step.elements.map((element) => {
        // A ref whose merge isn't a question is left for the contract to report where it is
        if (element.type !== "question" || ("ref" in element && !nativeRefParses(element)))
          return element;
        // A ref is worded as the question it places, then written back as a ref with what that changed (#74)
        const block = "ref" in element ? nativeRefQuestion(element) : element;
        const { key, ...keyless } = block;

        const worded = $withDefaultMessages(
          key === block.id && !block.component ? keyless : block,
          {
            kind: resolveNativeField(block, definition)?.kind ?? block.kind,
            label: labelText(block.label),
            optionCount: block.options?.length ?? 0,
          },
        );

        return block.component ? nativeRefElement(worded) : worded;
      }),
    })),
  };
}

/** Why export refuses a block among a declaration's statements that isn't one (#373). A paragraph is "text" on the canvas. */
export const unlistedStatement = (kind: string) =>
  `This ${blockNames.get(kind) ?? "text"} is among the statements above the declaration checkbox, but the submission email won't list it. Move it above the first statement or below the checkbox, or delete it.`;

/** Why export refuses a statement away from its declaration checkbox on the same page (#373). */
export const strayStatement =
  "This statement is no longer above its declaration checkbox, but the submission email still lists it. Move it back above the checkbox, or delete it.";

/**
 * A question's email row lists the statements its page shows above the tick, and only those (#353). A block among
 * them not named as one, or a statement away from them on its question's page, is refused where it is. Only the
 * form's export checks this, not an import: a form that opens with either can be put right on the canvas.
 */
export function nativeStatementDiagnostics(state: SerializedEditorState): NativeDiagnostic[] {
  // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- The editor export carries retained NodeState beyond Lexical base node types; only its native metadata is read here.
  const natives = (state.root.children as NativeRawNode[]).map(rawNative),
    runs = statementRuns(natives),
    asked = new Map<string, number>(),
    seen = new Set<string>();

  let page = 0;

  const pages = natives.map(({ owner, page: boundary, part }, index) => {
    if (boundary) page++;

    if (part === "label" && owner && listsStatements(natives, index)) asked.set(owner, page);

    return page;
  });

  return natives.flatMap(({ container, content, part, hintOwner }, index) => {
    const id = content?.id;

    // A list's lines share its id; a held block is in its holder's text; a hint's line or block is refused as that
    // (#390, #397)
    if (
      !id ||
      container ||
      part === "hint" ||
      hintOwner ||
      seen.has(id) ||
      content?.kind === "question-label"
    )
      return [];
    seen.add(id);

    const at = runs[index],
      question = at === undefined ? undefined : natives[at]!.owner,
      statement = statementOf(id)?.question;

    const message =
      question && statement !== question
        ? unlistedStatement(content!.kind)
        : statement && statement !== question && asked.get(statement) === pages[index]
          ? strayStatement
          : undefined;

    return message
      ? [
          {
            code: "native-statements",
            severity: "error" as const,
            message,
            path: ["blocks", index],
            blockId: id,
          },
        ]
      : [];
  });
}
