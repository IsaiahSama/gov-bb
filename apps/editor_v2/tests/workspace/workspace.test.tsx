/** @vitest-environment jsdom */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRouter, RouterProvider } from "@tanstack/react-router";
import { act, type ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { createEditorApi, type ApiPage, type ServiceDetail } from "../../src/api/client";
import { AuthFailure, type EditorAuth } from "../../src/auth/session";
import { routeTree } from "../../src/routeTree.gen";
import { loadPageEditor } from "../../src/workspace/preload";
import { renderInPage } from "../helpers/page-editor";
import { shownText } from "../helpers/shown-text";
import { permissionsOf } from "../helpers/employee";

// The page editor loads apart from the workspace: import it once up front, not within the first test to open a page
beforeAll(() => loadPageEditor());

const stamp = "2026-10-07T12:00:00.000Z";

const pages = new Map(
  ["service", "fees", "other", "fourth"].map((id, index) => [
    id,
    {
      id,
      version: index + 1,
      title: id,
      url: `/family/service/${id}`,
      slug: id,
      parent_id: id === "service" ? null : "service",
      category_id: null,
      visibility: "draft",
      form_id: null,
      body_markdown: `Body of ${id}`,
      frontmatter: {},
      description: null,
      published_at: null,
      created_at: stamp,
      updated_at: stamp,
      pending_revision: null,
      last_edited_by: null,
    } satisfies ApiPage,
  ]),
);

const sitePages: ApiPage[] = (
  [
    ["terms-conditions", "Terms & Conditions"],
    ["what-we-mean-by-alpha", "What we mean by alpha"],
  ] as const
).map(([slug, title]) => ({
  id: slug,
  version: 1,
  slug,
  title,
  url: `/${slug}`,
  parent_id: null,
  category_id: null,
  visibility: "public",
  form_id: null,
  body_markdown: "\nSite information.  \nKeep this body exactly.\n\n",
  frontmatter: { source_url: `https://www.gov.bb/${slug}` },
  description: null,
  published_at: stamp,
  created_at: stamp,
  updated_at: stamp,
  pending_revision: null,
  last_edited_by: null,
}));

const detail: ServiceDetail = {
  service: {
    id: "service",
    title: "API service",
    url: "/family/service",
    category: { slug: "family", title: "Family" },
    visibility: "draft",
    form_id: "existing-form",
    has_start_page: false,
    page_count: 4,
    updated_at: stamp,
  },
  pages: [...pages.values()].map((page) => ({
    ...page,
    role: page.id === "service" ? "entry" : "supporting",
  })),
};

const clients: QueryClient[] = [];

afterEach(() => {
  clients.splice(0).forEach((client) => client.clear());
  localStorage.clear();
});

/** The roles as the API describes them. */
const CATALOGUE = [
  { role: "reader", lets: ["read all the content"] },
  {
    role: "editor",
    lets: [
      "create, change and delete pages, restore an earlier version, and submit a change for review",
      "add, change and delete collection records",
    ],
  },
  {
    role: "approver",
    lets: [
      "publish or reject a change",
      "add, change, move and delete categories",
      "create a collection",
    ],
  },
];

async function mountWorkspace(
  path = "/services/service/fees",
  {
    roles = ["editor", "approver"],
    publicIds = [],
    me,
    catalogue = async () => Response.json({ roles: CATALOGUE }),
    people = async () => Response.json({ employees: [], waiting: [] }),
    serverPages = new Map<string, ApiPage>([
      ...pages,
      ...sitePages.map((page) => [page.id, page] as const),
    ]),
  }: {
    roles?: readonly string[];
    publicIds?: readonly string[];
    /** How /editor/me answers, when not at once with `roles`. */
    me?: () => Promise<Response>;
    /** How /editor/roles answers. */
    catalogue?: () => Promise<Response>;
    /** How /editor/employees, its role routes and the waiting-role routes answer. */
    people?: (path: string, init?: RequestInit) => Promise<Response>;
    /** The pages /pages/:id reads and saves, kept across mounts when passed in. */
    serverPages?: Map<string, ApiPage>;
  } = {},
) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: true,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal("scrollTo", () => {});

  const auth: EditorAuth = {
    session: vi.fn<EditorAuth["session"]>(async () => ({
      ok: true,
      value: { email: "author@govtech.bb", expiresAt: Date.now() + 3600000 },
    })),
    signIn: vi.fn<EditorAuth["signIn"]>(async (_origin, returnTo) => ({
      ok: true,
      value: returnTo,
    })),
    signOut: vi.fn<EditorAuth["signOut"]>(async () => ({ ok: true, value: undefined })),
  };

  const writes: RequestInit[] = [];
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url).pathname;
      asked.push(path);

      if (path === "/editor/site-pages")
        return Response.json({
          pages: sitePages.flatMap(({ id, title, url, visibility }) =>
            serverPages.has(id) ? [{ id, title, url, visibility }] : [],
          ),
        });

      if (path === "/services") return Response.json([detail.service]);

      if (path === "/services/service")
        return Response.json({
          ...detail,
          pages: detail.pages.map((page) =>
            publicIds.includes(page.id) ? { ...page, visibility: "public" } : page,
          ),
        });

      if (path === "/editor/me")
        return me
          ? me()
          : Response.json({
              id: "me",
              email: "author@govtech.bb",
              name: "Author",
              roles,
              permissions: permissionsOf(roles),
            });

      if (path === "/editor/roles") return catalogue();

      if (path.startsWith("/editor/employees") || path.startsWith("/editor/waiting-roles"))
        return people(path, init);

      if (path === "/editor/categories") return Response.json({ categories: [] });

      if (path === "/collections")
        return Response.json({ collections: [{ ...contacts, record_count: 1 }] });

      if (path === "/collections/contacts/records")
        return Response.json({
          collection: contacts,
          records: [{ record_key: "nis", data: { key: "nis" }, updated_at: stamp }],
        });

      if (path === "/version") return Response.json({ count: 1, latest: stamp });
      const page = serverPages.get(path.replace("/pages/", ""));

      if (page && init?.method === "DELETE") {
        serverPages.delete(page.id);

        return new Response(null, { status: 204 });
      }

      if (page && init?.method === "PUT") {
        writes.push(init);
        const { expected_version: _, ...fields } = JSON.parse(String(init.body));

        // As api_v2 does, a save to a public page waits in its revision
        const saved: ApiPage = {
          ...page,
          ...fields,
          version: page.version + 1,
          updated_at: "2026-10-07T13:00:00.000Z",
          pending_revision:
            page.visibility === "public" ? { status: "draft", comment: null } : null,
        };

        serverPages.set(page.id, saved);

        return Response.json(saved);
      }

      return page ? Response.json(page) : Response.json({}, { status: 404 });
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  // The real app routes, without nesting an HTML document inside the test's div.
  Object.assign(routeTree.options, {
    shellComponent: ({ children }: { children: ReactNode }) => <>{children}</>,
  });

  const router = createRouter({
    routeTree,
    context: { auth, api: createEditorApi("http://localhost:3020"), queryClient: client },
    history: createMemoryHistory({ initialEntries: [path] }),
    Wrap: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });

  await renderInPage(<RouterProvider router={router} />);
  await act(async () => router.load());
  await act(async () => {
    await vi.waitFor(() =>
      expect(document.querySelector("header")?.textContent).toContain("Sign out"),
    );
  });

  return { router, auth, writes, client, asked, serverPages };
}

