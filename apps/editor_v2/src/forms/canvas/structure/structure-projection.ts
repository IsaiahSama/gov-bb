import {
  $getSelection,
  $isDecoratorNode,
  $isParagraphNode,
  $isRangeSelection,
  COMMAND_PRIORITY_CRITICAL,
  CUT_COMMAND,
  KEY_DOWN_COMMAND,
  mergeRegister,
  type LexicalEditor,
} from "lexical";
import { $stateTag } from "@/editor/react";
import {
  $answerHidden,
  $blockGroup,
  $blockKind,
  $depth,
  $formBlocks,
  $isFoldedAway,
  $isInput,
  $isOptionNode,
  $isPageBreak,
  $isQuestionNode,
  $nested,
  $settings,
} from "../form-nodes";
import { $installedField } from "../field-context";
import { $isListLine } from "../../content/list-nodes";
import { $native } from "../../formats/native/native-state";
import { $underItself } from "../nesting";
import { fieldWidthOf } from "../preset-settings";
import type { FieldWidth } from "../../model/field-settings";

/**
 * Keys pressed in a decorator's inputs and dropdowns are theirs. Lexical otherwise runs them
 * against its last selection: Enter in a field would add a paragraph, ⌘Z would undo the form.
 */
export function isolateDecorators(editor: LexicalEditor) {
  const inDecorator = (event: Event | null) =>
    event?.target instanceof Element && !!event.target.closest("[data-lexical-decorator]");

  return mergeRegister(
    editor.registerCommand(KEY_DOWN_COMMAND, inDecorator, COMMAND_PRIORITY_CRITICAL),
    editor.registerCommand(CUT_COMMAND, inDecorator, COMMAND_PRIORITY_CRITICAL),
  );
}

/** Retain the add-option affordance while the caret remains inside its option list. */
export function markCurrentBlock(editor: LexicalEditor) {
  let adding: HTMLElement | null = null;

  return editor.registerUpdateListener(({ editorState }) => {
    if (document.activeElement !== editor.getRootElement()) return;
    editorState.read(
      () => {
        const selection = $getSelection();

        const block = $isRangeSelection(selection)
          ? selection.anchor.getNode().getTopLevelElement()
          : null;

        if (!block) return;

        const last = $isOptionNode(block)
          ? $blockGroup(block).filter($isOptionNode).at(-1)
          : undefined;

        adding?.removeAttribute("data-adding");
        adding = last && !$nested(last).length ? editor.getElementByKey(last.getKey()) : null;
        adding?.setAttribute("data-adding", "");
      },
      { editor },
    );
  });
}

/**
 * Project shared question settings onto labels, hints and answer blocks. Optional markers belong on the first
 * visible block; hidden and folded states also apply to plain Lexical paragraphs and headings.
 * This walks all blocks because each projection may depend on neighbouring blocks in its question.
 */
