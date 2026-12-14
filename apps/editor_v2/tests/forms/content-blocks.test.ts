import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { expect, test } from "vitest";
import {
  $createParagraphNode,
  $createTextNode,
  $isElementNode,
  $getRoot,
  $getSelection,
  $getState,
  $isParagraphNode,
  $isRangeSelection,
  type ElementNode,
  type LexicalNode,
} from "lexical";
import { $enter } from "../../src/forms/canvas/structure/structure-editing";
import { $registryBlocks as $govbbField } from "../../src/forms/canvas/form-registry-module";
import { $insertBlocks } from "../../src/forms/canvas/form-insertion";
import { $insertionGroups } from "../helpers/insertion";
import { $executeAction } from "../../src/editor/core/actions";
import { govbbFormEditor } from "../../src/presets/govbb-form";
import { $describe } from "../../src/forms/canvas/form-gutter";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import {
  $nestPaths,
  $normalizeDepths,
  $sectionKind,
  $statementLines,
} from "../../src/forms/canvas/nesting";
import {
  $blockId,
  $depth,
  $setDepth,
  $setSettings,
  $settings,
} from "../../src/forms/canvas/block-state";
import {
  $blockGroup,
  $blockKind,
  $canBeConfirmationPage,
  $createFormTitleNode,
  $createQuestionNode,
  $deepCopy,
  $ensureBlockIds,
  $ensureQuestionFields,
  $formBlocks,
  $isFoldedAway,
  $isInput,
  $isQuestionNode,
  $normalizePages,
  $shareQuestionSettings,
  $turnInto,
} from "../../src/forms/canvas/form-nodes";
import { $toText } from "../../src/forms/content/content-editing";
import {
  $createBulletNode,
  $createListLine,
  $createNumberNode,
  $isListLine,
  listIndexState,
} from "../../src/forms/content/list-nodes";
import {
  $createInputNode,
  $createOptionNode,
  $createWidgetNode,
  $isOptionNode,
} from "../../src/forms/canvas/answer-nodes";
import { $createInsetNode, $createWarningNode } from "../../src/forms/content/callout-nodes";
import { $createShowHideNode, $toggleShowHide } from "../../src/forms/content/details-node";
import { formNodes } from "../helpers/default-form";
import { $ssbIds } from "../../src/forms/canvas/readable-ids";
import { $pagePreview } from "../../src/forms/form-pages/form-page-queries";
import { $native } from "../../src/forms/formats/native/native-state";

const newEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (e) => {
      throw e;
    },
  });

const $settle = () => {
  $normalizeDepths($getRoot());
  $shareQuestionSettings($getRoot());
  $ensureBlockIds($getRoot());
  $ensureQuestionFields($getRoot());
  $normalizePages($getRoot());
};

const run = (editor: ReturnType<typeof newEditor>, fn: () => void) =>
  editor.update(
    () => {
      fn();
      $settle();
    },
    { discrete: true },
  );

const $text = <T extends ElementNode>(node: T, text: string) => node.append($createTextNode(text));

const $top = <T extends LexicalNode>(node: T) => $setDepth(node, 0);

test("a line turned into a list, as Markdown's “- ” and “1. ” turn it, keeps its depth", () => {
  const editor = newEditor();
  run(editor, () => {
    const section = $createShowHideNode();
    const line = $setDepth($createParagraphNode(), 1);
    $getRoot().append($createFormTitleNode(), section, line);
    line.select();
    govbbFormEditor.turnInto!.$turnInto("BULLETED_LIST");
    expect($getRoot().getLastChild()!.getType()).toBe("bullet");
    govbbFormEditor.turnInto!.$turnInto("NUMBERED_LIST");
    expect($getRoot().getLastChild()!.getType()).toBe("number");
    expect($depth($getRoot().getLastChild()!)).toBe(1);
  });
});

