import {
  $createParagraphNode,
  $getSelection,
  $isBlockElementNode,
  CONTROLLED_TEXT_INSERTION_COMMAND,
  PASTE_COMMAND,
  SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
  mergeRegister,
  type BaseSelection,
  type CommandListenerPriority,
  type ElementNode,
  type LexicalEditor,
  type ParagraphNode,
} from "lexical";
import { $depth, $setDepth, $settings, $setSettings } from "../canvas/block-state";

/** Enter at the start keeps the styled block intact and opens body text above it. */
export function $paragraphBefore(block: ElementNode): boolean {
  block.insertBefore($setDepth($createParagraphNode(), $depth(block)));

  return true;
}

/** Preserve the original block's text, nesting and visibility when leaving its presentation. */
export function $toText(block: ElementNode): ParagraphNode {
  const line = $setDepth(
    $setSettings($createParagraphNode(), { hidden: $settings(block).hidden }),
    $depth(block),
  );

  block.replace(line, true);
  line.selectStart();

  return line;
}

/**
 * Hand `$insert` the text of every paste or drop, with the selection it goes in at, for blocks that take plain text
 * (#320, #323). `$insert` returns false to leave the input to rich text. Text can be empty, as from an empty paragraph:
 * the input then goes in as nothing.
 */
export const registerPlainInput = (
  editor: LexicalEditor,
  $insert: (selection: BaseSelection | null, text: string) => boolean,
  priority: CommandListenerPriority,
) =>
  mergeRegister(
    // A paste with no text/plain goes on to rich text, which hands any HTML to the clipboard-nodes handler below
    editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        const text =
          (event instanceof ClipboardEvent && event.clipboardData?.getData("text/plain")) || "";

        return !!text && $insert($getSelection(), text) && (event.preventDefault(), true);
      },
      priority,
    ),
    // Plain lines dropped from outside, which rich text would split at each line, or tabs, which it would make tab
    // nodes (#323). Other text (a spelling replacement, a yank) goes in as rich text puts it
    editor.registerCommand(
      CONTROLLED_TEXT_INSERTION_COMMAND,
      (input) => {
        const text =
          (input instanceof InputEvent && input.dataTransfer?.getData("text/plain")) || "";

        return /\r?\n|\t/.test(text) && $insert($getSelection(), text);
      },
      priority,
    ),
    // Everything else rich text pastes or drops (HTML, a drag within the editor) comes here as nodes, whose blocks
    // would split the line: they go in as their text, a line per block (#323). No nodes (an image's HTML) is left to
    // rich text, which inserts nothing and keeps the selected text
    editor.registerCommand(
      SELECTION_INSERT_CLIPBOARD_NODES_COMMAND,
      ({ nodes, selection }) =>
        nodes.length > 0 &&
        $insert(
          selection,
          nodes
            .map(
              (node, i) =>
                (i && ($isBlockElementNode(node) || $isBlockElementNode(nodes[i - 1]!))
                  ? "\n"
                  : "") + node.getTextContent(),
            )
            .join(""),
        ),
      priority,
    ),
  );