export function markBlocks(editor: LexicalEditor) {
  return editor.registerUpdateListener(({ editorState }) =>
    editorState.read(
      () => {
        const hints = new Set<string>();

        for (const block of $formBlocks()) {
          if ($isQuestionNode(block))
            for (const inner of $blockGroup(block))
              if ($isParagraphNode(inner)) hints.add(inner.getKey());
        }

        // A wholly hidden question says Hidden once, on its first block, and a hidden answer once, on its first block.
        // A title hidden alone is a label hidden on the page, which its own tag says (#326)
        const quiet = new Set<string>();

        for (const block of $formBlocks()) {
          if (!$isInput(block)) continue;
          const group = $blockGroup(block);
          const inputs = group.filter($isInput);

          if (group.every((inner) => $settings(inner).hidden))
            for (const inner of group.slice(1)) quiet.add(inner.getKey());
          else if ($answerHidden(block))
            for (const inner of inputs.slice(1)) quiet.add(inner.getKey());
          else if (
            $isQuestionNode(group[0]) &&
            $settings(inputs[0]!).hideLabel === true &&
            ($installedField($blockKind(inputs[0]!))?.capabilities.hideLabel ?? true)
          )
            quiet.add(group[0].getKey());
        }

        const widths = new Map<string, FieldWidth | undefined>();

        for (const block of $formBlocks()) {
          if (!$isInput(block) || widths.has(block.getKey())) continue;
          const width = fieldWidthOf($blockKind(block), $settings(block));

          for (const inner of $blockGroup(block)) widths.set(inner.getKey(), width);
        }

        for (const block of $formBlocks()) {
          const dom = editor.getElementByKey(block.getKey());

          if (!dom) continue;

          if (!$isPageBreak(block)) dom.hidden = $isFoldedAway(block);
          // A list's nested item is hidden with the item it sits under, as form-runtime hides it, which that item's
          // tag says (#430)
          let host = $isListLine(block) && $depth(block) ? block.getPreviousSibling() : null;

          while (host && $depth(host) >= $depth(block)) host = host.getPreviousSibling();

          // Only a line of its own list: a list placed under another list's last line (#392) isn't one of its items
          const underHidden =
            $isListLine(host) &&
            $native(host).owner === $native(block).owner &&
            !!$settings(host).hidden;

          const hidden = !!$settings(block).hidden || underHidden;
          const said = underHidden || quiet.has(block.getKey());
          dom.toggleAttribute("data-hidden", hidden);
          dom.toggleAttribute("data-hint", hints.has(block.getKey()));

          const everyAnswer =
            !hints.has(block.getKey()) && block.is($blockGroup(block)[0]) && $underItself(block);

          // Hidden (#304) and Shown for every answer (#296) in words: real text after the block's own, which the editor
          // keeps its children before (data-block-tag). React draws a widget after whatever its block holds when it
          // renders, so a widget's tag goes first: the same place whichever is drawn first
          const words = [hidden && !said && "Hidden", everyAnswer && "Shown for every answer"]
            .filter(Boolean)
            .join(". ");

          // A hidden block whose question says Hidden on an earlier block says it to a screen reader that lands on it, as
          // a description, which reading through the question skips (#384). A label hidden alone has its own tag
          if (hidden && said && !$isQuestionNode(block))
            dom.setAttribute("aria-description", "Hidden");
          else dom.removeAttribute("aria-description");

          let blockTag = dom.querySelector<HTMLElement>(":scope > [data-block-tag]");

          if (words && !blockTag) {
            blockTag = $stateTag("", "flex w-fit pt-1");
            blockTag.dataset.blockTag = "";

            // After a widget's Disabled tag, which is prepended, so they read Disabled, Hidden whichever came first
            const disabledTag = dom.querySelector(":scope > [data-disabled-tag]");

            if (!$isDecoratorNode(block)) dom.append(blockTag);
            else if (disabledTag) disabledTag.after(blockTag);
            else dom.prepend(blockTag);
          }

          if (blockTag) {
            blockTag.hidden = !words;
            blockTag.firstChild!.textContent = words;
          }

          const width = widths.get(block.getKey());

          if (width === "short" || width === "medium") dom.dataset.width = width;
          else delete dom.dataset.width;
          const firstAnswer = $blockGroup(block).find($isInput);
          const disabled = !!firstAnswer && $settings(firstAnswer).isDisabled === true;
          dom.toggleAttribute("data-disabled", disabled && $isInput(block));
          let disabledTag = dom.querySelector<HTMLElement>(":scope > [data-disabled-tag]");

          if ($isInput(block) && disabled && !disabledTag) {
            disabledTag = $stateTag("Disabled", "mb-2 inline-flex", {
              text: "People cannot answer this field. You can still edit its question and settings.",
              side: "top",
            });
            disabledTag.dataset.disabledTag = "";
            dom.prepend(disabledTag);
          }

          if (disabledTag) disabledTag.hidden = !disabled;
          const optional = dom.querySelector<HTMLElement>("[data-optional]");

          if (!optional) continue;
          const group = $blockGroup(block);
          const input = group.find($isInput);
          // A hidden question isn't asked, so it isn't optional either (#84)
          optional.hidden = !(
            input &&
            !$settings(input).required &&
            block.is(group[0]) &&
            $native(input).question?.kind !== "hidden"
          );
        }
      },
      { editor },
    ),
  );
}
