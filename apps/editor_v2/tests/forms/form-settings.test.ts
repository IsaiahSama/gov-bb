import { createEditor } from "../helpers/default-form";
import { LinkNode } from "@lexical/link";
import { HeadingNode } from "@lexical/rich-text";
import { expect, test } from "vitest";
import {
  $createTextNode,
  $getRoot,
  REDO_COMMAND,
  SKIP_DOM_SELECTION_TAG,
  UNDO_COMMAND,
} from "lexical";
import { registerEditorHistory } from "../../src/editor/core/history";
import { $legacyDemo as $demo } from "../helpers/legacy-demo";
import { $formSettings, $setFormSettings } from "../../src/forms/canvas/form-metadata";
import {
  autoFormId,
  CONTACT_EMAIL,
  contactOut,
  EMAIL_PATTERN,
  formSettingsOf,
  type FormSettings,
} from "../../src/forms/model/form-settings";
import { closingWorks } from "../../src/forms/model/closing";
import { MentionNode } from "../../src/forms/mentions/mention-node";
import {
  $createFormTitleNode,
  $ensureBlockIds,
  $ensureQuestionFields,
  $shareQuestionSettings,
} from "../../src/forms/canvas/form-nodes";
import { $createInputNode } from "../../src/forms/canvas/answer-nodes";
import { $setSettings, $settings } from "../../src/forms/canvas/block-state";
import { formNodes } from "../helpers/default-form";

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

const read = (editor: ReturnType<typeof newEditor>) =>
  editor.getEditorState().read(() => $formSettings(), { editor });

test("form IDs follow the title, with a fallback and a prefix for leading numbers", () => {
  expect(autoFormId("Apply for a permit to play loud music")).toBe(
    "apply-for-a-permit-to-play-loud-music",
  );
  expect(autoFormId("")).toBe("form");
  expect(autoFormId("2026 summer camp")).toBe("form-2026-summer-camp");
});

test("form settings readers discard invalid shapes and blank values without trimming kept text", () => {
  expect(
    formSettingsOf({
      formSettings: {
        formId: 3,
        description: "  ",
        visibility: "secret",
        contactDetails: { email: "a@b.bb", address: { line2: "Suite 2" } },
        departmentEmail: { off: "yes", to: "boss@x.bb" },
        applicantEmail: { subject: "Hi" },
      },
    }),
  ).toEqual({ contactDetails: { email: "a@b.bb", address: { line2: "Suite 2" } } });

  for (const value of [null, [], "settings", 3, true])
    expect(formSettingsOf({ formSettings: value })).toEqual({});

  const settings = formSettingsOf({
    formSettings: {
      formId: "permit",
      description: "  A permit application  ",
      visibility: "public",
      closingDateTime: "2026-07-09T23:59:00-04:00",
      contactDetails: {
        title: " Office ",
        telephoneNumber: " 555-0100 ",
        address: {
          line1: " Main Street ",
          line2: "  ",
          city: " Bridgetown ",
          country: " Barbados ",
        },
      },
      applicantEmail: { question: "email-question", subject: " Receipt " },
      departmentEmail: { off: true, to: CONTACT_EMAIL, subject: " Notification " },
    },
  });

  expect(settings.description).toBe("  A permit application  ");
  expect(settings.contactDetails).toEqual({
    title: " Office ",
    telephoneNumber: " 555-0100 ",
    address: { line1: " Main Street ", city: " Bridgetown ", country: " Barbados " },
  });
  expect(settings.applicantEmail).toEqual({ question: "email-question", subject: " Receipt " });
  expect(settings.departmentEmail).toEqual({
    off: true,
    to: CONTACT_EMAIL,
    subject: " Notification ",
  });
  expect(settings).toEqual(JSON.parse(JSON.stringify(settings)));
});

test("contact output trims text, omits blanks and retains missing required address parts", () => {
  expect(
    contactOut({ title: " Permits Office ", email: "", address: { line2: "Suite 2" } }),
  ).toEqual({ title: "Permits Office", address: { line1: "", line2: "Suite 2", city: "" } });
  expect(
    contactOut({
      title: " ",
      telephoneNumber: "",
      email: "\n",
      address: { line1: " ", line2: "", city: " ", country: "" },
    }),
  ).toBeUndefined();
  expect(contactOut()).toBeUndefined();
  expect(
    contactOut({
      title: " Office ",
      telephoneNumber: " 555-0100 ",
      email: " permits@example.gov.bb ",
      address: {
        line1: " Main Street ",
        line2: " Suite 2 ",
        city: " Bridgetown ",
        country: " Barbados ",
      },
    }),
  ).toEqual({
    title: "Office",
    telephoneNumber: "555-0100",
    email: "permits@example.gov.bb",
    address: { line1: "Main Street", line2: "Suite 2", city: "Bridgetown", country: "Barbados" },
  });
});

