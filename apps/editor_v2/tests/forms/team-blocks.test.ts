import { expect, test } from "vitest";
import { $createTextNode, $getRoot } from "lexical";
import { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { $registryBlocks as $govbbField } from "../../src/forms/canvas/form-registry-module";
import { $isInput, $isQuestionNode, $updateSettings } from "../../src/forms/canvas/form-nodes";
import {
  nativeRegistryEditor,
  nativeRegistryForm,
  reloadNativeRegistryEditor,
} from "../helpers/native-registry-editor";

/*
 * A registry component inserts as a ref to it, not a copy (#28). An edit in the canvas is an override on that ref, so
 * the registry stays the source of everything the form doesn't change.
 */

const component = REGISTRY_COMPONENTS_V2["components/national-id-number"]!;

/** The form's elements, each ref as written. */
const elements = (editor: ReturnType<typeof nativeRegistryEditor>) =>
  nativeRegistryForm(editor).steps.flatMap(({ elements }) => elements);

test("inserting a component twice writes two refs with distinct readable ids, and an edit writes only overrides", () => {
  const original = structuredClone(component);
  const form = nativeRegistryEditor();

  try {
    form.update(
      () => {
        const first = $govbbField("components/national-id-number");
        $getRoot().append(...first);
        $getRoot().append(...$govbbField("components/national-id-number"));
        first.find($isQuestionNode)!.clear().append($createTextNode("Membership number"));
        $updateSettings(first.find($isInput)!, { width: "long" });
      },
      { discrete: true },
    );
    const loaded = reloadNativeRegistryEditor(form);

    try {
      const [first, second] = elements(loaded);

      // The first keeps the default id, so the ref leaves it out; the second takes the next suffix (#41)
      expect(first).toEqual({
        type: "question",
        ref: "components/national-id-number",
        overrides: { label: "Membership number", config: { width: "long" } },
      });
      expect(second).toEqual({
        type: "question",
        ref: "components/national-id-number",
        id: "national-id-number-2",
      });
      expect(component).toEqual(original);
    } finally {
      loaded.dispose();
    }
  } finally {
    form.dispose();
  }
});

test("a registry change shows in a form that places the component, except where it overrides", () => {
  const form = nativeRegistryEditor();

  try {
    form.update(
      () => {
        const first = $govbbField("components/national-id-number");
        $getRoot().append(...first);
        $getRoot().append(...$govbbField("components/national-id-number"));
        first.find($isQuestionNode)!.clear().append($createTextNode("Membership number"));
      },
      { discrete: true },
    );
    // SAFETY: the form places only the two refs inserted above.
    const [first, second] = elements(form) as v2.ComponentRef[];

    // The API and the canvas both resolve a ref against the registry they are built with
    const changed: v2.Component = { ...component, label: "National ID" };

    expect(v2.applyOverrides(changed, second!)).toMatchObject({
      id: "national-id-number-2",
      label: "National ID",
    });
    expect(v2.applyOverrides(changed, first!)).toMatchObject({
      id: "national-id-number",
      label: "Membership number",
    });
  } finally {
    form.dispose();
  }
});

test("removing an inherited rule writes null for its id and leaves the registry alone", () => {
  const form = nativeRegistryEditor();

  try {
    form.update(
      () => {
        const blocks = $govbbField("components/national-id-number");
        $getRoot().append(...blocks);
        $updateSettings(blocks.find($isInput)!, { pattern: undefined });
      },
      { discrete: true },
    );
    const loaded = reloadNativeRegistryEditor(form);

    try {
      expect(elements(loaded)).toEqual([
        {
          type: "question",
          ref: "components/national-id-number",
          overrides: { validation: { pattern: null } },
        },
      ]);
      expect("validation" in component && component.validation).toContainEqual(
        expect.objectContaining({ id: "pattern" }),
      );
    } finally {
      loaded.dispose();
    }
  } finally {
    form.dispose();
  }
});
