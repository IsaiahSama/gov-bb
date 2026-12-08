/** @vitest-environment jsdom */
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useSidebar } from "../../src/ui/sidebar";
import { AppNav } from "../../src/workspace/app-nav";
import { TourProvider, useTour } from "../../src/workspace/tour";

const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory({ initialEntries: ["/services"] }),
});

let host: HTMLDivElement;

let root: Root;

// Whether the window is wide enough for the column beside the page
let wide = true;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  wide = true;
  vi.unstubAllGlobals();
});

const finished = vi.fn();

afterEach(() => finished.mockReset());

// Starts the tour from outside the sidebar, as the first sign-in will
function StartTour() {
  return (
    <button type="button" onClick={useTour().startTour}>
      Start tour
    </button>
  );
}

function Workspace({ rail = false, people = false }: { rail?: boolean; people?: boolean }) {
  const sidebar = useSidebar();

  return (
    <>
      <button type="button" onClick={() => sidebar.setOpen(true)}>
        Open menu
      </button>
      <StartTour />
      <AppNav sidebar={sidebar} rail={rail} servicesSearch={{}} people={people} />
    </>
  );
}

const render = (props: { rail?: boolean; people?: boolean } = {}) =>
  act(async () =>
    root.render(
      <RouterContextProvider router={router}>
        <TourProvider onFinish={finished}>
          <Workspace {...props} />
        </TourProvider>
      </RouterContextProvider>,
    ),
  );

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;

const help = () => document.querySelector<HTMLButtonElement>('[data-tour="help"]')!;

const click = (name: string) => act(async () => button(name).click());

// The tour's step: the one dialog that isn't the drawer
const step = () =>
  [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find(
    (dialog) => !dialog.querySelector("nav"),
  );

// What a screen reader reads as the step's name: its title, then its place
const stepName = () =>
  step()
    ?.getAttribute("aria-labelledby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(", ");

const startFromHelp = async () => {
  await act(async () => help().click());
  await vi.waitFor(() => expect(step()).toBeDefined());
};

const walk = async () => {
  const names = [stepName()];

  while (button("Next")) {
    await click("Next");
    names.push(stepName());
  }

  return names;
};

test("Help is the last item, at the foot of the column, and plays the tour", async () => {
  await render();

  const nav = document.querySelector('nav[aria-label="Menu"]')!;

  expect(nav.lastElementChild?.contains(help())).toBe(true);
  expect(nav.lastElementChild?.className).toContain("sticky bottom-0");
  expect(help().textContent).toBe("Help");

  await startFromHelp();
  expect(stepName()).toBe("Services, Step 1 of 6");
});

test("in a rail, Help is its icon, still named Help", async () => {
  await render({ rail: true });

  expect(help().querySelector("svg")).not.toBeNull();
  expect(help().querySelector(".sr-only")?.textContent).toBe("Help");
});

test("on a narrow screen, Help is at the foot of the drawer and keeps it open for the tour", async () => {
  wide = false;
  await render();
  await click("Open menu");

  const drawer = document.querySelector('[role="dialog"]')!;

  expect(drawer.querySelector("nav")?.lastElementChild?.contains(help())).toBe(true);
  await startFromHelp();
  expect(help().isConnected).toBe(true);
  expect(stepName()).toBe("Services, Step 1 of 6");
});

test("the steps run in order, and a step whose part isn't on the page is left out of them and the count", async () => {
  await render();
  await startFromHelp();

  expect(await walk()).toEqual([
    "Services, Step 1 of 6",
    "Site pages, Step 2 of 6",
    "Review queue, Step 3 of 6",
    "Categories, Step 4 of 6",
    "Collections, Step 5 of 6",
    "Help, Step 6 of 6",
  ]);
  expect(step()?.textContent).toContain("Open the tour again from here.");
});

test("someone who can see People has its step too", async () => {
  await render({ people: true });
  await startFromHelp();

  expect(await walk()).toContain("People, Step 6 of 7");
  expect(stepName()).toBe("Help, Step 7 of 7");
});

test("each step takes the focus, and Back returns to the one before", async () => {
  await render();
  await startFromHelp();

  await vi.waitFor(() => expect(document.activeElement).toBe(step()));
  expect(button("Back")).toBeUndefined();

  // From the keyboard, as the focus is on the button pressed
  await act(async () => {
    button("Next").focus();
    button("Next").click();
  });
  expect(stepName()).toBe("Site pages, Step 2 of 6");
  expect(document.activeElement).toBe(step());

  await act(async () => {
    button("Back").focus();
    button("Back").click();
  });
  expect(stepName()).toBe("Services, Step 1 of 6");
  expect(document.activeElement).toBe(step());
});

test("Escape closes the tour, and the focus goes back to Help", async () => {
  await render();
  await startFromHelp();
  await click("Next");

  await act(async () =>
    step()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );

  await vi.waitFor(() => expect(step()).toBeUndefined());
  await vi.waitFor(() => expect(document.activeElement).toBe(help()));
  expect(finished).toHaveBeenCalledOnce();
});

test("Skip leaves at any step, and Done ends the last; each finishes the tour once", async () => {
  await render();
  await startFromHelp();
  await click("Skip");

  await vi.waitFor(() => expect(step()).toBeUndefined());
  await vi.waitFor(() => expect(document.activeElement).toBe(help()));
  expect(finished).toHaveBeenCalledOnce();

  await startFromHelp();
  await walk();
  expect(button("Skip")).toBeUndefined();
  await click("Done");

  await vi.waitFor(() => expect(step()).toBeUndefined());
  await vi.waitFor(() => expect(document.activeElement).toBe(help()));
  expect(finished).toHaveBeenCalledTimes(2);
});

test("started from outside on a narrow screen, it opens the drawer; Escape leaves the drawer open on Help", async () => {
  wide = false;
  await render();
  await click("Start tour");

  await vi.waitFor(() => expect(stepName()).toBe("Services, Step 1 of 6"));
  await act(async () =>
    step()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );

  await vi.waitFor(() => expect(step()).toBeUndefined());
  await vi.waitFor(() => expect(document.activeElement).toBe(help()));
  expect(finished).toHaveBeenCalledOnce();
});

test("closing the drawer leaves the tour", async () => {
  wide = false;
  await render();
  await click("Start tour");
  await vi.waitFor(() => expect(step()).toBeDefined());

  await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click());

  await vi.waitFor(() => expect(step()).toBeUndefined());
  expect(finished).toHaveBeenCalledOnce();
});

test("where motion isn't welcome, a step doesn't animate", async () => {
  await render();
  await startFromHelp();

  expect(step()?.className).toContain("motion-reduce:transition-none");
});