test("closing dates require a valid timestamp with an explicit time zone", () => {
  const iso = "2026-07-09T23:59:00-04:00";
  expect(closingWorks(iso)).toBe(true);
  expect(closingWorks("2026-07-10T03:59:00Z")).toBe(true);

  for (const value of [
    "next Friday",
    "2026-07-09",
    "2026-07-09T23:59:00",
    "2026-99-99T23:59:00-04:00",
  ])
    expect(closingWorks(value)).toBe(false);
});

test("contact email validation matches SSB's email pattern", () => {
  for (const email of ["info@health.gov.bb", "permits@example.gov.bb"])
    expect(EMAIL_PATTERN.test(email)).toBe(true);

  for (const email of ["info@", "a..b@x.bb", "name@bb"])
    expect(EMAIL_PATTERN.test(email)).toBe(false);
});

test("form ID pins clear back to the title's auto ID and leave no empty settings object", () => {
  const editor = newEditor();
  run(editor, () =>
    $getRoot().append(
      $createFormTitleNode().append($createTextNode("Apply for a permit to play loud music")),
    ),
  );
  run(editor, () => $setFormSettings({ formId: "loud-music-permit" }));
  expect(read(editor).formId).toBe("loud-music-permit");
  run(editor, () => $setFormSettings({ formId: undefined }));
  expect(read(editor).formId).toBeUndefined();
  editor.getEditorState().read(
    () => {
      expect($settings($getRoot().getFirstChild()!).formSettings).toBeUndefined();
    },
    { editor: editor },
  );
});

test("settings patches preserve page settings, replace nested objects and restore department choices", () => {
  const editor = newEditor();
  run(editor, () => {
    $getRoot().append(
      $setSettings($createFormTitleNode(), {
        pageId: "details",
        button: "Next",
        repeatable: { min: 1, max: 5 },
      }),
    );
    $setFormSettings({
      contactDetails: { title: "Office", email: "permits@example.gov.bb" },
      departmentEmail: { to: CONTACT_EMAIL, subject: "Permit" },
    });
    $setFormSettings({ contactDetails: { email: "permits@example.gov.bb" } });
    expect($formSettings().contactDetails).toEqual({ email: "permits@example.gov.bb" });
    $setFormSettings({ departmentEmail: { ...$formSettings().departmentEmail, off: true } });
    expect($formSettings().departmentEmail).toEqual({
      off: true,
      to: CONTACT_EMAIL,
      subject: "Permit",
    });
    $setFormSettings({ departmentEmail: { ...$formSettings().departmentEmail, off: undefined } });
    expect($formSettings().departmentEmail).toEqual({ to: CONTACT_EMAIL, subject: "Permit" });
    expect($settings($getRoot().getFirstChild()!)).toMatchObject({
      pageId: "details",
      button: "Next",
      repeatable: { min: 1, max: 5 },
    });
  });
});

test("settings reads and writes do nothing without a form title", () => {
  const editor = newEditor();
  run(editor, () => {
    $getRoot().append($createInputNode());
    $setFormSettings({ description: "No title" });
    expect($formSettings()).toEqual({});
    expect($settings($getRoot().getFirstChild()!).formSettings).toBeUndefined();
  });
});

test("form settings survive serialized editor state and undo with the editor's normal history", async () => {
  const editor = newEditor();
  run(editor, $demo);
  const before = read(editor);
  const unregister = registerEditorHistory(editor);

  const patch: FormSettings = {
    description: " An edited description ",
    visibility: "public",
    departmentEmail: { to: CONTACT_EMAIL, subject: " Permit application " },
  };

  editor.update(() => $setFormSettings(patch), { tag: SKIP_DOM_SELECTION_TAG, discrete: true });
  const after = read(editor);
  const restored = newEditor();
  restored.setEditorState(
    restored.parseEditorState(JSON.stringify(editor.getEditorState().toJSON())),
  );
  expect(read(restored)).toEqual(after);
  editor.dispatchCommand(UNDO_COMMAND, undefined);
  await Promise.resolve();
  expect(read(editor)).toEqual(before);
  editor.dispatchCommand(REDO_COMMAND, undefined);
  await Promise.resolve();
  expect(read(editor)).toEqual(after);
  unregister();
});
