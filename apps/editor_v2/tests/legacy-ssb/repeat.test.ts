// The legacy-ssb projection, moved out of tests/forms/repeat.test.ts (#432). #40 deletes this file.
import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { compileForm, preflight, type FormQuestion, type FormSchema } from "../helpers/legacy-ssb";
import { expect, test } from "vitest";
import { $getRoot } from "lexical";
import { $legacyDemo as $demo } from "../helpers/legacy-demo";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import {
  $ensureBlockIds,
  $ensureQuestionFields,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import { formNodes } from "../helpers/default-form";
import { DEFAULT_REPEATABLE } from "../../src/forms/model/repetition";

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

const questions = (schema: FormSchema): FormQuestion[] =>
  schema.pages.flatMap((page) => page.blocks.filter((block) => block.type === "question"));

test("preflight checks repeat types, empty pages and bounds in page and question order", () => {
  const editor = newEditor();
  run(editor, $demo);
  const schema = compileForm(editor.getEditorState());
  const road = questions(schema).find((field) => field.fieldId === "which-roads")!;
  road.kind = "date";
  road.behaviours = [{ type: "fieldArray", min: 2, max: 1 }];
  const sound = schema.pages[2]!;
  sound.behaviours![0]!.min = 0;
  sound.blocks = [];
  const check = schema.pages.find((page) => page.pageType === "check-answers")!;
  check.behaviours = [{ type: "repeatable", ...DEFAULT_REPEATABLE }];
  expect(preflight(schema)).toEqual([
    {
      code: "field-array-kind",
      message:
        "Answer more than once is available for Text input, Textarea, Number, Email address, Phone number and Time",
      where: road.id,
    },
    {
      code: "repeat-bounds",
      message: "Start with 1 or more, and allow at least as many as you start with",
      where: road.id,
    },
    {
      code: "repeat-empty",
      message: "A repeating page needs a question for people to answer",
      where: sound.id,
    },
    {
      code: "repeat-bounds",
      message: "Start with 1 or more, and allow at least as many as you start with",
      where: sound.id,
    },
    {
      code: "repeat-page-type",
      message: "Only question pages can repeat",
      where: check.id,
    },
    {
      code: "repeat-empty",
      message: "A repeating page needs a question for people to answer",
      where: check.id,
    },
  ]);
});