test("insertion completes an existing title and hint without introducing another question", () => {
  const editor = newEditor();
  run(editor, () => {
    const title = $text($createQuestionNode(), "Contact email");
    const hint = $text($createParagraphNode(), "Use an address you check regularly");
    const line = $createParagraphNode();
    $getRoot().append($createFormTitleNode(), title, hint, line);
    const contextual = $insertionGroups(line);
    expect(contextual[0]![0]).toBe("Answer inputs");
    expect(
      $executeAction(
        editor,
        govbbFormEditor,
        contextual[0]![1].find((entry) => entry.id === "INPUT_EMAIL")!.id,
        { targetKey: line.getKey() },
      ).executed,
    ).toBe(true);
    expect($insertionGroups(title)[0]![0]).toBe("Questions");
    expect($insertionGroups(hint)[0]![0]).toBe("Questions");
  });
  editor.read(() => {
    const inputs = $formBlocks().filter($isInput);
    expect(inputs).toHaveLength(1);
    expect($blockKind(inputs[0]!)).toBe("email");
    const [title, hint, answer] = $blockGroup(inputs[0]!);
    expect($isQuestionNode(title) && title.getTextContent()).toBe("Contact email");
    expect(hint!.getTextContent()).toBe("Use an address you check regularly");
    expect(answer).toBe(inputs[0]);
  });
});

test("contextual inputs do not cross a page, existing answer or nesting boundary", () => {
  const editor = newEditor();
  run(editor, () => {
    const title = $createQuestionNode();
    const line = $createParagraphNode();
    $getRoot().append($createFormTitleNode(), title, line);

    const menu = (target: typeof line | null) =>
      $insertionGroups(target).map(([name, entries]) => [name, entries.map((entry) => entry.id)]);

    const wholeQuestions = menu(null);
    expect($insertionGroups(line)[0]![0]).toBe("Answer inputs");
    $setDepth(line, 1);
    expect(menu(line)).toEqual(wholeQuestions);
    $setDepth(line, 0);
    const answer = title.insertAfter($createInputNode());
    expect(menu(line)).toEqual(wholeQuestions);
    answer.remove();
    expect($insertionGroups(line)[0]![0]).toBe("Answer inputs");
    line.insertBefore($createWidgetNode("page-break"));
    expect(menu(line)).toEqual(wholeQuestions);
  });
});

test("Enter carries on a list, leaves an empty item, and opens an item above its start", () => {
  for (const kind of ["bullet", "number"] as const) {
    const editor = newEditor();
    run(editor, () => {
      const line = $text($setDepth($createListLine(kind), 1), "An item");
      $getRoot().append($createFormTitleNode(), $createShowHideNode(), line);
      const next = line.insertNewAfter(line.selectEnd());
      expect(next.getType()).toBe(kind);
      expect($depth(next)).toBe(1);
      next.selectStart();
      expect($enter()).toBe(true);
      expect($isParagraphNode(line.getNextSibling())).toBe(true);
      expect($depth(line.getNextSibling()!)).toBe(1);
      line.selectStart();
      expect($enter()).toBe(true);
      expect(line.getPreviousSibling()!.getType()).toBe(kind);
      expect($depth(line.getPreviousSibling()!)).toBe(1);
    });
  }
});

test("numbered items count their run and restart after text", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $createNumberNode(),
      $createNumberNode(),
      $createNumberNode(),
      $createParagraphNode(),
      $createNumberNode(),
    ),
  );
  editor.getEditorState().read(
    () => {
      expect(
        $getRoot()
          .getChildren()
          .filter($isListLine)
          .map((line) => $getState(line, listIndexState) + 1),
      ).toEqual([1, 2, 3, 1]);
    },
    { editor: editor },
  );
});

test("back to text keeps content, depth and Hide but drops block settings", () => {
  for (const $make of [$createBulletNode, $createInsetNode, $createShowHideNode]) {
    const editor = newEditor();
    run(editor, () => {
      const block = $setSettings($text($setDepth($make(), 1), "Keep this text"), {
        hidden: true,
        fieldId: "drop-this-pin",
        folded: true,
      });

      $getRoot().append($createFormTitleNode(), $createShowHideNode(), block);
      const line = $toText(block);
      expect($isParagraphNode(line)).toBe(true);
      expect(line.getTextContent()).toBe("Keep this text");
      expect($depth(line)).toBe(1);
      expect($settings(line)).toEqual({ hidden: true });
      const selection = $getSelection();
      expect($isRangeSelection(selection) && selection.anchor.offset).toBe(0);
    });
  }
});

test("Confirmation pages accept lists, but neither warnings nor numeric inputs", () => {
  for (const [$make, allowed] of [
    [$createNumberNode, true],
    [$createWarningNode, false],
    [() => $createInputNode("number"), false],
  ] as const) {
    const editor = newEditor();
    run(editor, () => {
      const page = $setSettings($createWidgetNode("page-break"), { confirmation: true });
      $getRoot().append($createFormTitleNode(), page, $make());
      expect($canBeConfirmationPage(page)).toBe(allowed);
    });
  }
});

