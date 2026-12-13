import { $insertDataTransferForRichText, caretFromPoint } from "@lexical/clipboard";
import {
  $createParagraphNode,
  $createPoint,
  $createRangeSelectionFromDom,
  $createTextNode,
  $getNearestNodeFromDOMNode,
  $getRoot,
  $getSelection,
  $getState,
  $isElementNode,
  $isNodeSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  CLICK_COMMAND,
  COMMAND_PRIORITY_LOW,
  COMMAND_PRIORITY_NORMAL,
  DRAGSTART_COMMAND,
  DROP_COMMAND,
  FORMAT_TEXT_COMMAND,
  INSERT_LINE_BREAK_COMMAND,
  INSERT_PARAGRAPH_COMMAND,
  KEY_BACKSPACE_COMMAND,
  KEY_DELETE_COMMAND,
  KEY_DOWN_COMMAND,
  mergeRegister,
  RootNode,
  type BaseSelection,
  type ElementNode,
  type LexicalEditor,
  type LexicalNode,
  type RangeSelection,
} from "lexical";
import { $atEdge, $caretBlock } from "@/editor";
import { $deleteAtHead, $enterInHead } from "../../form-pages/form-page-headings";
import { $exitCallout } from "../../content/callouts";
import { registerPlainInput } from "../../content/content-editing";
import { $exitDisclosure, $pasteDisclosure } from "../../content/details";
import { $enterHeading } from "../../content/headings";
import { $isContextLine } from "../../content/list-nodes";
import { $enterList, $exitList } from "../../content/lists";
import { $markUnderItself, $moveOut, $normalizeDepths } from "../nesting";
import {
  $blockGroup,
  $createFormTitleNode,
  $createOptionNode,
  $depth,
  $ensureBlockIds,
  $ensureQuestionFields,
  $isFoldedAway,
  $isFormTitleNode,
  $isInput,
  $isOptionNode,
  $isPageHead,
  $isShowHideNode,
  $nextBlock,
  $normalizePages,
  $prevBlock,
  $run,
  $setDepth,
  $settings,
  $shareQuestionSettings,
  $withNested,
  choiceKindState,
  FormTitleNode,
} from "../form-nodes";
import { $foldQuestion, $isFolded, $selectNodes } from "./structure-blocks";

/** The nearest visible text block in reading order, skipping widgets and folded content. */
export function $editableSibling(block: LexicalNode, forward: boolean): ElementNode | null {
  for (let node = $step(block, forward); node; node = $step(node, forward))
    if ($isElementNode(node) && !$isFoldedAway(node)) return node;

  return null;
}

export const $step = (block: LexicalNode, forward: boolean) =>
  forward ? $nextBlock(block) : $prevBlock(block);

/** An input whose caret sits in an empty, hidden slot beside its drawn box. */
export const $isDrawnInput = (node: LexicalNode | null | undefined) =>
  $isElementNode(node) && $isInput(node) && !$isOptionNode(node);

/** A drawn input or a context list's line, which a transform keeps empty: text put in it goes. */
const $isKeptEmpty = (node: LexicalNode | null | undefined) =>
  $isDrawnInput(node) || (!!node && $isContextLine(node));

/**
 * Enter leaves an empty option as a text line. At a block's start it inserts above, except on the form title.
 * Between options it inserts another option; splitting a heading leaves the remainder as ordinary text.
 */
export const registerFormEnterBehavior = (editor: LexicalEditor) =>
  editor.registerCommand(INSERT_PARAGRAPH_COMMAND, $enter, COMMAND_PRIORITY_LOW);

