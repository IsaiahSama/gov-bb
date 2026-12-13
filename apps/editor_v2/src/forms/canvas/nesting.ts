import { $hasConditionalLogic } from "./field-context";
import {
  $createParagraphNode,
  $getEditor,
  $getNodeByKey,
  $getRoot,
  $getState,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type NodeKey,
} from "lexical";
import {
  $blockGroup,
  $blockKind,
  $depth,
  $formBlocks,
  $isHost,
  $isInput,
  $isListLine,
  $isOptionNode,
  $isPageBreak,
  $isQuestionNode,
  $isShowHideNode,
  $listRun,
  $nested,
  $nextBlock,
  $pageType,
  $prevBlock,
  $setDepth,
  $withNested,
  depthState,
  type OptionNode,
} from "./form-nodes";
import { $native, $setNative } from "../formats/native/native-state";

/** One indent level, as drawn: under an option, 14px to the rail's left edge (centred under the 36px marker), the 8px rail, then
 *  36px (GovBB's 48px under 48px markers); inside a show/hide, the 4px rule and 24px. A declaration statement's list starts
 *  at the label's text: the 36px box and its 16px gap. */
export const REVEAL_STEP = 58,
  SECTION_STEP = 28,
  STATEMENT_STEP = 52;

export const REVEAL_RAIL = { left: 14, width: 8 },
  SECTION_RAIL = { left: 0, width: 4 };

/** New lines take their place; placed lines move out only when their host no longer allows their depth. */
export function $normalizeDepths(root: ElementNode) {
  let prev: LexicalNode | undefined;

  for (const block of $formBlocks(root)) {
    const raw = $getState(block, depthState);
    let depth = raw;

    if (depth === -1) {
      let ahead = $nextBlock(block);

      while (ahead && $getState(ahead, depthState) === -1) ahead = $nextBlock(ahead);
      depth = prev
        ? $depth(prev) + ($isHost(prev) && ahead && $depth(ahead) > $depth(prev) ? 1 : 0)
        : 0;
    }

    const max = !prev || $isPageBreak(block) ? 0 : $depth(prev) + ($isHost(prev) ? 1 : 0);
    depth = Math.min(depth, max);

    if (depth !== raw) $setDepth(block, depth);
    prev = block;
  }
}

/** Every nested block's hosts, outermost first. */
export function $nestPaths() {
  const paths = new Map<NodeKey, LexicalNode[]>();
  const hosts: LexicalNode[] = [];

  for (const block of $formBlocks()) {
    const depth = $depth(block);

    if (depth) paths.set(block.getKey(), hosts.slice(0, depth));
    hosts.length = Math.min(hosts.length, depth);

    if ($isHost(block)) hosts[depth] = block;
  }

  return paths;
}

export function $hostOf(block: LexicalNode) {
  for (let prev = $prevBlock(block); prev; prev = $prevBlock(prev))
    if ($depth(prev) < $depth(block)) return prev;

  return null;
}

/**
 * A block under a choice question itself, shown whatever the answer, rather than one option's follow-up (#296): marked
 * under an option of that question, as $markUnderItself marks every block export reads there (readLayout).
 */
export function $underItself(block: LexicalNode) {
  const host = $hostOf(block);

  return (
    $isOptionNode(host) &&
    !!$native(block).under &&
    $native(block).under === $native(host).question?.id
  );
}

/**
 * Each block under a choice's option, in order, with its option's question and the block before it there (the option
 * itself for the first). Return true from visit once the blocks from there on are under the question itself.
 */
function $eachUnderOption(
  root: ElementNode,
  visit: (block: LexicalNode, question: string, before: NodeKey, marking: boolean) => boolean,
) {
  // By an option's depth: its question, the last block under it, and whether its blocks are under the question yet
  const options: ({ question: string; last: NodeKey; marking: boolean } | undefined)[] = [];

  for (const block of $formBlocks(root)) {
    const depth = $depth(block);
    // Depth rises one level at a time ($normalizeDepths), so the entry above a block is its host's
    const option = depth ? options[depth - 1] : undefined;

    if (option) {
      option.marking = visit(block, option.question, option.last, option.marking);
      option.last = block.getKey();
    }

    const question = $isOptionNode(block) ? $native(block).question?.id : undefined;

    options[depth] = question ? { question, last: block.getKey(), marking: false } : undefined;
  }
}

/**
 * Under a choice's option, every block at its depth from the first one marked under the question itself onwards is
 * marked too (#296), so removing, joining or turning any of them, by whatever path, leaves the line where it is. When
 * an edit replaced that first block, the line stays after the block that was before it, unless the same edit also
 * replaced that block, such as a paste over both: then what replaced them is the option's follow-up, and the next
 * marked block keeps the line.
 */
export function $markUnderItself(root: ElementNode) {
  const editor = $getEditor();
  // Before this edit: the block before each option's first marked one, and its depth, to that block
  const lines = new Map<string, NodeKey>();
  const at = (before: NodeKey, block: LexicalNode) => `${before}:${$depth(block)}`;

  // The last committed state: this assumes one edit per commit, which every canvas action is (two non-discrete updates
  // in one tick could move a line)
  editor.getEditorState().read(
    () =>
      $eachUnderOption($getRoot(), (block, question, before, marking) => {
        if (marking || $native(block).under !== question) return marking;
        lines.set(at(before, block), block.getKey());

        return true;
      }),
    { editor },
  );

  $eachUnderOption(root, (block, question, before, marking) => {
    const first = lines.get(at(before, block));

    if (
      !marking &&
      $native(block).under !== question &&
      !(first && !$getNodeByKey(first)?.isAttached())
    )
      return false;

    if ($native(block).under !== question) $setNative(block, { under: question });

    return true;
  });
}