test("a list inside a content disclosure sits under its details section at depth 1", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode(),
      $text($createShowHideNode(), "Documents"),
      $text($setDepth($createNumberNode(), 1), "Bring your ID."),
    ),
  );
  editor.read(() => {
    const [, section, list] = $formBlocks();
    expect($sectionKind(section!)).toBe("details");
    expect(section!.getTextContent()).toBe("Documents");
    expect(list!.getType()).toBe("number");
    expect($depth(list!)).toBe(1);
    expect($nestPaths().get(list!.getKey())).toEqual([section]);
  });
});

test("show/hide and callout IDs use summaries, four words and shared field uniqueness", () => {
  const editor = newEditor();
  run(editor, () => {
    const passport = $text($createShowHideNode(), "Use passport number instead");
    const warning = $text($createWarningNode(), "Apply at least 14 days before the event");
    const note = $text($createInsetNode(), "Keep your documents safe for later");
    const question = $text($createQuestionNode(), "What is a parish?");
    const answer = $createInputNode();
    const matching = $text($createShowHideNode(), "What is a parish?");

    const pinned = $setSettings($text($createInsetNode(), "My note"), {
      fieldId: "my-pinned-note",
    });

    $getRoot().append(
      $createFormTitleNode(),
      passport,
      warning,
      note,
      question,
      answer,
      matching,
      pinned,
    );
    $settle();
    const ids = $ssbIds();
    expect(ids.fields.get($blockId(passport))!.id).toBe("use-passport-number-instead");
    expect(ids.fields.get($blockId(warning))!.id).toBe("apply-at-least-14-warning");
    expect(ids.fields.get($blockId(note))!.id).toBe("keep-your-documents-safe-note");
    expect(ids.fields.get($blockId(matching))!.id).toBe("what-is-a-parish-2");
    expect(ids.fields.get($blockId(pinned))).toMatchObject({ id: "my-pinned-note", pinned: true });
    expect($settings($deepCopy(pinned)).fieldId).toBeUndefined();
  });
});

test("a disclosure's contents decide whether it is content details or a show-hide field", () => {
  for (const [$make, ssb] of [
    [$createParagraphNode, "details"],
    [$createBulletNode, "details"],
    [$createQuestionNode, "show-hide"],
    [$createInsetNode, "show-hide"],
    [() => $createInputNode("number"), "show-hide"],
  ] as const) {
    const editor = newEditor();
    run(editor, () =>
      $getRoot().append(
        $createFormTitleNode(),
        $text($createShowHideNode(), "More help"),
        $setDepth($make(), 1),
      ),
    );
    expect(editor.read(() => $sectionKind($formBlocks()[1]!))).toBe(ssb);
  }
});

test("a declaration's list joins its checkbox statement and its preview accepts it", () => {
  for (const kind of ["bullet", "number"] as const) {
    const editor = newEditor();
    run(editor, () => {
      const page = $setSettings($createWidgetNode("page-break"), { pageType: "declaration" });
      $getRoot().append(
        $createFormTitleNode(),
        page,
        $text($createQuestionNode(), "Declaration"),
        $setSettings($text($createOptionNode(), "I confirm that:"), { required: true }),
        $text($createListLine(kind), "one"),
        $text($createListLine(kind), "two"),
      );
      $settle();
      expect($pagePreview(page).warnings).toEqual([]);
    });
    editor.read(() => {
      const option = $formBlocks().find($isOptionNode)!;
      const lines = $statementLines($blockGroup(option));
      expect(lines.map((line) => [line.getType(), line.getTextContent()])).toEqual([
        [kind, "one"],
        [kind, "two"],
      ]);
    });
  }
});

