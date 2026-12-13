import {
  $getEditor,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setState,
  RootNode,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import {
  $native,
  $setNative,
  statementOf,
  statementRuns,
  type NativeNodeData,
} from "./native-state";
import {
  applyNativeQuestionSettings,
  nativeQuestionSettings,
  $setFormSettings,
} from "./native-settings";
import {
  $blockGroup,
  $blockId,
  $fieldForNode,
  $formBlocks,
  $isInput,
  $isOptionNode,
  $isPageBreak,
  $isPageHead,
  $isQuestionNode,
  $listRun,
  $pageHead,
  $formKeys,
  $settings,
  $takenIds,
  $typedPageTitle,
} from "../../canvas/form-nodes";
import { autoId, claimId } from "../../model/identities";
import { $isContextLine } from "../../content/list-nodes";
import { $installedContent } from "../../canvas/field-context";
import { $formDefinition } from "../../canvas/form-context";
import { sourceSlug } from "../markdown/identifiers";
import { nativeCapabilityMatches } from "./schema/validation";
import type { NativeScalar, VisibilityTarget } from "./schema/types";
import { $depth, settingsState } from "../../canvas/block-state";
import { compileGroups, groupedChoices } from "../../fields/grouped-checkboxes-groups";
import { $renameNativeIds, unusedOptionValue } from "./native-copy";
import { v2 } from "./schema/engine";

// Pages bound before they had a title, with the id they were bound with, by editor: in memory only, so nothing a
// draft saves
const untitledPages = new WeakMap<LexicalEditor, Map<NodeKey, string>>();

function $untitledPages() {
  const editor = $getEditor(),
    pages = untitledPages.get(editor) ?? new Map<NodeKey, string>();

  untitledPages.set(editor, pages);

  return pages;
}

/**
 * Authoring assigns identities once: a readable id from the label or title, unique across the form, that later
 * edits leave alone (#41). Export remains a pure read, including unfinished new blocks.
 */
export function $bindNativeAuthoring(root = $getRoot()) {
  if (!root.getFirstChild() || !$native(root.getFirstChild()!).form) return;

  // A page's or calculated value's id is its key too, so it also avoids the form-level keys (#42)
  const nodes = $formBlocks(root),
    taken = $takenIds(),
    formKeys = $formKeys(),
    // Ids bound before this pass: only a block bound in it can be named a statement (#353)
    bound = new Set(taken);

  // Bind page ownership before questions so new repeated pages get their own submitted-key namespace.
  for (const node of nodes)
    if ($isPageBreak(node) && !$native(node).page) {
      const settings = $settings(node);
      $setNative(node, {
        page: {
          id: claimId(
            autoId(
              typeof settings.pageId === "string" ? settings.pageId : $typedPageTitle(node),
              "page",
              "page-",
            ),
            taken,
            formKeys,
          ),
          type: "page",
          role: settings.confirmation
            ? "confirmation"
            : settings.pageType === "check-answers"
              ? "review"
              : settings.pageType === "declaration"
                ? "declaration"
                : settings.pageType === "result"
                  ? "result"
                  : "questions",
          ...(settings.pageType === "check-answers" && {
            review: { questions: "preceding", emptyAnswers: "omit", changeLinks: true },
          }),
        },
      });
      $setFormSettings(node, settings);

      for (const head of $pageHead(node)) $setNative(head, { owner: $native(node).page!.id });

      if (!$typedPageTitle(node)) $untitledPages().set(node.getKey(), $native(node).page!.id);
    }

  // A page made with "---" is bound before it has a title, as "page-2". Once the author has typed a title and left
  // it, the page is named from it, while it still has the id it was bound with: a Page ID the author set stays, and
  // an undo back to "page-2" is named again. A loaded draft's pages were bound before, so loading renames nothing.
  const selection = $getSelection(),
    typing = $isRangeSelection(selection) ? selection.anchor.getNode().getTopLevelElement() : null;

  for (const [key, bound] of $untitledPages()) {
    const node = $getNodeByKey(key),
      page = node && $native(node).page,
      text = node ? $typedPageTitle(node) : "";

    if (!node || page?.id !== bound || !text || $pageHead(node)[0]?.is(typing)) continue;
    taken.delete(page.id);
    const id = claimId(autoId(text, "page", "page-"), taken, formKeys);

    if (id !== page.id) $renameNativeIds(new Map([[page.id, id]]));
  }

  const scopes = new Map<string, string>(),
    usedKeys = new Map<string, Set<string>>();

  const keys = (scope: string) => {
    const set = usedKeys.get(scope) ?? new Set<string>();
    usedKeys.set(scope, set);

    return set;
  };

  let scope = "form";

  for (const node of nodes) {
    const native = $native(node);

    if (native.page) {
      scope = native.page.repeat ? native.page.id : "form";

      if (native.page.repeat) keys("form").add(native.page.repeat.key);
    }

    scopes.set(node.getKey(), scope);

    if (native.question) keys(scope).add(v2.effectiveKey(native.question));

    if (native.calculated?.key !== undefined) keys(scope).add(native.calculated.key);
  }

  const uniqueKey = (base: string, scope: string) => {
    const used = keys(scope);

    let key = base,
      n = 2;

    while (used.has(key)) key = `${base}-${n++}`;
    used.add(key);

    return key;
  };

  for (const node of nodes) {
    const field = $isInput(node) ? $fieldForNode(node) : undefined;

    if (!field?.native) continue;

    const group = $blockGroup(node),
      answers = group.filter($isInput),
      existing = answers.find((answer) => $native(answer).question),
      label = group.find($isQuestionNode);

    let metadata: NonNullable<NativeNodeData["question"]>;

    if (existing) metadata = $native(existing).question!;
    else {
      // The submitted key is unique in its repeat scope, so a repeated page can reuse one, and is written only
      // when it differs from the id
      const base = autoId(
          String($settings(node).fieldId ?? label?.getTextContent() ?? ""),
          field.kind,
          "question-",
        ),
        id = claimId(base, taken),
        key = uniqueKey(base, scopes.get(node.getKey()) ?? "form");

      metadata = applyNativeQuestionSettings(
        {
          id,
          type: "question",
          kind: field.native.kind,
          ...(key !== id && { key }),
          ...(field.native.config && { config: { ...field.native.config } }),
        },
        $settings(node),
        $settings(node),
        $formDefinition(),
      );
    }

    const initialGroups =
      !existing &&
      field.native.kind === "choice" &&
      field.native.config?.presentation === "accordion"
        ? compileGroups(groupedChoices($settings(node)))
        : undefined;

    if (initialGroups)
      metadata = {
        ...metadata,
        // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Changing a draft field retains existing configuration while adding accordion groups; native export validation checks the resulting config.
        config: { ...(metadata.config as object), groups: initialGroups.groups },
      };
    const changedKind = !nativeCapabilityMatches(field.native, metadata);

    if (changedKind) {
      const priorConfig =
        metadata.config && typeof metadata.config === "object" ? metadata.config : {};

      metadata = { ...metadata, kind: field.native.kind };

      if (field.native.config) metadata.config = { ...priorConfig, ...field.native.config };

      if (
        field.native.config?.selection === "multiple" &&
        metadata.default !== undefined &&
        !Array.isArray(metadata.default)
      )
        // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Changing to multiple choice retains the authored default even when incompatible; native export must report that default rather than erase it.
        metadata = { ...metadata, default: [metadata.default as NativeScalar] };

      if (
        field.native.config?.selection === "single" &&
        Array.isArray(metadata.default) &&
        metadata.default.length === 1
      )
        metadata = { ...metadata, default: metadata.default[0] };
    }

    // A label given its answer after it stood alone stops being one with no answer (#363)
    if (label && ($native(label).owner !== metadata.id || $native(label).content))
      $setNative(label, { owner: metadata.id, part: "label", content: undefined });

    // A line added to a hint of blocks is a block too, which authoring binds below (#321)
    const blocks = group.some((member) => $native(member).hintShape === "blocks");

    for (const hint of group.filter((member) => member !== label && !answers.includes(member))) {
      const { owner, part, hintOwner } = $native(hint);

      // A hint is the hint of the question it sits in: one moved here, or one kept when the question's id
      // changed, joins it (#349)
      if (hintOwner) {
        if (hintOwner !== metadata.id) $setNative(hint, { hintOwner: metadata.id });
      } else if (part === "hint") {
        if (owner !== metadata.id) $setNative(hint, { owner: metadata.id });
      } else if (!owner)
        $setNative(
          hint,
          blocks
            ? // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- hintShape is a persisted Markdown metadata key; renaming would discard saved hint representation.
              { hintOwner: metadata.id, hintShape: "blocks" }
            : // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- hintShape is a persisted Markdown metadata key; renaming would discard saved hint representation.
              { owner: metadata.id, part: "hint", hintShape: "rich" },
        );
    }

    const values = answers.flatMap((answer) =>
      $native(answer).option ? [$native(answer).option!.value] : [],
    );

    for (const answer of answers) {
      const native = $native(answer);

      if (native.question) {
        if (changedKind) {
          $setNative(answer, { question: metadata });
          $setState(answer, settingsState, {
            ...$settings(answer),
            ...nativeQuestionSettings(metadata, $formDefinition()),
          });
        }

        continue;
      }

      let option: NativeNodeData["option"];

      if ($isOptionNode(answer)) {
        const raw = $settings(answer).optionValue;

        const preferred =
          typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean"
            ? raw
            : typeof values[0] === "number"
              ? 0
              : typeof values[0] === "boolean"
                ? false
                : sourceSlug(answer.getTextContent() || `option-${$blockId(answer)}`);

        // v2 ids are kebab-case and start with a letter: a new option's block id is a UUID (#65)
        option = {
          id: autoId($blockId(answer), "option", "option-"),
          value: unusedOptionValue(preferred, values),
        };
        values.push(option.value);
      }

      $setNative(answer, {
        question: metadata,
        owner: metadata.id,
        part: option ? "option" : "input",
        ...(option && { option }),
        ...(initialGroups && { options: initialGroups.options }),
      });
      $setState(answer, settingsState, {
        ...$settings(answer),
        ...nativeQuestionSettings(metadata, $formDefinition()),
        ...(option && { optionValue: option.value }),
      });
    }
  }

  // A label the canvas shows without an answer, its input deleted, a label put between them, or a copy pasted
  // elsewhere, is no question's: it is bound below as a label with no answer, which export refuses by name. It
  // rejoins a question once an answer is put under it (#363)
  for (const node of nodes)
    if ($native(node).part === "label" && !$blockGroup(node).some($isInput))
      $setNative(node, { owner: undefined, part: undefined });

  for (const node of nodes) {
    const native = $native(node);

    if (
      native.form ||
      native.page ||
      $isPageHead(node) ||
      native.owner ||
      native.question ||
      native.content ||
      native.logic ||
      native.calculated
    )
      continue;
    const content = $installedContent(node);

    if (!content?.native) continue;

    if (content.native.blockType === "logic") {
      $setNative(node, {
        logic: {
          id: $blockId(node),
          type: "logic",
          rules: [{ id: crypto.randomUUID(), when: true, actions: [] }],
        },
      });
      continue;
    }

    if (content.native.blockType === "calculated") {
      $setNative(node, {
        calculated: {
          id: claimId("calculated", taken, formKeys),
          type: "calculated",
          valueType: "number",
        },
      });
      continue;
    }

    const metadata = {
      id: "",
      type: "content" as const,
      kind: content.native.kind,
      ...(content.native.config && { config: { ...content.native.config } }),
    };

    const own = () => ({
      ...metadata,
      id: claimId(autoId(metadata.kind, "content", "content-"), taken),
    });

    if (metadata.kind === "list") {
      const run = $listRun(node),
        at = run.findIndex((line) => line.is(node)),
        // A context's line holds its list alone: lines either side of it make a list of their own (#271)
        start = run.findLastIndex((line, index) => index < at && $isContextLine(line)) + 1,
        end = run.findIndex((line, index) => index > at && $isContextLine(line)),
        lines = run.slice(start, end < 0 ? undefined : end),
        owner = lines.find((line) => $native(line).content)?.getLatest(),
        shared = owner ? $native(owner).content! : own();

      for (const line of lines)
        if (!$native(line).listItem)
          $setNative(line, {
            content: shared,
            owner: shared.id,
            part: "list-item",
            listItem: { id: autoId($blockId(line), "item", "item-") },
            // A line added to a hint's list stays in the hint with it (#321)
            ...(owner &&
              $native(owner).hintOwner && {
                hintOwner: $native(owner).hintOwner,
                // oxlint-disable-next-line anti-slop/no-shape-in-symbol-names -- hintShape is a persisted Markdown metadata key; renaming would discard saved hint representation.
                hintShape: "blocks" as const,
              }),
          });
    } else $setNative(node, { content: own() });
  }

  // Before statements, so a list split among them names its new half a statement too (#362)
  $keepListsWhole(nodes, taken);

  // A block bound just now among a question's statements is one of them, so the email lists it as the page shows it
  // (#353). A block moved there keeps its id, which export refuses by name: a move never renames. Nor does a label left
  // without an answer, which export refuses as that (#363).
  {
    const runs = statementRuns(nodes.map((node) => $native(node))),
      statements = new Map<string, string>();

    nodes.forEach((node, index) => {
      const at = runs[index],
        { content } = $native(node),
        id = content?.kind !== "question-label" && content?.id;

      if (at !== undefined && id && !bound.has(id) && !statements.has(id))
        statements.set(id, claimId(`${$native(nodes[at]!).owner}-statements`, taken));
    });

    if (statements.size) $renameNativeIds(statements);
  }
}

/**
 * Two touching lines the canvas numbers as one run, in the same details or under the same option: one list. A list
 * that is a question's statement joins only its statements: one above them would make the email drop it (#353).
 */
function $runsOn(above: LexicalNode, line: LexicalNode) {
  const a = $native(above),
    b = $native(line);

  return (
    a.part === "list-item" &&
    above.getType() === line.getType() &&
    $depth(above) === $depth(line) &&
    !$isContextLine(above) &&
    !$isContextLine(line) &&
    a.container === b.container &&
    a.hintOwner === b.hintOwner &&
    JSON.stringify(a.content?.layout) === JSON.stringify(b.content?.layout) &&
    statementOf(a.owner!)?.question === statementOf(b.owner!)?.question
  );
}

/**
 * A list is one unbroken run of lines, as export writes it in one place (#362). Lines that another block parts from
 * the run above them, as Turn into or Enter leaves them, are a list of their own with a new id. Lines that run on
 * from another list's lines, numbered on from them on the canvas, join that list. A rule naming a list or its items,
 * and a list hidden until one shows it, still cover the same lines. An empty introduction parted from its lines goes,
 * leaving its place under a question to the block below it; export refuses one with text. One whose lines have all
 * gone is left for export, as before (#360).
 */
function $keepListsWhole(nodes: LexicalNode[], taken: Set<string>) {
  // The list each item is in now, by the list it was in; the items each list has now
  const was = new Map<string, Map<string, string>>(),
    now = new Map<string, Set<string>>(),
    // The runs each list is made of now, each hidden or not as the list it came from was
    runs = new Map<string, { hidden: boolean; lines: LexicalNode[] }[]>(),
    seen = new Set<string>(),
    listed = new Set(
      nodes.flatMap((node) =>
        $native(node).part === "list-item" ? ($native(node).owner ?? []) : [],
      ),
    );

  let changed = false,
    run: { list: string; id: string; content: NativeNodeData["content"] } | undefined;

  for (const node of nodes) {
    const { part, owner: list, content, listItem, under } = $native(node);

    if (!list || (part !== "list-item" && part !== "list-content")) {
      run = undefined;
      continue;
    }

    const next = node.getNextSibling();

    if (
      part === "list-content" &&
      !node.getTextContent() &&
      listed.has(list) &&
      !(next && $native(next).owner === list && $native(next).part === "list-item")
    ) {
      // Its place under the question itself is the list's, which the block below it takes (#296)
      if (under && next) $setNative(next, { under });
      node.remove();
      run = undefined;
      continue;
    }

    if (run?.list !== list) {
      const above = node.getPreviousSibling(),
        joins = part === "list-item" && !!above && $runsOn(above, node);

      run = joins
        ? { list, id: $native(above!).owner!, content: $native(above!).content }
        : { list, id: seen.has(list) ? claimId(list, taken) : list, content };
      changed ||= run.id !== list;
      runs.set(run.id, [
        ...(runs.get(run.id) ?? []),
        { hidden: content?.visible === false, lines: [] },
      ]);
    }

    // An introduction left above another block keeps the list's id for the lines below it, so export names it
    if (part === "list-item") seen.add(list);
    runs.get(run.id)!.at(-1)!.lines.push(node);

    if (listItem) {
      was.set(list, (was.get(list) ?? new Map<string, string>()).set(listItem.id, run.id));
      now.set(run.id, (now.get(run.id) ?? new Set<string>()).add(listItem.id));
    }

    if (run.id !== list)
      $setNative(node, { content: { ...run.content!, id: run.id }, owner: run.id });
  }

  if (!changed) return;

  // Joined lists shown and hidden by item, not whole, as an item rule can't show a line in a hidden list and a list
  // rule can't show an item hidden on its own; and the lists some rule names only in part
  const byItem = new Set<string>(),
    partly = new Set<string>();

  // A rule naming a list names the lists its items are in now: each whole that it covers, unless it's shown by item,
  // or else its items there. One naming an item follows the item's line.
  const retarget = (targets: VisibilityTarget[]) => {
    const covered = new Map<string, Set<string>>();

    return targets
      .map((target): VisibilityTarget | string[] => {
        if (typeof target !== "string") {
          const list = "list" in target && was.get(target.list)?.get(target.item);

          return list ? { ...target, list } : target;
        }

        const items = was.get(target);

        if (!items) return target;
        const lists = [...new Set(items.values())].filter((list) => !covered.has(list));

        for (const [item, list] of items)
          covered.set(list, (covered.get(list) ?? new Set<string>()).add(item));

        return lists;
      })
      .flatMap((target): VisibilityTarget[] =>
        !Array.isArray(target)
          ? [target]
          : target.flatMap((list): VisibilityTarget[] => {
              const items = covered.get(list)!,
                whole = items.size === now.get(list)!.size;

              if (!whole) partly.add(list);

              return whole && !byItem.has(list)
                ? [list]
                : [...items].map((item) => ({ list, item }));
            }),
      );
  };

  const logics = nodes.flatMap((node) => {
      const logic = $native(node).logic;

      return logic ? [{ node, logic }] : [];
    }),
    retargeted = (logic: NonNullable<NativeNodeData["logic"]>) =>
      logic.rules.map((rule) => ({
        ...rule,
        actions: rule.actions.map((action) =>
          action.type === "setVisible" ? { ...action, targets: retarget(action.targets) } : action,
        ),
      }));

  // A first pass finds the lists rules name in part
  for (const { logic } of logics) retargeted(logic);

  // One part hidden and another not, or all hidden and a rule shows one apart from another
  for (const [id, parts] of runs) {
    const hidden = new Set(parts.map(({ hidden }) => hidden));

    if (hidden.size > 1 || (hidden.has(true) && partly.has(id))) byItem.add(id);
  }

  // The hidden parts' items are hidden, and the list isn't
  for (const id of byItem)
    for (const { hidden, lines } of runs.get(id)!)
      for (const line of lines) {
        const { content, listItem } = $native(line),
          { visible: _visible, ...shown } = content!;

        $setNative(line, {
          content: shown,
          ...(hidden && listItem && { listItem: { ...listItem, visible: false } }),
        });

        // The widget setting too, which a draft reload reads the list's and its items' back from
        const { hidden: _hidden, ...settings } = $settings(line);

        if (!listItem) $setState(line, settingsState, settings);
        else if (hidden) $setState(line, settingsState, { ...settings, hidden: true });
      }

  for (const { node, logic } of logics) {
    const rules = retargeted(logic);

    // The widget's settings copy too, which a draft reload reads back
    $setNative(node, { logic: { ...logic, rules } });
    $setState(node, settingsState, { ...$settings(node), native: { ...logic, rules } });
  }
}

export const registerNativeAuthoring = (editor: LexicalEditor) =>
  editor.registerNodeTransform(RootNode, $bindNativeAuthoring);
