/** @vitest-environment jsdom */
import { isNotFound } from "@tanstack/react-router";
import { act, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { nativeSemanticEqual } from "../../src/forms";
import { demoForm } from "../../src/presets/demo";
import { Route } from "../../src/routes/form-demo";
import { withDefaultMessages } from "../helpers/native-form";

const rect = new DOMRect(0, 0, 600, 40);

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    setTimeout(callback, 0),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(rect);
  // jsdom lays nothing out: every line of text is one box
  Range.prototype.getClientRects = () =>
    Object.assign([rect], { item: (index: number) => (index === 0 ? rect : null) });
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;

const box = () => document.querySelector<HTMLTextAreaElement>("details textarea")!;

const diagnostics = () => document.querySelector('[aria-label="JSON diagnostics"]')!.textContent;

async function paste(value: string) {
  await act(async () => {
    // React tracks the value it set; reset through the prototype so the change is seen
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      box(),
      value,
    );
    box().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("the demo page opens the demo form, and Export gives its definition", async () => {
  // SAFETY: the route's component takes no props
  const Page = Route.options.component as ComponentType;
  const root = createRoot(document.body.appendChild(document.createElement("div")));

  await act(async () => root.render(<Page />));
  await act(async () => button("Export").click());

  // The demo stores no error messages; export words each from its question's label
  expect(nativeSemanticEqual(JSON.parse(box().value), withDefaultMessages(demoForm))).toBe(true);
  expect(diagnostics()).toBe("");

  await paste("{ not a form");
  await act(async () => button("Import").click());
  expect(diagnostics()).toContain("This file is not valid JSON");

  await act(async () => button("Export").click());
  await paste(box().value.replace(demoForm.title, "Apply to play loud music"));
  await act(async () => button("Import").click());
  expect(diagnostics()).toBe("Form imported");
  expect(document.body.textContent).toContain("Apply to play loud music");

  await act(async () => root.unmount());
});

test("only a development build serves the page", () => {
  // SAFETY: the guard reads nothing from what it's given
  const guard = Route.options.beforeLoad as () => void;

  expect(guard).not.toThrow();
  vi.stubEnv("DEV", false);
  expect(() => guard()).toThrow(expect.toSatisfy(isNotFound));
});
