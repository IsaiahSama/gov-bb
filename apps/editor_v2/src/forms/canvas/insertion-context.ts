import { $isHeadingNode } from "@lexical/rich-text";
import { $isParagraphNode, type LexicalNode } from "lexical";
import type { ActionContext } from "@/editor";
import {
  $blockGroup,
  $depth,
  $depthAt,
  $isFormTitleNode,
  $isInput,
  $isPageBreak,
  $isQuestionNode,
  $isShowHideNode,
  $pageType,
  confirmationContentKinds,
} from "./form-nodes";
import { $canAddFollowUp } from "./nesting";

export type FormInsertionRole = "question" | "answer" | "layout" | "registry" | "advanced";

export function $formInsertionContext(block: LexicalNode | null | undefined) {
  let page = block;

  while (page && !$isPageBreak(page) && !$isFormTitleNode(page)) page = page.getPreviousSibling();

  const type = page && $pageType(page),
    confirmation = type === "confirmation",
    asksNothing = type === "check-answers" || type === "result";

  if (!block || !($isQuestionNode(block) || $isParagraphNode(block)))
    return { confirmation, asksNothing, answer: false };
  const depth = $depth(block);
  let title: LexicalNode | null = block;

  while (title && $depth(title) === depth && ($isParagraphNode(title) || $isHeadingNode(title)))
    title = title.getPreviousSibling();

  const answer =
    $isQuestionNode(title) && $depth(title) === depth && !$blockGroup(title).some($isInput);

  return { confirmation, asksNothing, answer };
}

/**
 * A block of this kind made at `depth` after `block`, or in its place, that a v2 definition can't hold (#193): a
 * question label on a page that can't ask a question, so no answer can follow it, or a Details inside another.
 */
export function $unholdable(kind: string | undefined, block: LexicalNode, depth = $depth(block)) {
  if (kind === "question") {
    const { confirmation, asksNothing } = $formInsertionContext(block);

    return confirmation || asksNothing;
  }

  if (kind !== "show-hide") return false;

  // The blocks it would sit under, outward
  for (let host: LexicalNode | null = block; host && depth > 0; host = host.getPreviousSibling())
    if ($depth(host) < depth) {
      if ($isShowHideNode(host)) return true;
      depth = $depth(host);
    }

  return false;
}

/** Field modules supply semantic roles; policy never needs their action IDs. */
export function $canInsertFormAction(
  { target, request }: ActionContext,
  role: FormInsertionRole,
  kind?: string,
) {
  if (
    request.mode === "follow-up" &&
    (!$canAddFollowUp(target) || role === "advanced" || kind === "page-break")
  )
    return false;
  const context = $formInsertionContext(target);

  if (
    $unholdable(
      kind,
      target,
      $isParagraphNode(target) && target.isEmpty() ? $depth(target) : $depthAt(target),
    )
  )
    return false;

  if (context.confirmation)
    return role === "layout" && (kind === "page-break" || confirmationContentKinds.has(kind ?? ""));

  // A Check your answers or result page asks nothing either, but holds any content, and rules and values, written
  // for the whole form, can be placed there (#389)
  if (context.asksNothing && (role === "question" || role === "answer" || role === "registry"))
    return false;

  return role === "answer" ? context.answer : role === "question" ? !context.answer : true;
}
