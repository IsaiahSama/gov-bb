/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createEditorApi, type EditorApi } from "../../src/api/client";
import { permissionsQuery } from "../../src/api/queries";
import { useSidebar } from "../../src/ui/sidebar";
import { AppNav } from "../../src/workspace/app-nav";
import { FirstTourProvider } from "../../src/workspace/first-tour";

const router = createRouter({
  routeTree: createRootRoute(),
  history: createMemoryHistory({ initialEntries: ["/services"] }),
});

// The workspace's menu as the workspace shows it, with People for someone allowed to see it
function Workspace({ api }: { api: EditorApi }) {
  const permissions = useQuery(permissionsQuery(api)).data;

  return (
    <AppNav
      sidebar={useSidebar()}
      rail={false}
      servicesSearch={{}}
      people={permissions?.includes("people:read") ?? false}
    />
  );
}

const me = (tourCompletedAt: string | null) =>
  Response.json({
    id: "me",
    email: "author@govtech.bb",
    name: "Author",
    roles: ["reader", "admin"],
    permissions: ["content:read", "people:read"],
    tourCompletedAt,
  });

// What GET /editor/me and POST /editor/me/tour answer, and every request the editor sent
let meAnswer: () => Response | Promise<Response>;

let tourAnswer: () => Response;

let sent: string[];

let client: QueryClient;

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  meAnswer = () => me(null);
  tourAnswer = () => new Response(null, { status: 204 });
  sent = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    sent.push(`${init?.method ?? "GET"} ${path}`);

    if (path === "/editor/me/tour") return tourAnswer();

    if (path === "/editor/me") return meAnswer();
    throw new TypeError("Offline");
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const enter = () => {
  const api = createEditorApi("http://localhost:3020");

  return act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <RouterContextProvider router={router}>
          <FirstTourProvider api={api}>
            <Workspace api={api} />
          </FirstTourProvider>
        </RouterContextProvider>
      </QueryClientProvider>,
    ),
  );
};

// The tour's step: the dialog named by its title and its place
const step = () => document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby*=" "]');

const stepName = () =>
  step()
    ?.getAttribute("aria-labelledby")
    ?.split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(", ");

const button = (name: string) =>
  [...document.querySelectorAll("button")].find((item) => item.textContent === name);

const click = (name: string) => act(async () => button(name)!.click());

const help = () => document.querySelector<HTMLButtonElement>('[data-tour="help"]')!;

const recorded = () => sent.filter((request) => request === "POST /editor/me/tour");

// Lets every read and effect the test started settle, so a tour that would start has
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

// Reads the signed-in person again, as the workspace does after a change to their roles
const readMeAgain = async () => {
  const reads = sent.filter((request) => request === "GET /editor/me").length;

  await act(async () => client.invalidateQueries({ queryKey: ["me"] }));
  await settle();
  expect(sent.filter((request) => request === "GET /editor/me").length).toBe(reads + 1);
};

// Leaves the workspace and enters it again in the same tab, which keeps what's been read
const enterAgain = async () => {
  await act(async () => root.unmount());
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await enter();
  await settle();
};

const ends = [
  {
    name: "Done",
    end: async () => {
      while (button("Next")) await click("Next");
      await click("Done");
    },
  },
  { name: "Skip", end: () => click("Skip") },
  {
    name: "Escape",
    end: () =>
      act(async () =>
        step()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
      ),
  },
];

test.each(ends)(
  "someone who hasn't finished the tour sees it start once, and leaving it with $name records it once",
  async ({ end }) => {
    await enter();

    await vi.waitFor(() => expect(stepName()).toBe("Services, Step 1 of 7"));
    expect(recorded()).toEqual([]);

    await end();
    await vi.waitFor(() => expect(step()).toBeNull());
    await vi.waitFor(() => expect(recorded()).toHaveLength(1));

    // Entering the workspace again in this tab doesn't start it again, though a read sent before the record landed
    // still says they haven't finished it
    await enterAgain();
    expect(step()).toBeNull();
    expect(recorded()).toHaveLength(1);
  },
);

test("it waits for the permissions, so the People step is counted", async () => {
  let answer: (reply: Response) => void = () => {};

  meAnswer = () => new Promise((resolve) => (answer = resolve));
  await enter();
  await settle();

  expect(step()).toBeNull();

  await act(async () => answer(me(null)));
  await vi.waitFor(() => expect(stepName()).toBe("Services, Step 1 of 7"));
});

test("played again from Help, finishing it records nothing more", async () => {
  await enter();
  await vi.waitFor(() => expect(step()).not.toBeNull());
  await click("Skip");
  await vi.waitFor(() => expect(recorded()).toHaveLength(1));

  await act(async () => help().click());
  await vi.waitFor(() => expect(stepName()).toBe("Services, Step 1 of 7"));
  await click("Skip");
  await vi.waitFor(() => expect(step()).toBeNull());
  await settle();

  expect(recorded()).toHaveLength(1);
});

test("someone who has finished the tour never sees it start by itself; Help still plays it, recording nothing", async () => {
  meAnswer = () => me("2026-12-01T10:00:00.000Z");
  await enter();
  await settle();

  expect(step()).toBeNull();

  await act(async () => help().click());
  await vi.waitFor(() => expect(stepName()).toBe("Services, Step 1 of 7"));
  await click("Skip");
  await vi.waitFor(() => expect(step()).toBeNull());
  await settle();

  expect(recorded()).toEqual([]);
});

test("if recording it fails, nothing interrupts the person, and it doesn't start again this session", async () => {
  tourAnswer = () => Response.json({ error: "internal" }, { status: 500 });
  await enter();
  await vi.waitFor(() => expect(step()).not.toBeNull());

  await click("Skip");
  await vi.waitFor(() => expect(recorded()).toHaveLength(1));
  await settle();

  expect(step()).toBeNull();
  expect(document.querySelector('[role="alert"], [role="alertdialog"]')).toBeNull();

  // The API still says they haven't finished it, and whatever it says next, the tour has played this session
  await readMeAgain();
  expect(step()).toBeNull();
  meAnswer = () => me("2026-12-01T10:00:00.000Z");
  await readMeAgain();
  meAnswer = () => me(null);
  await readMeAgain();
  expect(step()).toBeNull();

  // Nor on entering the workspace again in this tab, though the cache now says they haven't finished it
  await enterAgain();
  expect(step()).toBeNull();
  expect(recorded()).toHaveLength(1);
});

test("if the editor can't read who the person is, the tour doesn't start by itself; Help still plays it", async () => {
  meAnswer = () => Response.json({ error: "internal" }, { status: 500 });
  await enter();
  await settle();

  expect(sent).toContain("GET /editor/me");
  expect(step()).toBeNull();

  // Nor later, in the middle of their work, when a read works
  meAnswer = () => me(null);
  await readMeAgain();
  expect(step()).toBeNull();

  await act(async () => help().click());
  await vi.waitFor(() => expect(step()).not.toBeNull());
});

test("an answer that doesn't say whether they've finished it, as from an older API, doesn't start it", async () => {
  meAnswer = () =>
    Response.json({
      id: "me",
      email: "author@govtech.bb",
      name: "Author",
      roles: ["reader"],
      permissions: ["content:read"],
    });
  await enter();
  await settle();

  expect(sent).toContain("GET /editor/me");
  expect(step()).toBeNull();
  expect(recorded()).toEqual([]);
});