const until = (ready: () => void) =>
  act(async () => {
    await vi.waitFor(ready);
  });

test.each([0, 503, 401, 403, 404])(
  "a service refresh failure (%s) preserves the shell and draft without showing a second full-page state",
  async (status) => {
    const h = await mountWorkspace();
    await editTitle("Keep during refresh");
    const header = document.querySelector("header");
    const currentFetch = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith("/services/service")) {
        if (status === 0) throw new TypeError("Offline");

        return Response.json({}, { status });
      }

      return currentFetch(url, init);
    });
    await act(async () => {
      await h.client.refetchQueries({ queryKey: ["content", "service", "service"] });
    });
    await until(() =>
      expect(h.client.getQueryState(["content", "service", "service"])?.status).toBe("error"),
    );
    expect(document.querySelector("header")).toBe(header);
    expect(document.body.textContent).not.toContain("We could not load this service");

    if (status === 404) {
      await until(() =>
        expect(document.querySelector("#workspace-content h1")?.textContent).toBe(
          "Document not found",
        ),
      );
      expect(
        document.querySelector('textarea[aria-label="Page title"]')?.closest("[hidden]"),
      ).not.toBeNull();
    } else {
      expect(activeTitle().value).toBe("Keep during refresh");
      await until(() =>
        expect(document.body.textContent).toContain(
          status === 401
            ? "Your session has ended"
            : status === 403
              ? "You no longer have access to this service"
              : "We could not refresh this service",
        ),
      );
    }

    vi.mocked(fetch).mockImplementation(currentFetch);
    await act(async () => {
      await h.client.refetchQueries({ queryKey: ["content", "service", "service"] });
    });
    await until(() => expect(activeTitle().value).toBe("Keep during refresh"));
  },
);

test.each([
  [["editor"], true],
  [["editor", "approver"], false],
])(
  "Delete page on a public page, for someone with roles %j, is held back with the reason: %s",
  async (roles, blocked) => {
    await mountWorkspace("/services/service/fees", { roles, publicIds: ["fees"] });

    const deleteButton = () =>
      [...document.querySelectorAll("button")].find(
        (button) => button.textContent === "Delete page",
      )!;

    await until(() => expect(deleteButton().disabled).toBe(blocked));
    const reason = deleteButton().getAttribute("aria-describedby");
    expect(reason && document.getElementById(reason)?.textContent).toBe(
      blocked ? "Only approvers can delete a public page." : null,
    );
  },
);

test.each([
  { permissions: ["content:read", "collections:edit"], records: true, pages: false },
  { permissions: ["content:read", "pages:edit"], records: false, pages: true },
])(
  "records follow collections:edit and pages follow pages:edit, with no read-only notice for $permissions",
  async ({ permissions, records, pages }) => {
    const h = await mountWorkspace("/collections/contacts", {
      me: async () =>
        Response.json({
          id: "me",
          email: "author@govtech.bb",
          name: "Author",
          roles: ["reader", "made-up"],
          permissions,
        }),
    });

    const button = (text: string) =>
      [...document.querySelectorAll("button")].find((item) => item.textContent === text);

    await until(() => expect(button("Add record")?.disabled).toBe(!records));
    expect(document.body.textContent).not.toContain("but not change them");

    await act(async () => h.router.navigate({ to: "/services" }));
    await until(() => expect(button("Create service")?.disabled).toBe(!pages));
    expect(document.body.textContent).not.toContain("but not change them");
  },
);

test("a role the editor has never heard of gets what its permissions allow, with no change to the editor", async () => {
  await mountWorkspace("/services/service/fees", {
    publicIds: ["fees"],
    me: async () =>
      Response.json({
        id: "me",
        email: "author@govtech.bb",
        name: "Author",
        roles: ["reader", "publisher"],
        permissions: ["content:read", "pages:edit", "pages:publish"],
      }),
  });

  const deleteButton = () =>
    [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete page",
    )!;

  // Deleting a public page is offered, as it is to an approver
  await until(() => expect(deleteButton().disabled).toBe(false));
  expect(deleteButton().getAttribute("aria-describedby")).toBeNull();
});

test("the workspace opens with the roles read, so a read-only notice is there from the start", async () => {
  const answer = Promise.withResolvers<void>();

  const mounting = mountWorkspace("/services", {
    roles: [],
    me: async () => {
      await answer.promise;

      return Response.json({
        id: "me",
        email: "author@govtech.bb",
        name: "Author",
        roles: [],
        permissions: permissionsOf([]),
      });
    },
  });

  // Still checking: none of the workspace shows yet, so nothing in it moves when the roles arrive
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(document.querySelector("header")).toBeNull();

  answer.resolve();
  await mounting;
  expect(document.body.textContent).toContain("you don’t have the editor role");
});

test("roles that can't be read are said to be unchecked, with Try again, never that a role is missing", async () => {
  let reachable = false;

  await mountWorkspace("/services/service/fees", {
    publicIds: ["fees"],
    me: async () =>
      reachable
        ? Response.json({
            id: "me",
            email: "a@govtech.bb",
            name: "A",
            roles: ["editor", "approver"],
            permissions: permissionsOf(["editor", "approver"]),
          })
        : Response.json({}, { status: 503 }),
  });

  // By the words it shows, its pending words aside
  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent?.startsWith(name))!;

  await until(() =>
    expect(document.body.textContent).toContain("We couldn’t check your permissions."),
  );
  expect(document.body.textContent).not.toContain("Only approvers can delete a public page.");
  const reason = button("Delete page").getAttribute("aria-describedby");
  expect(reason && document.getElementById(reason)?.textContent).toBe(
    "We couldn’t check your permissions.",
  );

  // Read at last: the notice goes, with its focused Try again, and the content takes the focus
  reachable = true;
  const again = button("Try again");
  again.focus();
  await act(async () => again.click());
  await until(() =>
    expect(document.body.textContent).not.toContain("We couldn’t check your permissions."),
  );
  expect(button("Delete page").disabled).toBe(false);
  expect(document.activeElement).toBe(document.getElementById("workspace-content"));
});

test("someone without the editor role is told why, and can't add, delete or create", async () => {
  const h = await mountWorkspace("/services/service/fees", { roles: [] });

  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;

  await until(() => expect(document.body.textContent).toContain("you don’t have the editor role"));
  await until(() => expect(button("Delete page").disabled).toBe(true));
  expect(button("Add document").disabled).toBe(true);
  const reason = button("Add document").getAttribute("aria-describedby");
  expect(reason && document.getElementById(reason)?.textContent).toBe(
    "You need the editor role to add or delete pages.",
  );
  expect(button("Delete page").getAttribute("aria-describedby")).toBe(reason);

  await act(async () => {
    await h.router.navigate({ to: "/services" });
  });
  await until(() => expect(button("Create service").disabled).toBe(true));
});

