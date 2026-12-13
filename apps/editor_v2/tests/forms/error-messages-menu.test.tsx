/** @vitest-environment jsdom */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Menu } from "../../src/ui/menu";
import { ErrorMessages, SsbField } from "../../src/forms/canvas/settings-controls";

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

const message = (pinned: boolean, onChange = vi.fn()) =>
  act(async () =>
    root.render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Error messages</Menu.Trigger>
        <Menu.Content aria-label="Error messages">
          <SsbField
            label="Required"
            value={pinned ? "Tell us your name" : "Enter your name"}
            pinned={pinned}
            onChange={onChange}
            hasDefault
          />
        </Menu.Content>
      </Menu.Root>,
    ),
  );

const field = () => document.querySelector<HTMLInputElement>("input")!;

const reset = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (item) => item.textContent === "Reset to default",
  );

test("a message nobody wrote is labelled Default, with nothing to reset", async () => {
  await message(false);

  expect(document.querySelector(`label[for="${field().id}"]`)?.textContent).toBe("RequiredDefault");
  expect(field().value).toBe("Enter your name");
  expect(reset()).toBeUndefined();
});

test("the author's message is labelled Custom, and Reset to default clears it", async () => {
  const onChange = vi.fn();
  await message(true, onChange);

  expect(document.querySelector(`label[for="${field().id}"]`)?.textContent).toBe("RequiredCustom");
  await act(async () => reset()!.click());

  expect(onChange).toHaveBeenCalledWith(undefined);
});

test("a rich-text message is shown fixed, so typing can't drop the answer it shows, and can be reset (#272)", async () => {
  const onChange = vi.fn();
  await act(async () =>
    root.render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Settings</Menu.Trigger>
        <Menu.Content aria-label="Settings">
          <ErrorMessages
            errors={[
              {
                native: true,
                rule: "gt",
                label: "Minimum value",
                message: "Must be greater than {start-year}",
                default: "End year must be more than the lowest number allowed",
                pinned: true,
                fixed: true,
              },
            ]}
            onChange={onChange}
          />
        </Menu.Content>
      </Menu.Root>,
    ),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.startsWith("Error messages"))!
      .click(),
  );

  expect(field().value).toBe("Must be greater than {start-year}");
  expect(field().readOnly).toBe(true);
  await act(async () => reset()!.click());
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ rule: "gt" }), undefined);
});

test("a kept empty message says why it is empty, as the field's description (#346)", async () => {
  await act(async () =>
    root.render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Settings</Menu.Trigger>
        <Menu.Content aria-label="Settings">
          <ErrorMessages
            errors={[
              {
                native: true,
                rule: "pattern",
                label: "Format",
                message: "",
                default: "Enter first choice location in the correct format",
                pinned: true,
                note: "Empty, as the opened file has it",
              },
            ]}
            onChange={vi.fn()}
          />
        </Menu.Content>
      </Menu.Root>,
    ),
  );
  await act(async () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((item) => item.textContent?.startsWith("Error messages"))!
      .click(),
  );

  expect(field().value).toBe("");
  expect(field().readOnly).toBe(false);
  expect(document.getElementById(field().getAttribute("aria-describedby")!)?.textContent).toBe(
    "Empty, as the opened file has it",
  );
});

test("a field's error and its description are both read with it (#346)", async () => {
  await act(async () =>
    root.render(
      <Menu.Root defaultOpen>
        <Menu.Trigger>Error messages</Menu.Trigger>
        <Menu.Content aria-label="Error messages">
          <SsbField
            label="Format"
            value="Enter an answer"
            pinned
            onChange={vi.fn()}
            validate={() => "Say what the format is"}
            description="Empty, as the opened file has it"
            hasDefault
          />
        </Menu.Content>
      </Menu.Root>,
    ),
  );

  expect(
    field()
      .getAttribute("aria-describedby")!
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent),
  ).toEqual(["Say what the format is", "Empty, as the opened file has it"]);
});
