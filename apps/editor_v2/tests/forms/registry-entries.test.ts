import { expect, test } from "vitest";
import { $getRoot } from "lexical";
import { executeAction, rankActions } from "../../src/editor/core/actions";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { govbbFormRegistryEntries } from "../../src/presets/form-registry/entries";
import { registryPreviewQuestions } from "../../src/presets/form-registry/preview";
import {
  nativeBlocks,
  nativeFormFromBlocks,
  remapNativeForm,
  type AnyFormBlock,
  type AnyFormElement,
} from "../../src/forms/formats/native/schema";
import { registryDocument } from "../../src/forms/form-registry/validation";
import { nativeHost, nativeOutput } from "../helpers/native-form";
import baseline from "../fixtures/forms/registry-entry-baseline.json";

function identities(blocks: readonly AnyFormBlock[]) {
  const blockMap = new Map<string, string>(),
    options = new Map<string, Map<string, string>>();

  blocks.forEach((block, index) => {
    blockMap.set(block.id, `block-${index}`);

    if (block.type === "question")
      options.set(
        block.id,
        new Map(block.options?.map((option, index) => [option.id, `option-${index}`])),
      );
  });

  return { blocks: blockMap, options };
}

for (const entry of govbbFormRegistryEntries)
  test(`${entry.title}: native insertion and configured preview use the same defaults`, () => {
    const editor = nativeHost();

    try {
      expect(
        executeAction(editor, govbbFormEditor, entry.key, {
          targetKey: editor.read(() => $getRoot().getLastChild()!.getKey()),
        }).executed,
      ).toBe(true);

      // The entry's envelope holds its blocks on one page; export lifts its logic to form level (#43)
      const document = registryDocument(entry),
        expected = nativeFormFromBlocks(document, nativeBlocks(document)),
        actual = nativeOutput(editor),
        // SAFETY: a ref is compared as export writes it, against the entry's own export of it (#28).
        inserted = actual.steps.flatMap((step) => step.elements) as AnyFormElement[],
        blocks = inserted.slice(0, expected.steps[0]!.elements.length);

      for (const extra of inserted.slice(blocks.length))
        expect(extra).toMatchObject({ type: "content", kind: "paragraph", content: "" });

      const page = remapNativeForm(
          { ...actual, steps: [{ ...actual.steps[0]!, elements: blocks }] },
          identities(blocks),
        ),
        envelope = remapNativeForm(
          expected,
          // SAFETY: as above.
          identities(expected.steps[0]!.elements as AnyFormElement[]),
        );

      expect(page.steps[0]!.elements).toEqual(envelope.steps[0]!.elements);
      expect(page.logic).toEqual(envelope.logic);
      const previews = registryPreviewQuestions(entry, govbbFormEditor);
      expect(previews.map((preview) => preview.label)).toEqual(
        entry.blocks
          .filter((block) => block.type === "question")
          .map((block) => String(block.label)),
      );
      expect(
        previews.every((preview) =>
          govbbFormEditor.fields.some((field) => field.kind === preview.kind),
        ),
      ).toBe(true);
    } finally {
      editor.dispose();
    }
  });

test("every catalog ID retains its order and search aliases; complete forms stay outside fragment actions", () => {
  const actions = govbbFormEditor.actions.filter((action) => action.group === "Form registry");
  expect(actions.map((action) => action.id)).toEqual(baseline);

  for (const action of actions)
    for (const query of ["Team blocks", "GovBB fields", "Form registry"])
      expect(rankActions(query, [action])).toEqual([action]);
});
