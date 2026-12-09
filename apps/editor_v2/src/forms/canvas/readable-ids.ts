import { $isHeadingNode } from "@lexical/rich-text";
import {
  autoId,
  type IdItem,
  RESERVED_PAGE_IDS,
  type Resolved,
  resolveIds,
} from "../model/identities";
import { $installedContent, $installedContents, $installedField } from "./field-context";
import {
  $blockGroup,
  $blockId,
  $blockKind,
  $formBlocks,
  $isInput,
  $isOptionNode,
  $isPageBreak,
  $isQuestionNode,
  $pageBlocks,
  $pageType,
  $questionKey,
  $settings,
  $typedPageTitle,
} from "./form-nodes";
import { presetOf } from "./preset-settings";

export const kindName = (kind: string) =>
  $installedField(kind)?.label ??
  $installedContents().find((content) => content.kind === kind)?.label ??
  kind;

/** SSB IDs are separate from the stable keys used by logic and mentions. */
export function $ssbIds() {
  const blocks = $formBlocks();
  const starts = blocks.filter((block, index) => index === 0 || $isPageBreak(block));
  const fixedPages = new Map<string, string>();

  for (const [type, id] of Object.entries({
    "check-answers": "check-your-answers",
    declaration: "declaration",
    confirmation: "submission-confirmation",
  })) {
    const start = starts.find((start) => $pageType(start) === type);

    if (start) fixedPages.set(start.getKey(), id);
  }

  const declaration = starts.find((start) => $pageType(start) === "declaration");
  const confirmation = declaration && $pageBlocks(declaration).find($isInput);
  const fields: IdItem[] = [];
  const options = new Map<string, Resolved>();
  const seen = new Set<string>();

  for (const block of blocks) {
    const content = $installedContent(block);

    if (content?.fieldId) {
      const settings = $settings(block);
      fields.push({
        key: $blockId(block),
        pinned: typeof settings.fieldId === "string" ? settings.fieldId : undefined,
        auto: content.fieldId(block.getTextContent().trim()),
      });
    }

    if (!$isInput(block)) continue;
    const key = $questionKey(block);

    if (seen.has(key)) continue;
    seen.add(key);
    const group = $blockGroup(block);
    const settings = $settings(block);
    const preset = presetOf(settings, $blockKind(block));
    const title = group.find($isQuestionNode)?.getTextContent().trim();
    fields.push({
      key,
      pinned: typeof settings.fieldId === "string" ? settings.fieldId : undefined,
      auto:
        preset && title === settings.sourceLabel && typeof settings.sourceFieldId === "string"
          ? settings.sourceFieldId
          : autoId(
              title || String(settings.name ?? "").trim() || kindName($blockKind(block)),
              "field",
              "field-",
            ),
      fixed: block === confirmation ? "declaration-confirmed" : undefined,
    });

    const items = group.filter($isOptionNode).map((option, index): IdItem => {
      const own = $settings(option);
      const copied = typeof own.sourceOptionValue === "string" ? own.sourceOptionValue : undefined;

      return {
        key: option.getKey(),
        pinned: typeof own.optionValue === "string" ? own.optionValue : undefined,
        auto: own.other
          ? "other"
          : (copied ?? autoId(option.getTextContent(), `option-${index + 1}`, "option-")),
      };
    });

    for (const [key, value] of resolveIds(items, new Set(), (value) => !!value.trim()))
      options.set(key, value);
  }

  const pages = resolveIds(
    starts.map((start): IdItem => {
      const index = starts.indexOf(start);
      const next = starts[index + 1];

      const content = blocks.slice(
        blocks.indexOf(start) + 1,
        next ? blocks.indexOf(next) : blocks.length,
      );

      const heading = content.find(
        (block) =>
          ($isQuestionNode(block) || $isHeadingNode(block)) && block.getTextContent().trim(),
      );

      const settings = $settings(start);

      return {
        key: start.getKey(),
        pinned: typeof settings.pageId === "string" ? settings.pageId : undefined,
        auto: autoId(
          $typedPageTitle(start) || heading?.getTextContent() || "",
          `page-${index + 1}`,
          "page-",
        ),
        fixed: fixedPages.get(start.getKey()),
      };
    }),
    RESERVED_PAGE_IDS,
  );

  return { fields: resolveIds(fields), pages, options };
}
