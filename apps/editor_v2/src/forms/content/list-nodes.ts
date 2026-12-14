import {
  $create,
  $getState,
  $getStateChange,
  $setState,
  createState,
  ElementNode,
  type LexicalNode,
  type RangeSelection,
} from "lexical";
import { container, placeholder, el, $static } from "@/editor/react";
import { cn } from "../../cn";
import { $depth, $setDepth } from "../canvas/block-state";
import { $native } from "../formats/native/native-state";

/** What the canvas says on the line that stands for a list's items read from a context (#271). */
export const polyclinicContactNote =
  "The applicant’s polyclinic contact details go here. The form fills them in, so you can’t edit them.";

/** Whether this is the line that stands for its list's items read from a context, which nobody edits. */
export function $isContextLine(line: LexicalNode) {
  const native = $native(line),
    // SAFETY: a list's config is the one the contract checked on import.
    items = (native.content?.config as { items?: unknown } | undefined)?.items;

  return native.part === "list-item" && !!items && !Array.isArray(items);
}

const $sourceNote = (line: LexicalNode) =>
  $isContextLine(line) ? polyclinicContactNote : undefined;

/** Text typed on a context's line goes: the form fills it in. Export refuses any that gets past this. */
function $keepContextLineEmpty(line: ElementNode) {
  if ($isContextLine(line) && !line.isEmpty()) line.clear();
}

/** GovBB's list line: one root block per item, so the gutter and selection work per line. */
function $listLineDOM(line: BulletNode | NumberNode, kind: "bullet" | "number", index = 0) {
  const note = $sourceNote(line),
    dom = el(
      "div",
      cn(container, "relative py-1 pl-6 [&:not(:has(+[data-list]))]:pb-2 data-list-end:pb-2"),
      { "data-list": kind },
    );

  dom.toggleAttribute("data-list-end", $getState(line, listEndState));

  const noteId = note && `list-note-${crypto.randomUUID()}`;

  const marker = $static(
    "span",
    "absolute top-1 right-[calc(100%-1.125rem)] flex h-[1.5em] items-center whitespace-nowrap tabular-nums",
    { "data-marker": "" },
  );

  if (kind === "bullet") marker.append(el("span", "size-1.5 rounded-full bg-current"));
  else marker.textContent = `${index + 1}.`;
  dom.append(
    marker,
    el("div", cn("min-w-0 leading-[1.5]", placeholder), {
      "data-text": "",
      "data-placeholder": note ? "" : "List item",
      // Also a description of the line, as a screen reader's focus mode can skip uneditable text
      ...(noteId && { "aria-describedby": noteId }),
    }),
  );

  // Read out, unlike most drawn text, as it's the only thing on the line
  if (note)
    dom.append(
      Object.assign(
        $static("p", "text-muted leading-[1.5]", { "aria-hidden": "false", id: noteId! }),
        { textContent: note },
      ),
    );

  return dom;
}

export class BulletNode extends ElementNode {
  override $config() {
    return this.config("bullet", { extends: ElementNode, $transform: $keepLine });
  }
  override createDOM() {
    return $listLineDOM(this, "bullet");
  }
  override updateDOM(prev: this, dom: HTMLElement) {
    $updateListEnd(this, prev, dom);

    return false;
  }
  override getDOMSlot(dom: HTMLElement) {
    return super.getDOMSlot(dom).withElement(dom.querySelector<HTMLElement>("[data-text]")!);
  }
  override insertNewAfter(_: RangeSelection, restoreSelection = true) {
    const next = $setDepth($createBulletNode(), $depth(this));
    this.insertAfter(next, restoreSelection);

    return next;
  }
}

/** A numbered item's place in its list, kept by NumberNode's transform. */
export const listIndexState = createState("listIndex", {
  parse: (v) => (typeof v === "number" ? v : 0),
});

/** Whether the line touches a line of another list below it, so the canvas draws the gap a list ends with (#428). */
export const listEndState = createState("listEnd", { parse: (v) => v === true });

function $updateListEnd(
  line: BulletNode | NumberNode,
  prev: BulletNode | NumberNode,
  dom: HTMLElement,
) {
  if ($getStateChange(line, prev, listEndState))
    dom.toggleAttribute("data-list-end", $getState(line, listEndState));
}

/**
 * Numbers the touching list lines a line is among, as a change to any of them can move the count of the rest. A
 * numbered line counts on from the last of its list at its depth, past lines nested under them, and from 1 under each
 * line it sits under (#429). A line of another kind, or of another list, starts the count again (#362), and the line
 * above it ends its list (#428).
 */
function $numberLines(line: BulletNode | NumberNode) {
  let first: LexicalNode = line;

  for (let prev = first.getPreviousSibling(); $isListLine(prev); prev = first.getPreviousSibling())
    first = prev;
  // The last numbered line at each depth, and its list
  const last: ({ index: number; owner: string | undefined } | undefined)[] = [];

  for (let next: LexicalNode | null = first; $isListLine(next); next = next.getNextSibling()) {
    const depth = $depth(next),
      { owner } = $native(next),
      above = last[depth],
      below = next.getNextSibling();

    $setState(next, listEndState, () => $isListLine(below) && $native(below).owner !== owner);

    // A line ends the counts nested under the line above it
    last.length = depth;

    if (!(next instanceof NumberNode)) continue;
    const index = above && above.owner === owner ? above.index + 1 : 0;

    $setState(next, listIndexState, () => index);
    last[depth] = { index, owner };
  }
}

const $keepLine = (line: BulletNode | NumberNode) => {
  $keepContextLineEmpty(line);
  $numberLines(line);
};

export class NumberNode extends ElementNode {
  override $config() {
    return this.config("number", { extends: ElementNode, $transform: $keepLine });
  }
  override createDOM() {
    return $listLineDOM(this, "number", $getState(this, listIndexState));
  }
  override updateDOM(prev: this, dom: HTMLElement) {
    $updateListEnd(this, prev, dom);

    if ($getStateChange(this, prev, listIndexState))
      dom.querySelector("[data-marker]")!.textContent = `${$getState(this, listIndexState) + 1}.`;

    return false;
  }
  override getDOMSlot(dom: HTMLElement) {
    return super.getDOMSlot(dom).withElement(dom.querySelector<HTMLElement>("[data-text]")!);
  }
  override insertNewAfter(_: RangeSelection, restoreSelection = true) {
    const next = $setDepth($createNumberNode(), $depth(this));
    this.insertAfter(next, restoreSelection);

    return next;
  }
}

export const $createBulletNode = (): BulletNode => $create(BulletNode);

export const $createNumberNode = (): NumberNode => $create(NumberNode);

export const $createListLine = (kind: "bullet" | "number") =>
  kind === "bullet" ? $createBulletNode() : $createNumberNode();

export const $isListLine = (
  node: LexicalNode | null | undefined,
): node is BulletNode | NumberNode => node instanceof BulletNode || node instanceof NumberNode;

/** Consecutive lines of the same list kind and depth. */
export function $listRun(line: LexicalNode) {
  const $same = (node: LexicalNode | null): node is BulletNode | NumberNode =>
    $isListLine(node) && node.getType() === line.getType() && $depth(node) === $depth(line);

  let first = line;

  for (let prev = first.getPreviousSibling(); $same(prev); prev = first.getPreviousSibling())
    first = prev!;
  const run: (BulletNode | NumberNode)[] = [];

  for (let next: LexicalNode | null = first; next && $same(next); next = next.getNextSibling())
    run.push(next);

  return run;
}