/** Enter, from the caret; false leaves it to Lexical. */
export function $enter() {
  const caret = $caretBlock();

  if (!caret) return false;
  const { selection, block } = caret;
  const head = $enterInHead(block, $atEdge(selection, block, true));

  if (head !== undefined) return head;

  if (block.isEmpty()) {
    const next = $nextBlock(block);

    if ($isParagraphNode(block) && $depth(block) > 0 && (!next || $depth(next) < $depth(block))) {
      $moveOut(block);
      block.selectStart();

      return true;
    }

    if ($enterList(block, selection, true)) return true;

    if (!$isOptionNode(block)) return false;
    block.replace($setDepth($createParagraphNode(), $depth(block))).selectStart();

    return true;
  }

  // Insert after the whole folded question so the new line stays visible.
  if ($isFolded(block) && $atEdge(selection, block, false)) {
    const line = $setDepth($createParagraphNode(), $depth(block));
    $withNested($blockGroup(block)).at(-1)!.insertAfter(line);
    line.selectStart();

    return true;
  }

  if ($isOptionNode(block) && $settings(block).other && $atEdge(selection, block, false)) {
    const line = $setDepth($createParagraphNode(), $depth(block)); // after "Other", a text line rather than another option
    $withNested([block]).at(-1)!.insertAfter(line);
    line.selectStart();

    return true;
  }

  const atStart = $atEdge(selection, block, true);

  if ($enterHeading(block, selection, atStart) || $enterList(block, selection, atStart))
    return true;

  if (!atStart) return false;

  if (!$isFormTitleNode(block)) {
    const betweenOptions =
      $isOptionNode(block) && !$blockGroup(block).find($isOptionNode)!.is(block);

    const line = betweenOptions
      ? $createOptionNode($getState(block, choiceKindState))
      : $createParagraphNode();

    block.insertBefore($setDepth(line, $depth(block)));
  }

  return true;
}

/**
 * Edge deletion removes an empty block or merges into the nearest text block, even across widgets.
 * The form title survives deletion, and deleting an empty final block leaves an ordinary text line.
 */
export function registerFormDeleteBehavior(editor: LexicalEditor) {
  const $delete = (backward: boolean, event: KeyboardEvent) => {
    const caret = $caretBlock();

    if (!caret || !$atEdge(caret.selection, caret.block, backward)) return false;
    const { block } = caret;
    event.preventDefault();

    if ($isFormTitleNode(block) && (backward || block.isEmpty())) return true;

    if (backward && ($exitList(block) || $exitCallout(block) || $exitDisclosure(block)))
      return true;
    const target = $editableSibling(block, !backward);

    if ($deleteAtHead(block, backward, target)) return true;

    if (block.isEmpty()) {
      if (!backward && !$nextBlock(block)) {
        if (!$isParagraphNode(block)) block.replace($createParagraphNode()).selectStart();

        return true;
      }

      // The caret goes to the neighbour in the key's direction, or back the other way at the form's end
      const [next, atStart] = target
        ? [target, !backward]
        : [$editableSibling(block, backward), false];

      block.remove();

      if (atStart) next?.selectStart();
      else next?.selectEnd();

      return true;
    }

    if (!target) return true;

    // A drawn input can't take the neighbouring text (its slot stays empty), so the key selects it, as it would any
    // non-text block: a second press deletes it through the block selection
    if ($isDrawnInput(target)) return ($selectNodes([target]), true);

    if (backward) {
      target.selectEnd(); // the join, once the text is in
      target.append(...block.getChildren());
      block.remove();
    } else {
      block.append(...target.getChildren());
      target.remove();
    }

    return true;
  };

  return mergeRegister(
    editor.registerCommand(
      KEY_BACKSPACE_COMMAND,
      (event) => $delete(true, event),
      COMMAND_PRIORITY_LOW,
    ),
    editor.registerCommand(
      KEY_DELETE_COMMAND,
      (event) => $delete(false, event),
      COMMAND_PRIORITY_LOW,
    ),
  );
}

/**
 * Option labels are plain text. A multiline paste or drop among one question's options creates separate options and
 * folds long lists; one that runs out of the options goes in as one line of text.
 */