/**
 * Keep that line where it is while blocks move (#296). Call before, then call what it returns after: a marked block
 * that left its place drops its marker, so it crosses the line only by where it lands, and $markUnderItself marks it
 * again if that is under the question itself.
 */
export function $keepLine(leaving: LexicalNode[]) {
  const keys = new Set(leaving.map((node) => node.getKey()));
  const same = (a: LexicalNode | null, b: LexicalNode | null) => (a && b ? a.is(b) : a === b);

  // Where a block is: its host, and the next block that stays
  const place = (block: LexicalNode) => {
    let after = $nextBlock(block);

    while (after && keys.has(after.getKey())) after = $nextBlock(after);

    return { host: $hostOf(block), after };
  };

  const marked = leaving.flatMap((block) => {
    const host = $hostOf(block);

    return $native(block).under && !(host && keys.has(host.getKey()))
      ? [{ block, ...place(block) }]
      : [];
  });

  return () => {
    for (const { block, host, after } of marked) {
      const now = place(block);

      if (!same(now.host, host) || !same(now.after, after)) $setNative(block, { under: undefined });
    }
  };
}

export function $onDeclarationPage(node: LexicalNode) {
  for (let prev: LexicalNode | null = node; prev; prev = $prevBlock(prev))
    if ($isPageBreak(prev)) return $pageType(prev) === "declaration";

  return false;
}

export const $canAddFollowUp = (option: LexicalNode) =>
  $isOptionNode(option) && $hasConditionalLogic() && !$onDeclarationPage(option);

export function $addFollowUp(option: OptionNode) {
  if (!$hasConditionalLogic()) throw new Error("Conditional logic is not installed");
  const line = $setDepth($createParagraphNode(), $depth(option) + 1);
  const nested = $withNested([option]);

  // A follow-up of this option, before any block under the question itself (#296)
  const itself = nested.find(
    (block) =>
      $depth(block) === $depth(line) &&
      !!$native(block).under &&
      $native(block).under === $native(option).question?.id,
  );

  if (itself) itself.insertBefore(line);
  else nested.at(-1)!.insertAfter(line);

  return line;
}

/** A follow-up leaves after the whole question; a disclosure's content leaves after the disclosure. */
export function $moveOut(block: LexicalNode) {
  const host = $hostOf(block);

  if (!host) return;

  const moving = $withNested(
    $isQuestionNode(block) || $isInput(block) ? $blockGroup(block) : [block],
  );

  const keys = new Set(moving.map((node) => node.getKey()));
  const kept = $keepLine(moving);

  const end = $withNested($isOptionNode(host) ? $blockGroup(host) : [host])
    .filter((node) => !keys.has(node.getKey()))
    .at(-1)!;

  moving.reduce((at, node) => at.insertAfter(node), end);

  for (const node of moving) $setDepth(node, $depth(node) - 1);
  kept();
}

/** A declaration's same-level list is part of its checkbox label, not a follow-up. */
export function $statementLines(group: LexicalNode[]) {
  const options = group.filter($isOptionNode);
  const option = options[0];

  if (
    options.length !== 1 ||
    !option ||
    !["checkboxes", "declaration"].includes($blockKind(option)) ||
    !$onDeclarationPage(option)
  )
    return [];
  const next = $nextBlock(option);

  return $isListLine(next) && $depth(next) === $depth(option) ? $listRun(next) : [];
}

const contentKinds = new Set(["paragraph", "h1", "h2", "h3", "bullet", "number"]);

export const $sectionKind = (summary: LexicalNode): "details" | "show-hide" =>
  $nested(summary).every((node) => !$isInput(node) && contentKinds.has($blockKind(node)))
    ? "details"
    : "show-hide";

/** The nesting is flat in Lexical; the drawn indent and statement alignment follow its hosts. */
export function markNesting(editor: LexicalEditor) {
  return editor.registerUpdateListener(({ editorState }) =>
    editorState.read(
      () => {
        const blocks = $formBlocks();
        const paths = $nestPaths();

        const statement = new Set(
          blocks
            .filter($isOptionNode)
            .flatMap((option) => $statementLines($blockGroup(option)))
            .map((line) => line.getKey()),
        );

        for (const block of blocks) {
          const el = editor.getElementByKey(block.getKey());

          if (!el) continue;
          const path = paths.get(block.getKey());
          const isStatement = statement.has(block.getKey());

          const indent = isStatement
            ? STATEMENT_STEP
            : path?.reduce(
                (sum, host) => sum + ($isShowHideNode(host) ? SECTION_STEP : REVEAL_STEP),
                0,
              );

          if (indent) el.style.setProperty("--nest", `${indent}px`);
          else el.style.removeProperty("--nest");
          el.toggleAttribute("data-nested", !!path?.length);
          el.toggleAttribute("data-statement", isStatement);
        }
      },
      { editor },
    ),
  );
}
