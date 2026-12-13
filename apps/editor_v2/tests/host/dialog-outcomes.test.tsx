/** @vitest-environment jsdom */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { $getRoot, $isElementNode } from "lexical";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { FormComposer } from "../../src/host/form-composer";
import { FormJsonDialog } from "../../src/host/form-json-dialog";
import { DraftStore } from "../../src/persistence";
import { govbbPageCodec } from "../../src/presets/govbb-page";
import { DraftProvider, SourceEditor } from "../../src/host/source-ui";
import { govbbFormEditor, govbbFormCodec } from "../../src/presets/govbb-form";
import { $refusedBlockName, prepareNativeImport } from "../../src/host/native-form-io";
import { createHeadlessEditor } from "../../src/editor/core/create-editor";
import { $native } from "../../src/forms/formats/native/native-state";
import { closedForm } from "../../src/forms/form-registry/validation";
import { unlistedStatement } from "../../src/forms/formats/native/native-bindings";
import type { AnyFormDefinition } from "../../src/forms/formats/native/schema";
import pension from "../fixtures/forms/v2/pension.json";

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === name);

/** The message in a dialog's body that says what came of acting there, found by its words. */
const outcome = (text: string) =>
  [...document.querySelectorAll('[role="alert"], [role="status"]')].find((message) =>
    message.textContent?.includes(text),
  );