test("an editor is offered adding and creating, with no read-only notice", async () => {
  await mountWorkspace("/services/service/fees", { roles: ["editor"] });

  const button = (name: string) =>
    [...document.querySelectorAll("button")].find((item) => item.textContent === name)!;

  await until(() => expect(button("Delete page").disabled).toBe(false));
  expect(button("Add document").disabled).toBe(false);
  expect(document.body.textContent).not.toContain("you don’t have the editor role");
});

test("malformed old workspaces and drafts cannot shadow API pages or create browser-only flows", async () => {
  localStorage.setItem("govbb-editor:workspace:v1", "{broken");
  localStorage.setItem("govbb-editor:documents:fees:markdown", "Old local page");
  localStorage.setItem("govbb-editor:draft:markdown:v2", "Old local form");
  const read = vi.spyOn(Storage.prototype, "getItem");
  const write = vi.spyOn(Storage.prototype, "setItem");
  await mountWorkspace();
  await until(() =>
    expect(document.querySelector('[aria-label="Page content"]')?.textContent).toContain(
      "Body of fees",
    ),
  );
  expect(document.body.textContent).not.toMatch(
    /Old local|Drafts in this browser|Create browser draft|Application form/,
  );
  // Only the sidebar's preference and the open page's own unsaved work are asked for
  expect(
    read.mock.calls.every(([key]) =>
      ["govbb-editor:sidebar-collapsed", "govbb-editor:unsaved-work:fees"].includes(key),
    ),
  ).toBe(true);
  expect(write).not.toHaveBeenCalled();
});

test("old local URLs use normal API not-found behavior", async () => {
  localStorage.setItem(
    "govbb-editor:workspace:v1",
    JSON.stringify({
      version: 1,
      services: [{ id: "local", title: "Old service", documents: [] }],
    }),
  );
  await mountWorkspace("/services/local/form-original");
  await until(() => expect(document.body.textContent).toContain("Document not found"));
  expect(document.body.textContent).not.toContain("Old service");
});

const control = (label: string, scope: ParentNode = document) => {
  const button = [...scope.querySelectorAll("button")].find(
    (item) => shownText(item) === label || item.getAttribute("aria-label") === label,
  );

  if (!button) throw Error("Missing button: " + label);

  return button;
};

const activeTitle = () =>
  [...document.querySelectorAll<HTMLTextAreaElement>('textarea[aria-label="Page title"]')].find(
    (input) => !input.closest("[hidden]"),
  )!;

const question = () => document.querySelector<HTMLElement>('[role="alertdialog"]')!;

