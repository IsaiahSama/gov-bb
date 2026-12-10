import type { FormRegistryEntry } from "../../forms/form-registry/definition";
import type { FormEditorDefinition } from "../../forms/definition";
import { formDefinition } from "../../forms/definition";
import { resolveNativeField } from "../../forms/native";
import { nativeBlocks, type RichText, type QuestionBase } from "../../forms/formats/native/schema";
import { useEditorDefinition, RendererHost } from "@/editor/react";
import { cn } from "../../cn";
import { PreviewQuestion } from "../../ui/preview-sheet";

const text = (rich: RichText): string =>
  typeof rich === "string"
    ? rich
    : rich
        .map((item) =>
          typeof item === "string"
            ? item
            : "text" in item
              ? item.text
              : "link" in item
                ? text(item.content)
                : "break" in item
                  ? "\n"
                  : "",
        )
        .join("");

function hintText(hint: QuestionBase["hint"]): string {
  if (!hint) return "";

  if (typeof hint === "string") return hint;
  const first = hint[0];
  const separator = first && typeof first === "object" && "type" in first ? "\n" : "";

  return hint
    .map((part) => (typeof part === "object" && "type" in part ? text(part.content) : text([part])))
    .join(separator);
}

export function registryPreviewQuestions(
  entry: FormRegistryEntry,
  definition?: FormEditorDefinition,
) {
  const blocks = entry.scope === "form" ? nativeBlocks(entry.form) : entry.blocks;

  return blocks.flatMap((block) => {
    if (block.type !== "question") return [];

    const configuration =
      block.config && typeof block.config === "object" ? block.config : undefined;

    const rawWidth = configuration && "width" in configuration ? configuration.width : undefined;

    const width =
      rawWidth === "short" || rawWidth === "medium" || rawWidth === "long" ? rawWidth : undefined;

    const mask =
      configuration && "mask" in configuration && typeof configuration.mask === "string"
        ? configuration.mask
        : undefined;

    const parent = block.layout?.under;

    const owner =
      parent && "question" in parent
        ? blocks.find((candidate) => candidate.id === parent.question)
        : undefined;

    const under =
      owner?.type === "question" && parent && "option" in parent
        ? owner.options?.find((option) => option.id === parent.option)?.label
        : undefined;

    const hint = hintText(block.hint);

    return [
      {
        key: block.id,
        label: text(block.label),
        under: under && text(under),
        hint: hint || undefined,
        kind: definition ? (resolveNativeField(block, definition)?.kind ?? block.kind) : block.kind,
        required: block.required?.value === true,
        width,
        mask,
        options: block.options?.slice(0, 3).map((option) => text(option.label)) ?? [],
        more: Math.max(0, (block.options?.length ?? 0) - 3),
      },
    ];
  });
}

/** The preview resolves the same native payload against the same installed modules as insertion. */
export function RegistryEntryPreview({ entry }: { entry: FormRegistryEntry }) {
  const definition = formDefinition(useEditorDefinition());

  return registryPreviewQuestions(entry, definition).map(
    ({ key, label, hint, kind, required, width, mask, options, more, under }) => (
      <div
        key={key}
        className={cn("not-first:mt-5", under && "ml-2.5 border-l-8 border-highlight pl-7")}
      >
        <PreviewQuestion label={label} hint={hint} optional={!required}>
          <RendererHost name={`field-preview:${kind}`} props={{ width, mask, more, options }} />
        </PreviewQuestion>
      </div>
    ),
  );
}
