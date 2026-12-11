/** @vitest-environment jsdom */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { NativeRichTextEditor } from "../../src/forms/conditional-logic/logic-native-controls";
import type { NativeTargets } from "../../src/forms/conditional-logic/logic-native-authoring";
import type { RichText } from "../../src/forms/formats/native/schema/types";

/*
 * A rule's rich text (setLabel, setHint, setTitle) edits a link to the landing site as the canvas does: as its path
 * from the site's root (#273).
 */

let host: HTMLDivElement;

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const targets: NativeTargets = { questions: [], calculated: [], pages: [], visibility: [] };

const render = (value: RichText, onChange: (value: RichText) => void) =>
  act(async () =>
    root.render(
      <NativeRichTextEditor label="Label" value={value} targets={targets} onChange={onChange} />,
    ),
  );

const address = () => host.querySelector<HTMLInputElement>('input[aria-label="Link URL"]')!;

/** Types into the field as a person would, so React sees the change. */
const type = (input: HTMLInputElement, text: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a landing-site link shows its path, and typing an address or a path writes the matching link (#273)", async () => {
  const onChange = vi.fn();

  await render(
    [{ link: { context: "landingUrl", path: "/business-trade" }, content: "Business" }],
    onChange,
  );
  expect(address().value).toBe("/business-trade");

  await type(address(), "https://www.gov.bb");
  expect(onChange).toHaveBeenLastCalledWith([{ link: "https://www.gov.bb", content: "Business" }]);

  await type(address(), "/help");
  expect(onChange).toHaveBeenLastCalledWith([
    { link: { context: "landingUrl", path: "/help" }, content: "Business" },
  ]);
});

/** The editor as a rule holds it: each change comes back as its value. */
function Stateful({ initial, onChange }: { initial: RichText; onChange: (v: RichText) => void }) {
  const [value, setValue] = useState(initial);

  return (
    <NativeRichTextEditor
      label="Label"
      value={value}
      targets={targets}
      onChange={(next) => {
        setValue(next);
        onChange(next);
      }}
    />
  );
}

test("a path typed with a trailing space is a landing-site link once the field is left (#273)", async () => {
  const onChange = vi.fn();

  await act(async () =>
    root.render(
      <Stateful
        initial={[{ link: "https://www.gov.bb", content: "Business" }]}
        onChange={onChange}
      />,
    ),
  );
  await type(address(), "/help ");
  await act(async () => {
    address().dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  expect(onChange).toHaveBeenLastCalledWith([
    { link: { context: "landingUrl", path: "/help" }, content: "Business" },
  ]);
});