async function editTitle(value: string) {
  await act(async () => {
    const input = activeTitle();
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      value,
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const click = (label: string, scope: ParentNode = document) =>
  act(async () => control(label, scope).click());

test("Cancel preserves route, edited title and focus; confirmed Leave cannot resurrect discarded edits or undo", async () => {
  const h = await mountWorkspace();
  await editTitle("Unsaved title");
  await act(async () => {
    void h.router.navigate({ to: "/services" });
  });
  await until(() => expect(question()?.textContent).toContain("Leave without saving?"));
  expect(h.router.state.location.pathname).toBe("/services/service/fees");
  await until(() => expect(document.activeElement).toBe(control("Cancel", question())));
  await click("Cancel", question());
  await until(() => expect(question()).toBeNull());
  expect(activeTitle().value).toBe("Unsaved title");
  expect(h.writes).toHaveLength(0);
  await act(async () => {
    void h.router.navigate({ to: "/services" });
  });
  await until(() => expect(question()).not.toBeNull());
  expect(localStorage.getItem("govbb-editor:unsaved-work:fees")).toContain("Unsaved title");
  await click("Leave without saving", question());
  await until(() => expect(h.router.state.location.pathname).toBe("/services"));
  await act(async () =>
    h.router.navigate({
      to: "/services/$serviceId/$documentId",
      params: { serviceId: "service", documentId: "fees" },
    }),
  );
  await until(() => expect(activeTitle()?.value).toBe("fees"));
  expect(control("Undo").disabled).toBe(true);
  // Given up, the edits aren't kept in this browser to be offered back either
  expect(localStorage.getItem("govbb-editor:unsaved-work:fees")).toBeNull();
  expect(document.body.textContent).not.toContain("This browser kept your unsaved changes");
});

test("sign-out asks before revoking auth and does not show a second route prompt", async () => {
  const h = await mountWorkspace();
  await editTitle("Keep before sign-out");
  await click("Sign out");
  await until(() => expect(question()?.textContent).toContain("Sign out?"));
  expect(h.auth.signOut).not.toHaveBeenCalled();
  await click("Cancel", question());
  expect(activeTitle().value).toBe("Keep before sign-out");
  await click("Sign out");
  await click("Sign out", question());
  await until(() => expect(h.router.state.location.pathname).toBe("/auth"));
  expect(h.auth.signOut).toHaveBeenCalledOnce();
  expect(question()).toBeNull();
  expect(document.body.textContent).not.toContain("remain in this browser");
});

test("failed sign-out and a cancelled session-expiry redirect keep the working copy", async () => {
  const h = await mountWorkspace();
  await editTitle("Keep on auth failure");
  const answer = Promise.withResolvers<Awaited<ReturnType<EditorAuth["signOut"]>>>();
  vi.mocked(h.auth.signOut).mockReturnValue(answer.promise);
  await click("Sign out");
  await click("Sign out", question());
  // While it works it keeps its colour and its place for the keyboard, rather than greying out
  await until(() => expect(control("Signing out…").hasAttribute("data-pending")).toBe(true));
  expect(control("Signing out…").disabled).toBe(false);
  await act(async () => answer.resolve({ ok: false, error: new AuthFailure("unavailable") }));
  await until(() => expect(document.body.textContent).toContain("We could not sign you out"));
  expect(control("Sign out").hasAttribute("data-pending")).toBe(false);
  expect(activeTitle().value).toBe("Keep on auth failure");
  vi.mocked(h.auth.session).mockResolvedValue({ ok: true, value: null });
  await act(async () => window.dispatchEvent(new Event("focus")));
  await until(() => expect(question()).not.toBeNull());
  await click("Cancel", question());
  expect(h.router.state.location.pathname).toBe("/services/service/fees");
  expect(activeTitle().value).toBe("Keep on auth failure");
  expect(h.auth.signIn).not.toHaveBeenCalled();
});

test("pending saves block departure but the navigation question can still be cancelled", async () => {
  const h = await mountWorkspace();
  await editTitle("Saving title");
  let complete: (response: Response) => void = () => {};

  const response = new Promise<Response>((resolve) => {
    complete = resolve;
  });

  const originalFetch = fetch;
  vi.stubGlobal("fetch", (url: RequestInfo | URL, init?: RequestInit) =>
    init?.method === "PUT" ? response : originalFetch(url, init),
  );
  await click("Save");
  await act(async () => {
    void h.router.navigate({ to: "/services" });
  });
  await until(() => expect(question()?.textContent).toContain("A save is in progress"));
  expect(control("Leave without saving", question()).disabled).toBe(true);
  expect(control("Cancel", question()).disabled).toBe(false);
  await click("Cancel", question());
  expect(h.router.state.location.pathname).toBe("/services/service/fees");
  await act(async () => {
    complete(
      Response.json({
        ...pages.get("fees"),
        title: "Saving title",
        updated_at: "2026-10-07T13:00:00.000Z",
      }),
    );
  });
  // Nothing left to save: unusable, though it keeps its place for the keyboard
  await until(() => expect(control("Save").getAttribute("aria-disabled")).toBe("true"));
});

test("clean navigation keeps at most three page views and retains API navigation", async () => {
  const h = await mountWorkspace();

  for (const documentId of ["other", "fourth", "service"]) {
    await act(async () =>
      h.router.navigate({
        to: "/services/$serviceId/$documentId",
        params: { serviceId: "service", documentId },
      }),
    );
    await until(() => expect(activeTitle()?.value).toBe(documentId));
    expect(question()).toBeNull();
  }

  expect(document.querySelectorAll("main > section[aria-label]").length).toBe(3);
  await act(async () =>
    h.router.navigate({
      to: "/services/$serviceId/$documentId",
      params: { serviceId: "service", documentId: "fees" },
    }),
  );
  await until(() => expect(activeTitle()?.value).toBe("fees"));
  expect(question()).toBeNull();
});

const contacts = {
  key: "contacts",
  title: "Ministries and departments",
  record_key: "key",
  schema: { fields: [{ key: "key", label: "Key", type: "slug" }] },
  schema_version: 1,
  updated_at: "2026-10-07T12:00:00.000Z",
};

const menuLink = (name: string) =>
  [...document.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Menu"] a')].find(
    (link) => link.textContent === name,
  );

test("the menu names the editor's screens, folded to icons beside a service's own pages", async () => {
  const h = await mountWorkspace();

  // Inside a service: a rail of icons, each still named, and the bar's way back to the list
  expect(menuLink("Services")?.getAttribute("aria-current")).toBe("page");
  expect(menuLink("Categories")?.querySelector(".sr-only")?.textContent).toBe("Categories");
  expect(document.querySelector('nav[aria-label="Service documents"]')).not.toBeNull();
  expect(document.querySelector("header a")?.textContent).toBe("Services");

  await act(async () => h.router.navigate({ to: "/categories" }));
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Categories"));

  // On a screen of its own: the whole column, its screen marked, and the bar's trail starting there
  expect(menuLink("Categories")?.getAttribute("aria-current")).toBe("page");
  expect(menuLink("Categories")?.querySelector(".sr-only")).toBeNull();
  expect(menuLink("Services")?.hasAttribute("aria-current")).toBe(false);
  expect(document.querySelector('nav[aria-label="Service documents"]')).toBeNull();
  expect(document.querySelector("header a")?.textContent).toBe("Categories");
  await until(() => expect(document.body.textContent).toContain("No categories yet"));
});

test.each(sitePages)(
  "Site pages opens $url without a service or a category, and its saved change reopens",
  async (page) => {
    const h = await mountWorkspace("/services");
    await act(async () => menuLink("Site pages")?.click());
    await until(() => expect(document.querySelector("h1")?.textContent).toBe("Site pages"));

    const link = document.querySelector<HTMLAnchorElement>(`main a[href="/site-pages/${page.id}"]`);

    expect(link?.textContent).toBe(page.title);
    await act(async () => link?.click());
    await until(() => expect(activeTitle()?.value).toBe(page.title));
    expect(menuLink("Site pages")?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("header")?.textContent).toContain(page.title);
    expect(document.querySelector('nav[aria-label="Service documents"]')).toBeNull();
    expect(control("Save").getAttribute("aria-disabled")).toBe("true");

    // Even with categories to offer, a site page is offered none
    await act(async () => {
      h.client.setQueryData(
        ["content", "categories"],
        [
          {
            id: "00000000-0000-4000-8000-000000000099",
            parent_id: null,
            slug: "family",
            title: "Family",
            description: null,
            url: "/family",
            position: 0,
            services: 1,
            version: 1,
            reserved_route: false,
            last_edited_by: null,
            updated_at: stamp,
          },
        ],
      );
    });
    await click("Page settings");
    expect(document.querySelector('option[value="family"]')).toBeNull();
    await editTitle(`${page.title} updated`);
    await click("Save");
    await until(() => expect(h.writes).toHaveLength(1));
    expect(JSON.parse(String(h.writes[0]?.body))).toEqual({
      title: `${page.title} updated`,
      url: page.url,
      category_id: null,
      visibility: page.visibility,
      description: page.description,
      form_id: page.form_id,
      body_markdown: page.body_markdown,
      frontmatter: page.frontmatter,
      expected_version: page.version,
    });
    await until(() => expect(document.body.textContent).toContain("saved but not live"));
    await renderInPage(null);

    const reopened = await mountWorkspace(`/site-pages/${page.id}`, {
      serverPages: h.serverPages,
    });

    await until(() => expect(activeTitle()?.value).toBe(`${page.title} updated`));
    expect(document.body.textContent).toContain("saved but not live");
    expect(reopened.asked).toContain(`/pages/${page.id}`);
    expect([...h.asked, ...reopened.asked].some((path) => path.startsWith("/services/"))).toBe(
      false,
    );
  },
);

test("an unknown site page says it isn't there, and leads back to Site pages", async () => {
  await mountWorkspace("/site-pages/gone");
  await until(() => expect(document.body.textContent).toContain("Document not found"));
  expect(document.body.textContent).not.toContain("We could not load this page");
  expect(document.querySelector('a[href="/history/gone"]')).toBeNull();
  expect(document.querySelector('main a[href="/site-pages"]')?.textContent).toBe(
    "Back to site pages",
  );
});

test("leaving a site page asks about unsaved changes, and its history leads back to it", async () => {
  const h = await mountWorkspace("/site-pages/terms-conditions");
  await until(() => expect(activeTitle()?.value).toBe("Terms & Conditions"));
  await editTitle("Keep this unsaved title");

  const history = () =>
    document.querySelector<HTMLAnchorElement>('a[href="/history/terms-conditions"]');

  await act(async () => history()?.click());
  await until(() => expect(question()?.textContent).toContain("Leave without saving?"));
  await click("Cancel", question());
  expect(activeTitle().value).toBe("Keep this unsaved title");
  await act(async () => history()?.click());
  await until(() => expect(question()).not.toBeNull());
  await click("Leave without saving", question());
  await until(() => expect(document.body.textContent).toContain("No history yet"));
  expect(h.writes).toHaveLength(0);

  const back = document.querySelector<HTMLAnchorElement>(
    'main a[href="/site-pages/terms-conditions"]',
  );

  expect(back?.textContent).toBe("Back to the page");
  await act(async () => back?.click());
  await until(() => expect(activeTitle()?.value).toBe("Terms & Conditions"));
  expect(control("Undo").disabled).toBe(true);
});

test("an approver deletes a public site page, and Site pages no longer lists it", async () => {
  const h = await mountWorkspace("/site-pages/terms-conditions");
  await until(() => expect(activeTitle()?.value).toBe("Terms & Conditions"));

  await until(() => expect(control("Delete page").getAttribute("aria-disabled")).toBeNull());
  await click("Delete page");
  await until(() => expect(question()?.textContent).toContain("Delete this page?"));
  expect(question().textContent).toContain("Terms & Conditions is removed from the content API");
  await click("Delete page", question());

  await until(() => expect(h.router.state.location.pathname).toBe("/site-pages"));
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Site pages"));
  await until(() =>
    expect(document.querySelector('main a[href="/site-pages/terms-conditions"]')).toBeNull(),
  );
  expect(document.querySelector('main a[href="/site-pages/what-we-mean-by-alpha"]')).not.toBeNull();
  expect(document.body.textContent).toContain("Page deleted");
  expect(h.serverPages.has("terms-conditions")).toBe(false);
  expect(
    vi
      .mocked(fetch)
      .mock.calls.filter(([, init]) => init?.method === "DELETE")
      .map(([url]) => String(url)),
  ).toEqual(["http://localhost:3020/pages/terms-conditions?expected_version=1"]);
});

test.each([
  [["editor", "approver"], null],
  [["editor"], "Only approvers can delete a public page."],
  [[], "You need the editor role to delete pages."],
])(
  "Delete page on a public site page, for someone with roles %j, is held back with the reason: %s",
  async (roles, reason) => {
    await mountWorkspace("/site-pages/terms-conditions", { roles });
    await until(() => expect(activeTitle()?.value).toBe("Terms & Conditions"));

    const held = () => control("Delete page").getAttribute("aria-disabled");

    await until(() => expect(held()).toBe(reason ? "true" : null));
    const described = control("Delete page").getAttribute("aria-describedby");
    expect(described && document.getElementById(described)?.textContent).toBe(reason);

    // Held back, it opens nothing
    await click("Delete page");
    expect(question() === null).toBe(!!reason);
  },
);

test("roles that can't be read hold back Delete page on a public site page, saying they are unchecked", async () => {
  await mountWorkspace("/site-pages/terms-conditions", {
    me: async () => Response.json({}, { status: 503 }),
  });
  await until(() =>
    expect(document.body.textContent).toContain("We couldn’t check your permissions."),
  );
  await until(() => expect(activeTitle()?.value).toBe("Terms & Conditions"));

  expect(control("Delete page").getAttribute("aria-disabled")).toBe("true");
  const described = control("Delete page").getAttribute("aria-describedby");
  expect(described && document.getElementById(described)?.textContent).toBe(
    "We couldn’t check your permissions.",
  );
  expect(document.body.textContent).not.toContain("Only approvers can delete a public page.");
});

test("a refused delete keeps the site page open, with the reason in the dialog", async () => {
  const h = await mountWorkspace("/site-pages/terms-conditions");
  await until(() => expect(activeTitle()?.value).toBe("Terms & Conditions"));
  const currentFetch = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) =>
    init?.method === "DELETE" ? Response.json({}, { status: 400 }) : currentFetch(url, init),
  );

  await click("Delete page");
  await until(() => expect(question()).not.toBeNull());
  await click("Delete page", question());
  await until(() =>
    expect(question().querySelector('[role="alert"]')?.textContent).toBe(
      "The page could not be deleted. Try again.",
    ),
  );
  expect(h.router.state.location.pathname).toBe("/site-pages/terms-conditions");
  expect(h.serverPages.has("terms-conditions")).toBe(true);
});

test("Collections is in the menu, and a record's dialog follows the address", async () => {
  const h = await mountWorkspace("/collections");

  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Collections"));
  expect(menuLink("Collections")?.getAttribute("aria-current")).toBe("page");
  expect(document.querySelector("header a")?.textContent).toBe("Collections");

  await act(async () =>
    h.router.navigate({ to: "/collections/$key", params: { key: "contacts" } }),
  );
  await until(() =>
    expect(document.querySelector("h1")?.textContent).toBe("Ministries and departments"),
  );
  // Still the Collections screen in the menu, beside one of its collections
  expect(menuLink("Collections")?.getAttribute("aria-current")).toBe("page");

  // The address a page's contact block links to opens the record's dialog
  await act(async () =>
    h.router.navigate({
      to: "/collections/$key",
      params: { key: "contacts" },
      search: { record: "nis" },
    }),
  );
  await until(() =>
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Edit nis"),
  );

  // Closing it takes the record out of the address
  await act(async () =>
    [...document.querySelectorAll("button")].find((item) => item.textContent === "Cancel")!.click(),
  );
  await until(() => expect(h.router.state.location.search).toEqual({}));
  expect(h.router.state.location.pathname).toBe("/collections/contacts");
});

test("menu and bar links keep the focus as the screen changes and the menu folds or opens out", async () => {
  await mountWorkspace();

  // From a service, the rail's Categories opens out into the menu's row, still focused
  const categories = menuLink("Categories")!;

  categories.focus();
  await act(async () => categories.click());
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Categories"));
  expect(document.activeElement).toBe(categories);
  expect(categories.querySelector(".sr-only")).toBeNull();

  // The bar's trail starts with the same link, whichever screen it names
  const crumb = document.querySelector<HTMLAnchorElement>("header a")!;

  crumb.focus();
  await act(async () => menuLink("Services")!.click());
  await until(() => expect(document.querySelector("h1")?.textContent).toBe("Services"));
  expect(crumb.isConnected).toBe(true);
  expect(crumb.textContent).toBe("Services");
});

describe("Your access", () => {
  const meWith = (roles: readonly string[]) => async () =>
    Response.json({
      id: "me",
      email: "author@govtech.bb",
      name: "Author",
      roles,
      permissions: permissionsOf(roles),
    });

  const trigger = () =>
    [...document.querySelectorAll<HTMLButtonElement>("header button")].find((button) =>
      button.textContent?.includes("author@govtech.bb"),
    )!;

  const popup = () => document.querySelector('[role="dialog"]');

  const open = async () => {
    await until(() => expect(trigger()).toBeDefined());
    await act(async () => trigger().click());
    await until(() => expect(popup()?.textContent).not.toContain("Checking your access"));
  };

  test("opens from the email, named, with each role and what it lets you do in the API's words", async () => {
    await mountWorkspace("/services/service/fees", {
      me: meWith(["reader", "editor", "approver"]),
    });

    // The email stays in its name, so speech input can say what's on screen
    await until(() =>
      expect(trigger()?.getAttribute("aria-label")).toBe("author@govtech.bb, your access"),
    );
    expect(trigger().getAttribute("aria-haspopup")).toBe("dialog");
    await open();

    const dialog = popup()!;
    expect(document.getElementById(dialog.getAttribute("aria-labelledby")!)?.textContent).toBe(
      "Your access",
    );
    expect([...dialog.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
      "reader",
      "editor",
      "approver",
    ]);
    expect(dialog.textContent).toContain(
      "You can publish or reject a change; add, change, move and delete categories; and create a collection.",
    );
    expect(dialog.textContent).not.toContain("Ask an admin");
  });

  test("tells someone with only the Reader role who to ask", async () => {
    await mountWorkspace("/services/service/fees", { me: meWith(["reader"]) });
    await open();

    expect(popup()!.textContent).toBe(
      "Your accessreaderYou can read all the content.Ask an admin if you need to make changes.",
    );
  });

  test("shows a role the editor has never heard of, in the API's words", async () => {
    await mountWorkspace("/services/service/fees", {
      me: meWith(["reader", "publisher"]),
      catalogue: async () =>
        Response.json({
          roles: [...CATALOGUE, { role: "publisher", lets: ["publish a change straight away"] }],
        }),
    });
    await open();

    expect(popup()!.textContent).toContain("publisherYou can publish a change straight away.");
  });

  test("shows a role whose description it can't read by name, with no words", async () => {
    await mountWorkspace("/services/service/fees", {
      me: meWith(["reader", "publisher"]),
      catalogue: async () =>
        Response.json({ roles: [...CATALOGUE, { role: "publisher", lets: [1] }] }),
    });
    await open();

    const dialog = popup()!;
    expect([...dialog.querySelectorAll("dt")].map((term) => term.textContent)).toEqual([
      "reader",
      "publisher",
    ]);
    expect(dialog.querySelectorAll("dd")).toHaveLength(1);
  });

  test("says it couldn't check when the roles' words can't be read", async () => {
    await mountWorkspace("/services/service/fees", {
      me: meWith(["reader", "editor"]),
      catalogue: async () => Response.json({}, { status: 500 }),
    });
    await open();

    expect(popup()!.textContent).toBe("Your accessWe couldn’t check your access.");
  });

  test("closes with Escape, giving the focus back to the email", async () => {
    await mountWorkspace("/services/service/fees", { me: meWith(["reader", "editor"]) });
    await open();

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    await until(() => expect(popup()).toBeNull());
    expect(document.activeElement).toBe(trigger());
  });
});

describe("People", () => {
  const PEOPLE_CATALOGUE = [
    { role: "reader", lets: ["read all the content"], everyone: true },
    { role: "editor", lets: ["edit pages"], everyone: false },
    { role: "approver", lets: ["publish a change"], everyone: false },
  ];

  const EMPLOYEES = [
    { id: "ann", email: "ann@govtech.bb", name: "Ann", roles: ["reader", "editor"] },
    { id: "bob", email: "bob@govtech.bb", name: "Bob", roles: ["reader"] },
  ];

  const REFUSAL =
    "You can't take away your own admin role, because you'd lose the permission to give and take away roles. Ask someone else who can.";

  const meWith = (permissions: readonly string[]) => async () =>
    Response.json({
      id: "me",
      email: "author@govtech.bb",
      name: "Author",
      roles: ["reader"],
      permissions,
    });

  const catalogue = async () => Response.json({ roles: PEOPLE_CATALOGUE });

  /** Answers the list at once, and holds each role change until the test answers it. */
  function heldChanges() {
    const changes: string[] = [];
    const answers: ((response: Response) => void)[] = [];

    return {
      changes,
      answer: (response: Response) => act(async () => answers.shift()!(response)),
      people: async (path: string, init?: RequestInit) => {
        if (path === "/editor/employees")
          return Response.json({ employees: EMPLOYEES, waiting: [] });

        changes.push(`${init?.method} ${path}`);

        return new Promise<Response>((resolve) => answers.push(resolve));
      },
    };
  }

  const done = () => new Response(null, { status: 204 });

  const refusal = () => Response.json({ error: "forbidden", message: REFUSAL }, { status: 403 });

  const box = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`);

  const ticked = (name: string) => box(name)?.getAttribute("aria-checked");

  const off = (name: string) =>
    box(name)?.hasAttribute("data-disabled") || box(name)?.getAttribute("aria-disabled") === "true";

  const listed = () =>
    [...document.querySelectorAll<HTMLAnchorElement>("tbody a")].map((link) => link.textContent);

  const nameLink = (name: string) =>
    [...document.querySelectorAll<HTMLAnchorElement>("tbody a")].find(
      (link) => link.textContent === name,
    )!;

  const row = (name: string) => nameLink(name).closest("tr")!;

  const panel = () => document.querySelector<HTMLElement>('[role="dialog"]');

  const openPanel = async (name: string) => {
    await act(async () => nameLink(name).click());
    await until(() => expect(panel()?.textContent).toContain(`${name.toLowerCase()}@govtech.bb`));
  };

  const closePanel = async () => {
    await act(async () =>
      panel()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(),
    );
    await until(() => expect(panel()).toBeNull());
  };

  test("is hidden from someone without people:read, and opened directly asks for no staff data", async () => {
    const h = await mountWorkspace("/people", {
      me: meWith(["content:read", "pages:edit"]),
      catalogue,
    });

    await until(() => expect(document.body.textContent).toContain("You can’t see people"));
    expect(menuLink("People")).toBeUndefined();
    expect(h.asked).not.toContain("/editor/employees");
    expect(document.body.textContent).not.toContain("ann@govtech.bb");
  });

  test("lists everyone with the roles they hold beyond Reader's, and a person's panel gives and takes them, one at a time", async () => {
    const held = heldChanges();
    let asked = 0;
    const me = meWith(["content:read", "people:read", "people:manage"]);
    await mountWorkspace("/people", {
      me: () => {
        asked += 1;

        return me();
      },
      catalogue,
      people: held.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    expect(menuLink("People")?.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector("h1")?.textContent).toBe("People");
    expect(row("Ann").textContent).toContain("Editor");
    expect(row("Bob").textContent).toContain("Reader only");
    expect(panel()).toBeNull();

    await openPanel("Bob");
    expect(panel()!.textContent).toContain("Lets them publish a change.");
    expect(ticked("reader for Bob")).toBe("true");
    expect(off("reader for Bob")).toBe(true);
    expect(ticked("approver for Bob")).toBe("false");
    expect(off("approver for Bob")).toBe(false);

    // While a change is on its way, no other can start, so a refusal can't be lost to a second change
    await act(async () => box("approver for Bob")!.click());
    await until(() => expect(ticked("approver for Bob")).toBe("true"));
    expect(held.changes).toEqual(["PUT /editor/employees/bob/roles/approver"]);
    expect(off("approver for Bob")).toBe(true);
    expect(off("editor for Bob")).toBe(true);
    const askedBefore = asked;
    await held.answer(done());
    await until(() => expect(off("editor for Bob")).toBe(false));
    // The admin's own roles may have changed, so "Your access" asks again
    await until(() => expect(asked).toBeGreaterThan(askedBefore));

    await openPanel("Ann");
    expect(ticked("editor for Ann")).toBe("true");
    await act(async () => box("editor for Ann")!.click());
    await held.answer(done());

    await until(() =>
      expect(held.changes).toEqual([
        "PUT /editor/employees/bob/roles/approver",
        "DELETE /editor/employees/ann/roles/editor",
      ]),
    );
  });

  test("opens a person's panel from the address, and shows there the API's reason when a change is refused", async () => {
    const held = heldChanges();
    await mountWorkspace("/people?person=ann", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: held.people,
    });

    await until(() => expect(box("editor for Ann")).not.toBeNull());
    await act(async () => box("editor for Ann")!.click());
    await held.answer(refusal());

    await until(() => expect(panel()?.textContent).toContain(REFUSAL));
    expect(ticked("editor for Ann")).toBe("true");
  });

  test("keeps a refusal that lands after its panel closed for that person's panel, and no one else's", async () => {
    const held = heldChanges();
    await mountWorkspace("/people?person=ann", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: held.people,
    });

    await until(() => expect(box("editor for Ann")).not.toBeNull());
    await act(async () => box("editor for Ann")!.click());
    await closePanel();
    await held.answer(refusal());

    await openPanel("Bob");
    expect(panel()!.textContent).not.toContain(REFUSAL);
    await closePanel();

    await openPanel("Ann");
    expect(panel()!.textContent).toContain(REFUSAL);
    expect(ticked("editor for Ann")).toBe("true");
  });

  test("gives focus back to the person's name when their panel closes", async () => {
    await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: async () => Response.json({ employees: EMPLOYEES, waiting: [] }),
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    nameLink("Bob").focus();
    await openPanel("Bob");
    await until(() => expect(panel()!.contains(document.activeElement)).toBe(true));

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });

    await until(() => expect(panel()).toBeNull());
    await until(() => expect(document.activeElement).toBe(nameLink("Bob")));
  });

  test("says the roles couldn't load, with a retry, rather than list people without them", async () => {
    let fails = true;
    await mountWorkspace("/people?person=ann", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue: async () =>
        fails ? Response.json({}, { status: 500 }) : Response.json({ roles: PEOPLE_CATALOGUE }),
      people: async () => Response.json({ employees: EMPLOYEES, waiting: [] }),
    });

    await until(() => expect(document.body.textContent).toContain("We could not load roles"));
    expect(listed()).toEqual([]);
    expect(panel()).toBeNull();

    fails = false;
    await click("Try again");

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    await until(() => expect(ticked("editor for Ann")).toBe("true"));
  });

  test("leaves Reader's switch changeable for a catalogue that doesn't say everyone holds it", async () => {
    await mountWorkspace("/people?person=bob", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue: async () =>
        Response.json({ roles: PEOPLE_CATALOGUE.map(({ role, lets }) => ({ role, lets })) }),
      people: async () => Response.json({ employees: EMPLOYEES, waiting: [] }),
    });

    await until(() => expect(box("reader for Bob")).not.toBeNull());
    expect(ticked("reader for Bob")).toBe("true");
    expect(off("reader for Bob")).toBe(false);
    expect(panel()!.textContent).not.toContain("Everyone has this role.");
  });

  test("finds people by name or email, and by a role they hold", async () => {
    await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read"]),
      catalogue,
      people: async () => Response.json({ employees: EMPLOYEES, waiting: [] }),
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    const search = document.querySelector<HTMLInputElement>('[aria-label="Search name or email"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        "bob@",
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(listed()).toEqual(["Bob"]);

    await click("Clear filters");
    expect(listed()).toEqual(["Ann", "Bob"]);

    const role = document.querySelector<HTMLElement>('[role="combobox"][aria-label="Role"]')!;
    await act(async () => {
      role.focus();
      role.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    await act(async () =>
      [...document.querySelectorAll<HTMLElement>('[role="option"]')]
        .find((option) => option.textContent === "Editor")!
        .click(),
    );
    expect(listed()).toEqual(["Ann"]);
  });

  test("is read-only with people:read alone", async () => {
    await mountWorkspace("/people?person=bob", {
      me: meWith(["content:read", "people:read"]),
      catalogue,
      people: async () => Response.json({ employees: EMPLOYEES, waiting: [] }),
    });

    await until(() => expect(box("approver for Bob")).not.toBeNull());
    expect(off("approver for Bob")).toBe(true);
    expect(off("editor for Bob")).toBe(true);
    expect(panel()!.textContent).toContain("You can see their roles, but not change them.");
    expect(document.body.textContent).toContain(
      "You can see everyone’s roles, but not give them or take them away.",
    );
    expect(control("Add someone").disabled).toBe(true);
  });

  const NOT_ALLOWED = "Give a role only to an address on govtech.bb, which can sign in.";

  /** An API whose waiting roles change as the screen gives and takes them, recording each change it's asked for. */
  function waitingApi(
    waiting: { id: string; email: string; role: string }[] = [],
    /** A role whose giving fails, as a dropped connection or a 500 would. */
    failing?: string,
  ) {
    const changes: string[] = [];
    let given = waiting.length;

    return {
      changes,
      people: async (path: string, init?: RequestInit) => {
        if (path === "/editor/employees") return Response.json({ employees: EMPLOYEES, waiting });

        if (init?.method === "POST") {
          const { email, role }: { email: string; role: string } = JSON.parse(String(init.body));
          changes.push(`POST ${path} ${email} ${role}`);

          if (role === failing) return Response.json({}, { status: 500 });

          if (!email.endsWith("@govtech.bb"))
            return Response.json(
              { error: "email_not_allowed", message: NOT_ALLOWED },
              { status: 400 },
            );

          given += 1;
          waiting.push({ id: `w${given}`, email, role });

          return Response.json({ id: `w${given}`, email, role }, { status: 201 });
        }

        changes.push(`${init?.method} ${path}`);
        waiting.splice(
          waiting.findIndex((one) => path.endsWith(`/${one.id}`)),
          1,
        );

        return new Response(null, { status: 204 });
      },
    };
  }

  const addDialog = () =>
    [...document.querySelectorAll<HTMLElement>('[role="dialog"]')].find((dialog) =>
      dialog.textContent?.includes("Add someone"),
    );

  const emailBox = () => addDialog()!.querySelector<HTMLInputElement>('input[type="email"]')!;

  const typeEmail = (words: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        emailBox(),
        words,
      );
      emailBox().dispatchEvent(new Event("input", { bubbles: true }));
    });

  const tick = (role: string) =>
    act(async () =>
      [...addDialog()!.querySelectorAll<HTMLElement>("label")]
        .find((label) => label.textContent?.startsWith(role))!
        .click(),
    );

  test("gives roles by email to someone who hasn't signed in, who then shows in the list as waiting", async () => {
    const api = waitingApi();

    const h = await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: api.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    await click("Add someone");
    await until(() => expect(addDialog()).toBeDefined());
    await typeEmail(" New.Starter@govtech.bb ");
    await tick("Editor");
    await tick("Approver");
    await click("Give roles", addDialog()!);

    await until(() =>
      expect(api.changes.toSorted()).toEqual([
        "POST /editor/waiting-roles new.starter@govtech.bb approver",
        "POST /editor/waiting-roles new.starter@govtech.bb editor",
      ]),
    );
    await until(() => expect(addDialog()).toBeUndefined());
    await until(() => expect(listed()).toEqual(["Ann", "Bob", "new.starter@govtech.bb"]));
    expect(row("new.starter@govtech.bb").textContent).toContain("Hasn’t signed in yet");
    expect(row("new.starter@govtech.bb").textContent).toContain("Editor");
    expect(row("new.starter@govtech.bb").textContent).toContain("Approver");
    // An email is personal data: it goes in a request's body, never in an address
    expect(h.asked.filter((path) => path.includes("starter"))).toEqual([]);
  });

  test("keeps what was typed, with the API's reason beside it, when the API refuses the address", async () => {
    const api = waitingApi();
    await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: api.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    await click("Add someone");
    await until(() => expect(addDialog()).toBeDefined());
    await typeEmail("someone@example.com");
    await tick("Editor");
    await click("Give roles", addDialog()!);

    await until(() => expect(addDialog()!.textContent).toContain(NOT_ALLOWED));
    expect(emailBox().value).toBe("someone@example.com");
    expect(emailBox().getAttribute("aria-invalid")).toBe("true");
    expect(listed()).toEqual(["Ann", "Bob"]);

    // Once the address is changed, its refusal goes, and nothing stands in for it
    await typeEmail("someone@example.co");
    expect(addDialog()!.textContent).not.toContain(NOT_ALLOWED);
    expect(addDialog()!.textContent).not.toContain("Not every role was given");
  });

  test("keeps Add someone off until the list it checks against has loaded", async () => {
    await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: () => new Promise<Response>(() => {}),
    });

    await until(() => expect(document.querySelector("h1")?.textContent).toBe("People"));
    expect(control("Add someone").disabled).toBe(true);
  });

  test("says not every role was given when one of them fails, while the one given shows in the list", async () => {
    const api = waitingApi([], "approver");

    await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: api.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    await click("Add someone");
    await until(() => expect(addDialog()).toBeDefined());
    await typeEmail("new@govtech.bb");
    await tick("Editor");
    await tick("Approver");
    await click("Give roles", addDialog()!);

    await until(() => expect(addDialog()!.textContent).toContain("Not every role was given"));
    expect(addDialog()!.textContent).toContain("Try again: a role that was given stays as it is.");
    await until(() => expect(listed()).toEqual(["Ann", "Bob", "new@govtech.bb"]));
    expect(row("new@govtech.bb").textContent).toContain("Editor");
    expect(row("new@govtech.bb").textContent).not.toContain("Approver");
  });

  test("checks the form before sending: an address, a role, and not someone signed in already", async () => {
    const api = waitingApi();
    await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: api.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    await click("Add someone");
    await until(() => expect(addDialog()).toBeDefined());
    await click("Give roles", addDialog()!);
    expect(addDialog()!.textContent).toContain("Enter their work email.");
    expect(addDialog()!.textContent).toContain("Choose at least one role.");

    await typeEmail("Ann@govtech.bb");
    await tick("Editor");
    await click("Give roles", addDialog()!);
    expect(addDialog()!.textContent).toContain(
      "Ann has signed in already. Open them in the list to change their roles.",
    );
    expect(api.changes).toEqual([]);
  });

  test("opens someone who hasn't signed in, gives and takes their waiting roles, and keeps their email out of the address", async () => {
    const api = waitingApi([{ id: "w1", email: "new@govtech.bb", role: "editor" }]);

    const h = await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: api.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob", "new@govtech.bb"]));
    await act(async () => nameLink("new@govtech.bb").click());
    await until(() => expect(panel()?.textContent).toContain("Hasn’t signed in yet"));
    expect(panel()!.textContent).toContain("They get these when they first sign in.");
    expect(ticked("reader for new@govtech.bb")).toBe("true");
    expect(off("reader for new@govtech.bb")).toBe(true);
    expect(ticked("editor for new@govtech.bb")).toBe("true");
    expect(ticked("approver for new@govtech.bb")).toBe("false");

    // Settled: the switch is on again, with the list read again behind it. Neither holds before or during the change.
    const settled = (role: string, held: "true" | "false") =>
      until(() => {
        expect(off(`${role} for new@govtech.bb`)).toBe(false);
        expect(ticked(`${role} for new@govtech.bb`)).toBe(held);
      });

    await act(async () => box("approver for new@govtech.bb")!.click());
    await settled("approver", "true");

    await act(async () => box("editor for new@govtech.bb")!.click());
    await settled("editor", "false");

    expect(api.changes).toEqual([
      "POST /editor/waiting-roles new@govtech.bb approver",
      "DELETE /editor/waiting-roles/w1",
    ]);
    expect(h.router.state.location.href).not.toContain("new@");
    expect(h.asked.filter((path) => path.includes("new@"))).toEqual([]);
  });

  test("gives focus back to a waiting person's name, and closes their panel for good when their last role is taken away", async () => {
    const waiting = [{ id: "w1", email: "new@govtech.bb", role: "editor" }];
    const api = waitingApi(waiting);

    const h = await mountWorkspace("/people", {
      me: meWith(["content:read", "people:read", "people:manage"]),
      catalogue,
      people: api.people,
    });

    await until(() => expect(listed()).toEqual(["Ann", "Bob", "new@govtech.bb"]));
    nameLink("new@govtech.bb").focus();
    await act(async () => nameLink("new@govtech.bb").click());
    await until(() => expect(panel()?.contains(document.activeElement)).toBe(true));
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await until(() => expect(panel()).toBeNull());
    await until(() => expect(document.activeElement).toBe(nameLink("new@govtech.bb")));

    await act(async () => nameLink("new@govtech.bb").click());
    await until(() => expect(box("editor for new@govtech.bb")).not.toBeNull());
    await act(async () => box("editor for new@govtech.bb")!.click());

    await until(() => expect(listed()).toEqual(["Ann", "Bob"]));
    await until(() => expect(panel()).toBeNull());
    expect(api.changes).toEqual(["DELETE /editor/waiting-roles/w1"]);

    // Given a role again by another admin, they come back to the list, but their panel doesn't open by itself
    waiting.push({ id: "w2", email: "new@govtech.bb", role: "approver" });
    await act(async () => h.client.invalidateQueries({ queryKey: ["employees"] }));
    await until(() => expect(listed()).toEqual(["Ann", "Bob", "new@govtech.bb"]));
    expect(panel()).toBeNull();
  });
});
