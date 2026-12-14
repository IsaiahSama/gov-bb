import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { expect, test } from "vitest";
import { $createTextNode, $getRoot } from "lexical";
import { $duplicateQuestion } from "../../src/forms/canvas/structure/structure-blocks";
import { fileUploadEntry } from "../../src/forms/fields/file-upload";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import {
  $createFormTitleNode,
  $createQuestionNode,
  $deepCopy,
  $ensureBlockIds,
  $ensureQuestionFields,
  $questionKey,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import {
  $createInputNode,
  $createOptionNode,
  $createWidgetNode,
} from "../../src/forms/canvas/answer-nodes";
import { $setSettings, $settings } from "../../src/forms/canvas/block-state";
import { formNodes } from "../helpers/default-form";
import { $ssbIds } from "../../src/forms/canvas/readable-ids";
import { DEFAULT_FILE_TYPES } from "../../src/forms/fields/file-upload-file-types";
import { acceptedFiles } from "../../src/forms/fields/file-upload-presentation";

const newEditor = () =>
  createEditor({
    nodes: [...formNodes, HeadingNode, LinkNode, MentionNode],
    onError: (e) => {
      throw e;
    },
  });

const $settle = () => {
  $ensureBlockIds($getRoot());
  $shareQuestionSettings($getRoot());
  $ensureQuestionFields($getRoot());
};

const run = (editor: ReturnType<typeof newEditor>, fn: () => void) =>
  editor.update(
    () => {
      fn();
      $settle();
    },
    { discrete: true },
  );

test("new file uploads store the default MIME types and describe their extensions", () => {
  const editor = newEditor();
  run(editor, () => {
    const [title, upload] = [$createQuestionNode(), ...fileUploadEntry.create()];
    expect($settings(upload!).allowedFiles).toEqual(DEFAULT_FILE_TYPES);
    $getRoot().append($createFormTitleNode(), title!, upload!);
  });
  expect(acceptedFiles(DEFAULT_FILE_TYPES)).toBe("Attach a .pdf, .jpg or .png file");
});

test("a duplicate drops its field pin, keeps its messages, and resolves without a clash", () => {
  const editor = newEditor();
  run(editor, () => {
    const title = $createQuestionNode().append($createTextNode("Event name"));

    const input = $setSettings($createInputNode(), {
      fieldId: "event-name",
      required: true,
      errors: { required: "Enter the event name" },
    });

    $getRoot().append($createFormTitleNode(), title, input);
    $settle();
    const key = $questionKey(input);
    $duplicateQuestion(title);
    $settle();
    const copy = $getRoot().getLastChild()!;
    expect($questionKey(input)).toBe(key);
    expect($questionKey(copy)).not.toBe(key);
    expect($settings(copy).fieldId).toBeUndefined();
    expect($settings(copy).errors).toEqual({ required: "Enter the event name" });
    expect($ssbIds().fields.get($questionKey(copy))).toEqual({ id: "event-name-2", pinned: false });
  });
});

test("the shared copy helper drops only SSB pins, including page and option pins", () => {
  const editor = newEditor();
  run(editor, () => {
    const original = $setSettings($createOptionNode(), {
      fieldId: "answer",
      pageId: "details",
      optionValue: "yes",
      required: true,
      errors: { required: "Select an answer about the event" },
    });

    $getRoot().append($createFormTitleNode(), original);
    const copy = $deepCopy(original);
    expect($settings(copy)).toEqual({
      required: true,
      errors: { required: "Select an answer about the event" },
    });
    expect($settings(original).optionValue).toBe("yes");

    const page = $setSettings($createWidgetNode("page-break"), {
      pageId: "details",
      name: "Details",
    });

    expect($settings($deepCopy(page))).toEqual({ name: "Details" });
  });
});

test("adding an option preserves its siblings' pinned values without sharing them", () => {
  const editor = newEditor();
  run(editor, () => {
    const first = $setSettings($createOptionNode(), {
      required: true,
      fieldId: "permission",
      optionValue: "Yes / approved",
    }).append($createTextNode("Yes"));

    const second = $createOptionNode().append($createTextNode("No"));
    $getRoot().append(
      $createFormTitleNode(),
      $createQuestionNode().append($createTextNode("Permission")),
      first,
      second,
    );
    $settle();
    const next = $createOptionNode().append($createTextNode("Maybe"));
    second.insertAfter(next);
    $settle();
    expect($settings(first).optionValue).toBe("Yes / approved");
    expect($settings(second).optionValue).toBeUndefined();
    expect($settings(next).optionValue).toBeUndefined();
    expect($settings(next).fieldId).toBe("permission");
  });
});