export function plainTextBlocks(editor: LexicalEditor) {
  // Where the selection starts, whichever way it was made (#313)
  const $start = (selection: BaseSelection | null) =>
    $isRangeSelection(selection)
      ? (selection.isBackward() ? selection.focus : selection.anchor).getNode().getTopLevelElement()
      : null;

  const $plain = (selection = $getSelection()) => {
    const block = $start(selection);

    return $isRangeSelection(selection) &&
      ($isOptionNode(block) || $isShowHideNode(block) || $isPageHead(block))
      ? { selection, block }
      : null;
  };

  /** Pasted or dropped text, where the selection starts in a plain-text block. */
  const $insert = (target: ReturnType<typeof $plain>, text: string) => {
    if (!target) return false;
    const { selection, block } = target;

    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if ($pasteDisclosure(selection, block, text)) return true;

    // Lines become options only while the selection stays among this question's options. A page heading, or a
    // selection that runs out of the options, takes them as one line of text where the selection starts (#313)
    const run = $isOptionNode(block) ? $run(block) : [];

    if (
      [selection.anchor, selection.focus].some(
        (point) => !run.some((option) => option.is(point.getNode().getTopLevelElement())),
      )
    )
      return (selection.insertText(lines.join(" ")), true);
    selection.insertText(lines[0] ?? "");
    let last = $withNested([block]).at(-1)!;

    for (const line of lines.slice(1))
      last = last.insertAfter(
        $setDepth($createOptionNode($getState(block, choiceKindState)), $depth(block)).append(
          $createTextNode(line),
        ),
      );

    if (lines.length > 1 && $isOptionNode(last)) last.selectEnd();

    if (lines.length > 20) $foldQuestion(block, true);

    return true;
  };

  // A range over more than one block, one of them an option: removing it would merge options and move follow-ups
  const $spansOptions = (selection = $getSelection()): selection is RangeSelection =>
    $isRangeSelection(selection) &&
    new Set(selection.getNodes().map((node) => node.getTopLevelElement())).size > 1 &&
    selection.getNodes().some((node) => $isOptionNode(node.getTopLevelElement()));

  return mergeRegister(
    // So a drag that spans options copies its text, a line per block, and leaves the options as they are, as a cut
    // copies it. Without Lexical's payload and drag marker, no drop removes the source or inserts the options (#333)
    editor.registerCommand(
      DRAGSTART_COMMAND,
      (event) => {
        const selection = $getSelection();

        if (!$spansOptions(selection) || !event.dataTransfer) return false;
        event.dataTransfer.clearData();
        event.dataTransfer.setData("text/plain", selection.getTextContent());
        event.dataTransfer.effectAllowed = "copy";

        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
    // Its drop puts the text in at the drop point, as a drop from outside goes in (#323). The selection is still the
    // dragged range, which the browser's own drop would replace. It lands in text or on an empty line; anywhere else
    // it is refused
    editor.registerCommand(
      DROP_COMMAND,
      (event) => {
        const selection = $getSelection();
        const hit = caretFromPoint(event.clientX, event.clientY, editor.getRootElement());
        const node = hit && $getNearestNodeFromDOMNode(hit.node);

        // A drawn input and a context list's line are kept empty: neither is a line to take text. Any drop there is
        // refused, before Lexical's own drop takes the dragged text from where it was (#352)
        if ($isKeptEmpty(node)) return (event.preventDefault(), true);

        if (!$spansOptions(selection)) return false;
        event.preventDefault();

        const target = $isTextNode(node) || ($isElementNode(node) && node.isEmpty()) ? node : null;

        if (!target || !event.dataTransfer) return true;

        const [offset, type] = $isTextNode(target)
          ? [hit!.offset, "text" as const]
          : [0, "element" as const];

        const drop = $createPoint(target.getKey(), offset, type);

        const [start, end] = selection.isBackward()
          ? [selection.focus, selection.anchor]
          : [selection.anchor, selection.focus];

        // Let go on the dragged text itself and nothing changes, as Lexical's own drop does. Its ends are outside it
        if (start.isBefore(drop) && drop.isBefore(end)) return true;
        const at = target.select(offset, offset);

        if (!$insert($plain(at), event.dataTransfer.getData("text/plain")))
          $insertDataTransferForRichText(event.dataTransfer, at);

        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
    editor.registerCommand(INSERT_LINE_BREAK_COMMAND, () => !!$plain(), COMMAND_PRIORITY_LOW),
    editor.registerCommand(FORMAT_TEXT_COMMAND, () => !!$plain(), COMMAND_PRIORITY_LOW),
    // A paste or drop into a plain-text block goes in as text, so no block lands between options (#323). One into a
    // block kept empty is refused: it would lose its first line there and leave the rest as a stray block after (#352)
    registerPlainInput(
      editor,
      (selection, text) => $isKeptEmpty($start(selection)) || $insert($plain(selection), text),
      COMMAND_PRIORITY_LOW,
    ),
  );
}

/** Restore the single leading form title and normalise identities, shared question settings, nesting and pages. */
export function keepFormTitle(editor: LexicalEditor) {
  return mergeRegister(
    editor.registerNodeTransform(RootNode, (root) => {
      const first = root.getFirstChild();

      if ($isFormTitleNode(first)) return;

      if (first) first.insertBefore($createFormTitleNode());
      else root.append($createFormTitleNode());
    }),
    // A title anywhere else (pasted, say) turns into plain text
    editor.registerNodeTransform(FormTitleNode, (title) => {
      if (!title.is($getRoot().getFirstChild())) title.replace($createParagraphNode(), true);
    }),
    editor.registerNodeTransform(RootNode, $normalizeDepths),
    editor.registerNodeTransform(RootNode, $markUnderItself),
    editor.registerNodeTransform(RootNode, $shareQuestionSettings),
    editor.registerNodeTransform(RootNode, $ensureBlockIds),
    editor.registerNodeTransform(RootNode, $ensureQuestionFields),
    editor.registerNodeTransform(RootNode, $normalizePages),
  );
}

/**
 * Typing only ever goes where you put the caret (gap check #1). Lexical can be left with no selection while the editor
 * keeps the focus: Esc twice, deleting selected blocks, a click on a widget, a rubber band that selects nothing. The
 * browser then types at the editor's start, into the form title. So a click on text while blocks are selected puts the
 * caret there (rich text's own click handler only empties the block selection), and an editor left with nothing
 * selected lets go of the focus.
 */
export function keepCaret(editor: LexicalEditor) {
  const onMarkerDown = (event: MouseEvent) => {
    const marker =
      event.button === 0 && event.target instanceof Element
        ? event.target.closest("[data-marker]")
        : null;

    if (!marker) return;
    event.preventDefault();
    editor.getRootElement()?.focus({ preventScroll: true });
    // Discrete: the caret is in place before the next key arrives
    editor.update(() => $getNearestNodeFromDOMNode(marker)?.getTopLevelElement()?.selectStart(), {
      discrete: true,
    });
  };

  return mergeRegister(
    // With blocks selected Lexical drops the DOM selection, so the browser would type a key at the editor's start,
    // into the form title, backwards. There's no text to type into: the key does nothing
    editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event) => {
        if (
          event.key.length !== 1 ||
          event.metaKey ||
          event.ctrlKey ||
          !$isNodeSelection($getSelection())
        )
          return false;
        event.preventDefault();

        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
    // A list number or an option's box sits outside the text: pressing on it puts the caret at the line's start. On
    // mousedown, before the browser can leave its own caret nowhere (the marker isn't editable); focus first, so Lexical
    // puts the DOM caret where its selection is
    editor.registerRootListener((root, previous) => {
      previous?.removeEventListener("mousedown", onMarkerDown);
      root?.addEventListener("mousedown", onMarkerDown);
    }),
    // Input boxes are drawn, with nothing to type in: a click selects their block
    editor.registerCommand(
      CLICK_COMMAND,
      (event) => {
        const drawn =
          event.target instanceof Element
            ? event.target.closest("[data-date], [data-drawn]")
            : null;

        const block = drawn && $getNearestNodeFromDOMNode(drawn)?.getTopLevelElement();

        if (!block) return false;
        $selectNodes([block]);

        return true;
      },
      COMMAND_PRIORITY_NORMAL,
    ),
    editor.registerCommand(
      CLICK_COMMAND,
      () => {
        if (!$isNodeSelection($getSelection())) return false;
        const range = $createRangeSelectionFromDom(window.getSelection(), editor);

        if (!range) return false;
        $setSelection(range);

        return true;
      },
      COMMAND_PRIORITY_LOW, // ahead of rich text's handler, at the editor's priority
    ),
    editor.registerUpdateListener(({ editorState }) => {
      const root = editor.getRootElement();

      if (!root || document.activeElement !== root) return;

      const lost = editorState.read(
        () => {
          const selection = $getSelection();

          return !selection || ($isNodeSelection(selection) && !selection.getNodes().length);
        },
        { editor },
      );

      if (lost) root.blur();
    }),
  );
}