/** Chooses a file in a hidden file input, named by its label, and lets it be read. */
async function choose(label: string, file: File) {
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;

  Object.defineProperty(input, "files", { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {});
}

test("the Markdown dialog shows what came of each action in its body, in its own tone", async () => {
  const store = new DraftStore("---\ntitle: Renew a passport\n---\n\n", govbbPageCodec);

  await act(async () =>
    root.render(
      <DraftProvider store={store}>
        <SourceEditor inline documentLabel="page" fileName="page.md" />
      </DraftProvider>,
    ),
  );

  await act(async () => store.edit(`${store.getSnapshot().source}\nA new line.\n`));
  await act(async () => button("Apply changes")!.click());

  const applied = outcome("Changes applied");

  expect(applied?.getAttribute("role")).toBe("status");
  expect(applied?.className).toContain("bg-green-10");

  const unreadable = new File(["# A page"], "page.md");
  unreadable.text = () => Promise.reject(new Error("The disk went away"));
  await choose("Markdown file to replace from", unreadable);

  const failed = outcome("The file could not be read");

  expect(failed?.getAttribute("role")).toBe("alert");
  expect(failed?.className).toContain("bg-red-10");
  expect(outcome("Changes applied")).toBeUndefined();
});

test("a failed form import looks different from one that worked", async () => {
  const store = new DraftStore(
    readFileSync(resolve("tests/fixtures/forms/demo.canonical.md"), "utf8"),
    govbbFormCodec,
  );

  await act(async () =>
    root.render(
      <FormComposer definition={govbbFormEditor} store={store}>
        <FormJsonDialog />
      </FormComposer>,
    ),
  );
  await act(async () => button("JSON")!.click());

  await choose("Open form JSON file", new File(["{ not a form"], "broken.json"));

  const failed = outcome("Correct its errors before importing it");

  expect(failed?.getAttribute("role")).toBe("alert");
  expect(failed?.className).toContain("bg-red-10");

  await choose("Open form JSON file", new File([JSON.stringify(pension)], "pension.json"));
  expect(outcome("Ready to review and apply")?.className).toContain("bg-blue-10");
  await act(async () => button("Apply import")!.click());

  const imported = outcome("Form imported");

  expect(imported?.getAttribute("role")).toBe("status");
  expect(imported?.className).toContain("bg-green-10");
  expect(outcome("Correct its errors")).toBeUndefined();
});

test("an opened v1 recipe says it was converted, and names the ids that changed (#268)", async () => {
  const store = new DraftStore(
    readFileSync(resolve("tests/fixtures/forms/demo.canonical.md"), "utf8"),
    govbbFormCodec,
  );

  const recipe = readFileSync(
    resolve(
      "../api/src/forms/form-definitions/recipes/request-an-environmental-health-officer.json",
    ),
    "utf8",
  );

  await act(async () =>
    root.render(
      <FormComposer definition={govbbFormEditor} store={store}>
        <FormJsonDialog />
      </FormComposer>,
    ),
  );
  await act(async () => button("JSON")!.click());
  await choose("Open form JSON file", new File([recipe], "recipe.json"));

  expect(outcome("Ready to review and apply")).toBeDefined();

  const notice = outcome("Converted from a v1 recipe")?.textContent;

  expect(notice).toContain("Apply it to edit it here.");
  expect(notice).toContain(
    "Question operating-restaurant on page operating-restaurant is now operating-restaurant-question",
  );

  // Converted, but the canvas can't hold it: the applicant's receipt goes to a text question
  await choose(
    "Open form JSON file",
    new File(
      [recipe.replace('"applicant-details.email"', '"event-details.event-name"')],
      "recipe.json",
    ),
  );

  expect(outcome("Converted from a v1 recipe")?.textContent).toContain(
    "The canvas can't open the converted form yet.",
  );
});

/** Texts longer than a refusal shows, by block id. */
const excerpts = {
  "one-word": "x".repeat(50),
  "forty-then-more": "Bring the papers you got from the office more",
  "short-first-word": `I ${"x".repeat(50)}`,
};

/** A form whose download refuses `intro`: it sits among the tick's statements, but isn't one. */
function refusedIntro(content: string) {
  const form: AnyFormDefinition = {
    schemaVersion: 2,
    id: "held",
    title: "Held",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: [
      {
        id: "details",
        role: "questions",
        title: "Details",
        elements: [
          { id: "ok-statements", type: "content", kind: "paragraph", content: "I confirm that:" },
          { id: "intro", type: "content", kind: "paragraph", content },
          {
            id: "ok",
            type: "question",
            kind: "choice",
            label: "Confirmation",
            config: { selection: "multiple", presentation: "checkboxes" },
            options: [{ id: "yes", label: "I confirm", value: "yes" }],
          },
          // Below the tick, so not refused
          {
            id: "bring",
            type: "content",
            kind: "list",
            content: "Bring:",
            config: { items: [{ id: "photo", content: "A photo" }] },
          },
          // It has no introduction
          {
            id: "steps",
            type: "content",
            kind: "list",
            content: "",
            config: { items: [{ id: "passport", content: "Your passport" }] },
          },
          ...Object.entries(excerpts).map(([id, content]) => ({
            id,
            type: "content" as const,
            kind: "paragraph" as const,
            content,
          })),
        ],
      },
    ],
  };

  const pending = prepareNativeImport(
    JSON.stringify(closedForm(form)),
    govbbFormEditor,
    govbbFormCodec,
  );

  return new DraftStore(govbbFormCodec.encode(pending.prepared!.state), govbbFormCodec);
}

test.each([
  [
    "by its first words",
    "Read these carefully before you go onwards to the next page",
    "“Read these carefully before you go…”",
  ],
  ["by its kind when it has no words", "", "Text"],
])(
  "a refused download names its block on the canvas %s, not its place in the JSON (#374)",
  async (_, content, name) => {
    await act(async () =>
      root.render(
        <FormComposer definition={govbbFormEditor} store={refusedIntro(content)}>
          <FormJsonDialog />
        </FormComposer>,
      ),
    );
    await act(async () => button("JSON")!.click());
    await act(async () => button("Download JSON")!.click());

    const refusals = document.querySelectorAll('ul[aria-label="JSON diagnostics"] > li');

    expect([...refusals].map((item) => item.textContent)).toEqual([
      `${name}: ${unlistedStatement("paragraph")}`,
    ]);
  },
);

test("a refusal finds its question, page or list by its label, title or first line (#374)", () => {
  const editor = createHeadlessEditor(govbbFormEditor, refusedIntro("").initial.state);

  const named = (blockId: string) =>
    editor.getEditorState().read(
      () =>
        $refusedBlockName({
          code: "native-binding",
          severity: "error",
          message: "",
          path: [],
          blockId,
        }),
      { editor },
    );

  try {
    // The form's title block also carries the first page's id, and a list's empty introduction the list's
    expect(["ok", "details", "ok-statements", "steps"].map(named)).toEqual([
      "“Confirmation”",
      "“Details”",
      "“I confirm that:”",
      "“Your passport”",
    ]);

    // Cut at the last whole word in 40 characters, or at 40 when that would leave too little
    expect(Object.keys(excerpts).map(named)).toEqual([
      `“${"x".repeat(40)}…”`,
      "“Bring the papers you got from the office…”",
      `“I ${"x".repeat(38)}…”`,
    ]);

    editor.update(
      () => {
        const title = $getRoot()
          .getChildren()
          .find((node) => $native(node).owner === "details");

        if ($isElementNode(title)) title.clear();
      },
      { discrete: true },
    );
    expect(named("details")).toBe("Page title");
  } finally {
    editor.dispose();
  }
});