test("Address with country places Parish and Postcode after Barbados and owns their native visibility rule", () => {
  const editor = newEditor();
  run(editor, () => {
    const line = $createParagraphNode();
    $getRoot().append($setSettings($createFormTitleNode(), { logicVersion: 2 }), line);
    $insertBlocks($govbbField("GOVBB_ADDRESS_COUNTRY"), line);
    $settle();
    const all = $getRoot().getChildren();

    const barbados = all.find(
      (node) => $isOptionNode(node) && node.getTextContent() === "Barbados",
    )!;

    const next = all.slice(all.indexOf(barbados) + 1);
    const parish = next.find((node) => node.getTextContent() === "Parish")!;
    const postcode = next.find((node) => node.getTextContent() === "Postcode")!;
    expect(next[0]!.is(parish)).toBe(true);
    expect($depth(parish)).toBe(1);
    expect($depth(postcode)).toBe(1);
    expect($isFoldedAway(parish)).toBe(true);
    expect($isFoldedAway(postcode)).toBe(true);
  });
  editor.getEditorState().read(() => {
    const native = $getRoot().getChildren().map($native);
    const country = native.find((value) => value.question?.id === "country")!.question!;

    const barbados = native.find(
      (value) => value.question?.id === country.id && value.option?.value === "barbados",
    )!.option!;

    const targets = ["parish", "postcode"].map(
      (id) => native.find((value) => value.question?.id === id)!.question!,
    );

    expect(targets.every((question) => question.visible === false)).toBe(true);
    expect(native.filter((value) => value.logic).map((value) => value.logic!.rules)).toEqual([
      [
        expect.objectContaining({
          when: { op: "selected", question: country.id, option: barbados.id },
          actions: [
            { type: "setVisible", targets: targets.map((question) => question.id), value: true },
          ],
        }),
      ],
    ]);
  });
});

test("the menu offers follow-ups and names their host, except on the declaration page", () => {
  const editor = newEditor();
  run(editor, () => {
    const yes = $text($createOptionNode("multiple-choice"), "Yes");
    const followUp = $text($setDepth($createParagraphNode(), 1), "Follow-up");

    const declaration = $top(
      $setSettings($createWidgetNode("page-break"), { pageType: "declaration" }),
    );

    const confirm = $createOptionNode();
    $getRoot().append(
      $createFormTitleNode(),
      $createQuestionNode(),
      yes,
      followUp,
      declaration,
      $createQuestionNode(),
      confirm,
    );
    $settle();
    expect($describe(yes.getKey())!.menu.followUp).toBe(true);
    expect($describe(followUp.getKey())!.menu.nested).toEqual({ host: "Yes" });
    expect($describe(confirm.getKey())!.menu.followUp).toBeFalsy();
  });
});

test("show/hide Enter opens its content and folding moves its caret back to the summary", () => {
  const editor = newEditor();
  run(editor, () => {
    const summary = $setSettings($text($createShowHideNode(), "More help"), { folded: true });
    $getRoot().append($createFormTitleNode(), summary);
    const line = summary.insertNewAfter(summary.selectEnd());
    expect($depth(line)).toBe(1);
    expect($settings(summary).folded).toBeUndefined();
    line.selectStart();
    $toggleShowHide(summary);
    const selection = $getSelection();
    expect(
      $isRangeSelection(selection) && selection.anchor.getNode().getTopLevelElement()!.is(summary),
    ).toBe(true);
    expect($isFoldedAway(line)).toBe(true);
  });
});

test("turning rich text into a show/hide clears its formats", () => {
  const editor = newEditor();
  run(editor, () => {
    const line = $createParagraphNode().append($createTextNode("Summary").toggleFormat("bold"));
    $getRoot().append($createFormTitleNode(), line);
    $turnInto(line, "show-hide");
    const summary = $getRoot().getLastChild();

    if (!$isElementNode(summary)) throw Error("Expected summary element");
    expect(summary.getAllTextNodes()[0]!.getFormat()).toBe(0);
  });
});

test("numbered lists and number inputs keep separate menu settings and icons", () => {
  const editor = newEditor();
  run(editor, () => {
    const item = $createNumberNode();
    const input = $createInputNode("number");
    $getRoot().append($createFormTitleNode(), item, $createQuestionNode(), input);
    $settle();
    expect($blockKind(item)).toBe("number");
    expect($blockKind(input)).toBe("number");
    expect($describe(item.getKey())!.menu.header).toBeUndefined();
    expect($describe(item.getKey())!.menu.fieldArray).toBeUndefined();
    expect(
      $describe(item.getKey())!.menu.turnInto!.options.map(([kind, label]) => [kind, label]),
    ).toContainEqual(["number", "Numbered list"]);
    expect($describe(input.getKey())!.menu.header).toBeDefined();
    expect($describe(input.getKey())!.menu.fieldArray).toBeDefined();
    expect($describe(input.getKey())!.menu.turnInto).toBeUndefined();
    expect(
      govbbFormEditor.actions.filter(({ id }) =>
        ["BULLETED_LIST", "NUMBERED_LIST", "SHOW_HIDE", "INSET_TEXT", "WARNING_TEXT"].includes(id),
      ),
    ).toHaveLength(5);
  });
});
