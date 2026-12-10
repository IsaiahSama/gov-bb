import { createFormSourceDialect } from "../formats/markdown/dialect";
import { formDefinition } from "../definition";
import {
  $getRoot,
  type SerializedEditorState,
  type SerializedLexicalNode,
  type SerializedElementNode,
} from "lexical";
import { createHeadlessEditor, type EditorDefinition } from "@/editor";
import { $migrateLegacyConditions } from "../conditional-logic/logic-migration";
import { prepareNativeBindings } from "../formats/native/native-preparation";
import { $renameRefusedIds, refusedId } from "../formats/native/native-copy";
import { rawNative, type NativeRawNode } from "../formats/native/native-state";
import { autoId } from "../model/identities";
import {
  $blockKind,
  $formBlocks,
  $isInput,
  $isOptionNode,
  $setSettings,
  $settings,
} from "./form-nodes";
import { presetOf } from "./preset-settings";

export function createFormRuntime(definition: EditorDefinition) {
  const runtime = {
    definition,
    validate: definition.validateDocument,
    /** After the loader's own check, so a renamed id reads as a migration and the original is kept (#41). */
    prepareNative(state: SerializedEditorState) {
      const native = prepareNativeBindings(state, formDefinition(definition));

      // SAFETY: a prepared editor state's children are serialized nodes that may carry native NodeState.
      if (
        !(native.state.root.children as NativeRawNode[]).some((node) => refusedId(rawNative(node)))
      )
        return native;

      return { ...native, state: runtime.prepare(native.state, $renameRefusedIds), migrated: true };
    },
    hydrate(state: SerializedEditorState) {
      const editor = createHeadlessEditor(definition, state, { prepare: false });

      try {
        return editor.getEditorState().toJSON();
      } finally {
        editor.dispose();
      }
    },
    prepare(state?: SerializedEditorState, create?: () => void, upgrade?: "legacy" | "markdown") {
      const editor = createHeadlessEditor(definition, state, { prepare: false });

      try {
        editor.update(
          () => {
            create?.();
            definition.$normalizeInitial();

            if (upgrade) {
              if (upgrade === "legacy") $freezeRegistryOptions();
              $migrateLegacyConditions();
            }

            for (const node of $getRoot().getChildren()) node.markDirty();
          },
          { discrete: true },
        );

        return definition.validateDocument(editor.getEditorState().toJSON());
      } finally {
        editor.dispose();
      }
    },
  };

  return {
    ...runtime,
    prepareLegacy(value: unknown) {
      const state = definition.validateDocument(value);
      const form = formDefinition(definition);

      const dialect = createFormSourceDialect(
        form.fields.map((field) => field.source),
        form.contents.map((content) => content.source),
      );

      const before = dialect.fromEditor(legacyValidationCopy(state));
      const parsed = runtime.hydrate(state);
      const after = dialect.fromEditor(legacyValidationCopy(parsed));

      if (dialect.semanticFingerprint(before) !== dialect.semanticFingerprint(after))
        throw new Error(
          "This saved draft contains properties the editor cannot preserve. Download the original draft to recover them.",
        );

      return runtime.prepare(state, undefined, "legacy");
    },
  };
}

export type FormRuntime = ReturnType<typeof createFormRuntime>;

/** Existing registry questions become snapshots before their definitions can change. */
function $freezeRegistryOptions() {
  for (const node of $formBlocks()) {
    if (!$isInput(node)) continue;
    const settings = $settings(node);
    const preset = presetOf(settings, $blockKind(node));

    if (!preset) continue;

    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Saved field settings are unvalidated draft data.
    if (typeof settings.sourceFieldId !== "string")
      $setSettings(node, { sourceFieldId: preset.fieldId, sourceLabel: preset.label });

    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Saved field settings are unvalidated draft data.
    if (!$isOptionNode(node) || typeof settings.sourceOptionValue === "string") continue;

    const value =
      preset.optionValues?.[node.getTextContent()] ??
      autoId(node.getTextContent(), "option", "option-");

    $setSettings(node, { sourceOptionValue: value });
  }
}

/** Add missing page headings only to the validation copy, before legacy draft migration. */
function legacyValidationCopy(state: SerializedEditorState): SerializedEditorState {
  const copy = structuredClone(state);

  // SAFETY: validated editor nodes may have a widget tag and NodeState settings; property values remain unknown when inspecting legacy page roles.
  const nodes = copy.root.children as (SerializedLexicalNode &
    Partial<SerializedElementNode> & {
      widget?: unknown;
      $?: { settings?: Record<string, unknown> };
    })[];

  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;

    if (
      node.type !== "form-title" &&
      !(node.type === "widget" && (node.widget ?? "page-break") === "page-break")
    )
      continue;

    if (["check-answers", "declaration"].includes(String(node.$?.settings?.pageType))) continue;

    if (nodes[i + 1]?.type !== "page-title")
      nodes.splice(i + 1, 0, {
        type: "page-title",
        children: [],
        version: 1,
        format: "",
        indent: 0,
        direction: null,
      });
  }

  return copy;
}
