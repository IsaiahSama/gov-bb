/**
 * Every route that can change something turns away a caller with no session,
 * and records a signed-in caller's change to content against them. The
 * routes come from the app itself, not a list kept here, so a write route
 * added anywhere, outside the editor plugin included, fails this test until
 * it sits behind sign-in and runs as the employee, or is added to
 * PUBLIC_WRITES.
 *
 * The same goes for permissions, which the services check, not the routes:
 * a valid request to every write route is refused to an employee who holds
 * only Reader and writes nothing, so a route whose service forgets its check
 * fails here. No write route lets a signed-in employee who can't publish
 * change what citizens see (#3199), every category write needs
 * categories:manage, so landing shows only what an approver changed (#3201),
 * and no admin route answers someone who can't manage people.
 */

import { randomUUID } from "node:crypto";
import diagnostics from "node:diagnostics_channel";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { FastifyInstance, InjectOptions } from "fastify";
import type { Database } from "./db";
import { UserId, type Employee } from "./modules/auth";
import { withDefaults, type Visibility } from "./modules/page";
import { ok } from "./modules/result";
import {
  aPage,
  createTestApp,
  createTestDb,
  createTestServices,
  expectOk,
  SELF_APPROVAL,
  TEST_EDITOR,
  TEST_EMPLOYEE,
  TEST_HEADERS,
  TEST_HTTP_CONFIG,
} from "./test-db";

const registered: { method: string; url: string; tags: string[] }[] = [];

// Fastify announces each instance on this channel as it is created, before
// buildApp adds a route, so every route the app registers is seen.
const recordRoutes = (message: unknown) =>
  (message as { fastify: FastifyInstance }).fastify.addHook(
    "onRoute",
    (route) => {
      const tags = (route.schema as { tags?: string[] } | undefined)?.tags;
      for (const method of [route.method].flat())
        registered.push({ method, url: route.url, tags: tags ?? [] });
    },
  );

/** Writes that must work signed out, and why. */
const PUBLIC_WRITES = new Set([
  "OPTIONS *", // CORS preflight: browsers send it without credentials
  "POST /api/auth/*", // signing in is how a caller gets a session
]);
const READS = new Set(["GET", "HEAD"]);
/** Writes any signed-in employee may make about themselves, whatever their roles, and why. */
const OWN_WRITES: Readonly<Record<string, string>> = {
  "POST /editor/me/tour":
    "records that the caller finished the editor tour, which a newcomer with no role takes too (#4076)",
};

const writes = () =>
  registered.filter(
    ({ method, url }) =>
      !READS.has(method) && !PUBLIC_WRITES.has(`${method} ${url}`),
  );

/** A signed-in employee holding only Reader, as one is after an admin revokes their roles. */
const NO_ROLES: Employee = {
  id: UserId.parse("no-roles-test"),
  email: "no-roles@govtech.bb",
  name: "Test employee without roles",
  roles: [],
};

let app: FastifyInstance;
let db: Database;
let close: () => Promise<void>;

const eventsSoFar = async () =>
  (
    await db.execute<{ id: string; actor: string }>(
      sql`select id, actor from change_events`,
    )
  ).rows;

beforeEach(async () => {
  registered.length = 0;
  diagnostics.subscribe("fastify.initialization", recordRoutes);
  ({ db, close } = await createTestDb());
  // Which routes write, and as whom, not review: an approver's page goes
  // public as they write it (review.test.ts holds them to the rule).
  app = await createTestApp(db, SELF_APPROVAL);
  await app.ready();
});

afterEach(async () => {
  diagnostics.unsubscribe("fastify.initialization", recordRoutes);
  await app.close();
  await close();
});

it("finds the editor's writes, so an empty route list cannot pass", () => {
  expect(writes().map(({ method, url }) => `${method} ${url}`)).toEqual(
    expect.arrayContaining([
      "POST /pages",
      "PUT /pages/:id",
      "DELETE /pages/:id",
      "POST /pages/:id/revision/submit",
      "POST /pages/:id/revision/reject",
      "POST /pages/:id/revision/publish",
      "POST /pages/:id/history/:version/restore",
      "POST /editor/categories",
      "PUT /editor/categories/:id",
      "PUT /editor/categories/order",
      "DELETE /editor/categories/:id",
      "POST /collections/:key/records/:recordKey",
      "PUT /collections/:key/records/:recordKey",
      "DELETE /collections/:key/records/:recordKey",
      "POST /collections",
    ]),
  );
});

it("refuses every write without a session and leaves the database unchanged", async () => {
  for (const { method, url } of writes()) {
    const response = await app.inject({
      // Fastify registered it, so inject can send it.
      method: method as InjectOptions["method"],
      url: url.replace(/:\w+/g, randomUUID()).replaceAll("*", "x"),
      payload: aPage(),
      headers: { origin: TEST_HTTP_CONFIG.editorOrigin },
    });
    expect(response.statusCode, `${method} ${url}`).toBe(401);
    expect(response.json(), `${method} ${url}`).toEqual({
      error: "unauthenticated",
    });
  }
  expect(expectOk(await createTestServices(db).index.version())).toEqual({
    count: 0,
    latest: null,
  });
});

it("refuses a valid request to every write route to an employee who holds only Reader, and leaves the database unchanged", async () => {
  const routes = writes().map(({ method, url }) => `${method} ${url}`);
  for (const route of Object.keys(OWN_WRITES))
    expect(routes, route).toContain(route);
  await db.execute(
    sql`insert into auth_user (id, name, email, "emailVerified")
        values (${NO_ROLES.id}, ${NO_ROLES.name}, ${NO_ROLES.email}, true)`,
  );
  // Valid, so each reaches its service rather than stopping at validation:
  // only the service's permission check can refuse it.
  const requests: [string, InjectOptions][] = [];
  for (const [n, { method, url }] of writes().entries())
    if (!(`${method} ${url}` in OWN_WRITES))
      requests.push([`${method} ${url}`, await requestFor(method, url, n)]);
  const snapshot = async () =>
    (
      await db.execute(sql`
        select (select json_agg(p order by p.id) from content_pages p) as pages,
               (select json_agg(c order by c.id) from categories c) as categories,
               (select json_agg(r order by r.id) from page_revisions r) as revisions,
               (select json_agg(c order by c.id) from data_collections c) as collections,
               (select json_agg(r order by r.id) from collection_records r) as records,
               (select count(*)::int from change_events) as events,
               (select json_agg(r order by r.user_id, r.role) from user_roles r) as roles`)
    ).rows;
  const before = await snapshot();
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(NO_ROLES) },
  });
  for (const [route, request] of requests) {
    const response = await signedIn.inject(request);
    expect(response.statusCode, route).toBe(403);
    expect(response.json(), route).toEqual({
      error: "forbidden",
      message: expect.stringMatching(/^You don't have permission to /),
    });
  }
  await signedIn.close();
  expect(await snapshot()).toEqual(before);
});

/** A valid request to a write route, about something of the database's own. */
async function requestFor(
  method: string,
  url: string,
  n: number,
): Promise<InjectOptions> {
  return url.startsWith("/editor/categories")
    ? categoryWrite(method, url, n)
    : url === "/collections"
      ? collectionCreate(n)
      : url.startsWith("/collections")
        ? recordWrite(method, url, n)
        : url.startsWith("/editor/employees")
          ? roleWrite(method, url)
          : url.startsWith("/editor/waiting-roles")
            ? waitingWrite(method, url, n)
            : pageWrite(method, url, n);
}

/** A signed-in request to give a role by email, or to take away one of the database's own. */
async function waitingWrite(
  method: string,
  url: string,
  n: number,
): Promise<InjectOptions> {
  if (method === "POST")
    return {
      method: "POST",
      url,
      headers: TEST_HEADERS,
      payload: { email: `newcomer-${n}@govtech.bb`, role: "editor" },
    };
  const { rows } = await db.execute<{ id: string }>(
    sql`insert into waiting_roles (email, role, granted_by)
        values (${`waiting-${n}@govtech.bb`}, 'editor', ${TEST_EMPLOYEE.id})
        returning id`,
  );
  return {
    method: method as InjectOptions["method"],
    url: url.replace(":id", rows[0]!.id),
    headers: TEST_HEADERS,
  };
}

/** A signed-in request to give or take away the editor's approver role. */
function roleWrite(method: string, url: string): InjectOptions {
  return {
    method: method as InjectOptions["method"],
    url: url.replace(":id", TEST_EDITOR.id).replace(":role", "approver"),
    headers: TEST_HEADERS,
  };
}

/** A signed-in request to a page route, about a page of the database's own. */
async function pageWrite(
  method: string,
  url: string,
  n: number,
): Promise<InjectOptions> {
  const id = randomUUID();
  const fields = withDefaults(aPage({ url: `/written-${n}` }));
  await db.execute(
    sql`insert into content_pages (id, url, slug, title, body_markdown)
        values (${id}, ${`/existing-${n}`}, 'existing', 'Existing', '')`,
  );
  // Publishing needs a submitted revision, by someone else, and the version reviewed.
  if (url.endsWith("/revision/publish"))
    await db.execute(
      sql`insert into page_revisions
                (page_id, status, fields, live_updated_at, created_by, contributors, submitted_by)
              select id, 'submitted', ${JSON.stringify(fields)}::jsonb, updated_at,
                     'other-author', '{other-author}', 'other-author'
              from content_pages where id = ${id}
              `,
    );
  // A restore needs a version of the page to go back to.
  if (url.endsWith("/restore")) await restorable(id);
  const version = (
    await app.inject({ url: `/pages/${id}`, headers: TEST_HEADERS })
  ).json().version;
  return {
    method: method as InjectOptions["method"],
    url:
      url.replace(":version", "1").replace(/:\w+/g, id) +
      (method === "DELETE" ? `?expected_version=${version}` : ""),
    payload:
      url.includes("/revision/") || url.endsWith("/restore")
        ? {
            expected_version: version,
            ...(url.endsWith("/reject") ? { comment: "Rejected" } : {}),
          }
        : {
            ...fields,
            ...(method === "PUT" ? { expected_version: version } : {}),
          },
    headers: TEST_HEADERS,
  };
}

/**
 * Change a page after its first version, as `system`, so restoring version
 * 1 changes it back.
 */
async function restorable(id: string) {
  await db.execute(
    sql`update content_pages set title = 'Existing, edited' where id = ${id}`,
  );
}

/** A signed-in request to a category route, about categories of the database's own. */
async function categoryWrite(
  method: string,
  url: string,
  n: number,
): Promise<InjectOptions> {
  // Two, so a reorder has something to move.
  await db.execute(
    sql`insert into categories (slug, title)
        values (${`existing-${n}`}, 'Existing'), (${`other-${n}`}, 'Other')`,
  );
  const roots = (
    await app.inject({ url: "/editor/categories", headers: TEST_HEADERS })
  )
    .json<{
      categories: {
        id: string;
        slug: string;
        parent_id: string | null;
        version: number;
      }[];
    }>()
    .categories.filter((row) => row.parent_id === null);
  const target = roots.find((row) => row.slug === `existing-${n}`)!;
  const fields = { slug: target.slug, parent_id: null, description: null };
  return {
    method: method as InjectOptions["method"],
    url:
      url.replace(/:\w+/g, target.id) +
      (method === "DELETE" ? `?expected_version=${target.version}` : ""),
    headers: TEST_HEADERS,
    payload:
      url === "/editor/categories/order"
        ? {
            parent_id: null,
            expected: roots.map(({ id, version }) => ({ id, version })),
            ordered_ids: roots.map((row) => row.id).reverse(),
          }
        : method === "POST"
          ? { ...fields, slug: `written-${n}`, title: "Written" }
          : method === "PUT"
            ? { ...fields, title: "Renamed", expected_version: target.version }
            : undefined,
  };
}

/** A signed-in request to a record route, about a record of the database's own. */
async function recordWrite(
  method: string,
  url: string,
  n: number,
): Promise<InjectOptions> {
  await db.execute(
    sql`insert into data_collections (key, title, record_key, schema)
        values ('contacts', 'Contacts', 'key',
                '{"fields":[{"key":"key","label":"Key","type":"slug"},{"key":"name","label":"Name","type":"text"}]}')
        on conflict do nothing`,
  );
  await db.execute(
    sql`insert into collection_records (collection_key, record_key, data)
        values ('contacts', ${`existing-${n}`}, '{"name":"Existing"}')`,
  );
  const baseline = (
    await app.inject({
      url: `/collections/contacts/records/existing-${n}`,
      headers: TEST_HEADERS,
    })
  ).json();
  return {
    method: method as InjectOptions["method"],
    url:
      url
        .replace(":key", "contacts")
        .replace(
          ":recordKey",
          method === "POST" ? `written-${n}` : `existing-${n}`,
        ) +
      (method === "DELETE"
        ? `?expected_version=${baseline.record.version}`
        : ""),
    headers: TEST_HEADERS,
    payload:
      method === "DELETE"
        ? undefined
        : {
            data: { name: "Written" },
            ...(method === "PUT"
              ? { expected_version: baseline.record.version }
              : {}),
          },
  };
}

/** A signed-in request to create a collection the database doesn't have yet. */
function collectionCreate(n: number): InjectOptions {
  return {
    method: "POST",
    url: "/collections",
    headers: TEST_HEADERS,
    payload: {
      key: `written-${n}`,
      title: "Written",
      record_key: "key",
      schema: { fields: [{ key: "key", label: "Key", type: "slug" }] },
    },
  };
}

/** Writes that change no content table, so the history has nothing to record, and why. */
const NOT_CONTENT: Readonly<Record<string, string>> = {
  "POST /pages/:id/revision/submit":
    "submits a pending revision, in page_revisions; #3200 records review",
  "POST /pages/:id/revision/reject":
    "rejects a pending revision, in page_revisions; #3200 records review",
  "PUT /editor/employees/:id/roles/:role": "grants a role, in user_roles",
  "DELETE /editor/employees/:id/roles/:role": "revokes a role, in user_roles",
  "POST /editor/waiting-roles": "gives a role by email, in waiting_roles",
  "DELETE /editor/waiting-roles/:id":
    "takes a waiting role away, in waiting_roles",
  "POST /editor/me/tour": "records the caller's tour, in auth_user",
};

it("records every signed-in write against the employee", async () => {
  const routes = writes().map(({ method, url }) => `${method} ${url}`);
  for (const route of Object.keys(NOT_CONTENT))
    expect(routes, route).toContain(route);
  for (const [n, { method, url }] of writes().entries()) {
    if (`${method} ${url}` in NOT_CONTENT) continue;
    // Something of the database's own for the route to act on, so only the
    // route's change can carry the employee's id.
    const request = await requestFor(method, url, n);
    const before = new Set((await eventsSoFar()).map((event) => event.id));
    const response = await app.inject(request);
    expect(response.statusCode, `${method} ${url}`).toBeLessThan(300);

    // Every change the route made, not just one of them, is the employee's.
    const actors = (await eventsSoFar())
      .filter((event) => !before.has(event.id))
      .map((event) => event.actor);
    expect(actors, `${method} ${url}`).not.toEqual([]);
    expect(new Set(actors), `${method} ${url}`).toEqual(
      new Set([TEST_EMPLOYEE.id]),
    );
  }
});

/**
 * Writes that cannot touch a page's visibility, and why. Every other write
 * route must accept the approver probe below (2xx); one it cannot exercise,
 * because it wants another header, body or kind of id, fails the probe
 * rather than passing unseen. Satisfy it in the probe, or list it here with
 * the reason it cannot change what citizens see.
 */
const NOT_PAGE_VISIBILITY: Readonly<Record<string, string>> = {
  "POST /editor/categories": "creates a category; pages are untouched",
  "PUT /editor/categories/:id": "renames or moves a category, not its pages",
  "PUT /editor/categories/order": "reorders categories; pages are untouched",
  "DELETE /editor/categories/:id": "refuses a category any page is filed under",
  "POST /collections/:key/records/:recordKey":
    "adds a collection record; pages are untouched",
  "PUT /collections/:key/records/:recordKey":
    "changes a collection record; pages are untouched",
  "DELETE /collections/:key/records/:recordKey":
    "deletes a collection record; pages are untouched",
  "POST /collections": "creates a data collection; pages are untouched",
  "PUT /editor/employees/:id/roles/:role": "grants a role, in user_roles",
  "DELETE /editor/employees/:id/roles/:role": "revokes a role, in user_roles",
  "POST /editor/waiting-roles": "gives a role by email, in waiting_roles",
  "DELETE /editor/waiting-roles/:id":
    "takes a waiting role away, in waiting_roles",
};

/** Public rows exclude the private edit identity; non-public rows expose only visibility here. */
const citizenView = async () =>
  new Map(
    (
      await db.execute<{ id: string; seen: string }>(
        sql`select id, case when visibility = 'public' then (to_jsonb(p) - 'version')::text
                            else visibility::text end as seen
            from content_pages p`,
      )
    ).rows.map((row) => [row.id, row.seen]),
  );
const NOT_SEEN = new Set<string | undefined>([
  undefined,
  ...(["preview", "draft"] satisfies Visibility[]),
]);

/**
 * Send every write route, signed in as `employee`, at a page of each
 * visibility with a payload asking for each visibility. A page the review
 * routes are sent at gets a revision by someone else to act on: a draft for
 * submit, a submitted one for the others. Returns the routes that changed
 * what citizens see (a page that went public or stopped being public, a
 * public page that appeared or disappeared, or a public page's content),
 * and the routes not in NOT_PAGE_VISIBILITY that refused a probe.
 */
async function routesChangingWhatCitizensSee(employee: Employee) {
  // Before the app below registers its own copies of the routes.
  const routes = writes();
  // Self-approval allowed, so the probe finds every route that can change
  // what citizens see, not only those an approver may use on their own work.
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(employee) },
    ...SELF_APPROVAL,
  });
  const changed = new Set<string>();
  const refused = new Set<string>();
  let n = 0;
  for (const { method, url } of routes) {
    for (const from of ["public", "preview", "draft"] as const) {
      for (const to of ["public", "preview", "draft"] as const) {
        n += 1;
        const target = randomUUID();
        const fields = withDefaults(
          aPage({ url: `/written-${n}`, visibility: to }),
        );
        await db.execute(
          sql`insert into content_pages (id, url, slug, title, visibility, body_markdown)
              values (${target}, ${`/existing-${n}`}, 'existing', 'Existing', ${from}, '')`,
        );
        // Read the page root after setting up its revision.
        if (url.includes("/revision/"))
          await db.execute(
            sql`insert into page_revisions
                      (page_id, status, fields, live_updated_at, created_by, contributors, submitted_by)
                    select id, ${url.endsWith("/submit") ? "draft" : "submitted"},
                           ${JSON.stringify(fields)}::jsonb, updated_at,
                           'probe-author', '{probe-author}', 'probe-author'
                    from content_pages where id = ${target}
                    `,
          );
        // A restore needs a version of the page to go back to.
        if (url.endsWith("/restore")) await restorable(target);
        const version = (
          await signedIn.inject({
            url: `/pages/${target}`,
            headers: TEST_HEADERS,
          })
        ).json().version;
        const before = await citizenView();
        const response = await signedIn.inject({
          method: method as InjectOptions["method"],
          url:
            url
              .replace(":version", "1")
              .replace(/:\w+/g, target)
              .replaceAll("*", "x") +
            (method === "DELETE" ? `?expected_version=${version}` : ""),
          payload:
            url.includes("/revision/") || url.endsWith("/restore")
              ? {
                  expected_version: version,
                  ...(url.endsWith("/reject") ? { comment: "Probed" } : {}),
                }
              : {
                  ...fields,
                  ...(method === "PUT" ? { expected_version: version } : {}),
                },
          headers: TEST_HEADERS,
        });
        const route = `${method} ${url}`;
        if (response.statusCode >= 300 && !(route in NOT_PAGE_VISIBILITY))
          refused.add(`${route} (${response.statusCode})`);
        const after = await citizenView();
        const ids = new Set([...before.keys(), ...after.keys()]);
        if (
          [...ids].some(
            (id) =>
              before.get(id) !== after.get(id) &&
              !(NOT_SEEN.has(before.get(id)) && NOT_SEEN.has(after.get(id))),
          )
        )
          changed.add(route);
      }
    }
  }
  await signedIn.close();
  return { changed: [...changed].sort(), refused: [...refused].sort() };
}

it("lists only write routes that exist as unable to change visibility", () => {
  const routes = writes().map(({ method, url }) => `${method} ${url}`);
  for (const route of Object.keys(NOT_PAGE_VISIBILITY))
    expect(routes, route).toContain(route);
});

it("exercises every write route as an approver, so a route the probe cannot reach fails rather than passes", async () => {
  const { changed, refused } =
    await routesChangingWhatCitizensSee(TEST_EMPLOYEE);
  // A route here wants a header, body or id the probe does not send.
  expect(refused).toEqual([]);
  expect(changed).toEqual([
    "DELETE /pages/:id",
    "POST /pages",
    "POST /pages/:id/revision/publish",
    "PUT /pages/:id",
  ]);
});

it("lets no write route change what citizens see for a non-approver", async () => {
  expect(TEST_EDITOR.roles).not.toContain("approver");
  expect((await routesChangingWhatCitizensSee(TEST_EDITOR)).changed).toEqual(
    [],
  );
});

it("refuses publishing or rejecting a revision to someone who can't publish, changing nothing (#3199)", async () => {
  const revisions = async () =>
    (
      await db.execute(
        sql`select json_agg(r order by r.id) from page_revisions r`,
      )
    ).rows;
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(TEST_EDITOR) },
  });
  for (const [n, url] of [
    "/pages/:id/revision/publish",
    "/pages/:id/revision/reject",
  ].entries()) {
    const request = await pageWrite("POST", url, n);
    const before = await revisions();
    const response = await signedIn.inject(request);
    expect(response.statusCode, url).toBe(403);
    expect(response.json(), url).toEqual({
      error: "forbidden",
      message:
        "You don't have permission to publish or reject a change. Ask an admin for the approver role.",
    });
    expect(await revisions(), url).toEqual(before);
  }
  await signedIn.close();
});

it("needs categories:manage for every category write, so landing shows only an approver's changes (#3201)", async () => {
  const categoryWrites = writes().filter(({ url }) =>
    url.startsWith("/editor/categories"),
  );
  expect(categoryWrites.length).toBeGreaterThan(0);

  const snapshot = async () =>
    (
      await db.execute(
        sql`select json_agg(c order by c.id) as categories,
                   (select count(*)::int from change_events) as events
            from categories c`,
      )
    ).rows;
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(TEST_EDITOR) },
  });
  for (const [n, { method, url }] of categoryWrites.entries()) {
    const request = await categoryWrite(method, url, n);
    const before = await snapshot();
    const response = await signedIn.inject({
      ...request,
      headers: { ...request.headers, cookie: "test-session=editor" },
    });
    expect(response.statusCode, `${method} ${url}`).toBe(403);
    expect(response.json(), `${method} ${url}`).toEqual({
      error: "forbidden",
      message:
        "You don't have permission to add, change, move and delete categories. Ask an admin for the approver role.",
    });
    expect(await snapshot(), `${method} ${url}`).toEqual(before);
  }
  await signedIn.close();
});

it("needs collections:manage to create a collection (#3681)", async () => {
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(TEST_EDITOR) },
  });
  const response = await signedIn.inject({
    ...collectionCreate(0),
    headers: { ...TEST_HEADERS, cookie: "test-session=editor" },
  });
  await signedIn.close();
  expect(response.statusCode).toBe(403);
  expect(response.json()).toEqual({
    error: "forbidden",
    message:
      "You don't have permission to create a collection. Ask an admin for the approver or admin role.",
  });
  expect(
    (await db.execute(sql`select key from data_collections`)).rows,
  ).toEqual([]);
});

it("refuses every admin route to a non-admin", async () => {
  const admin = registered.filter(({ tags }) => tags.includes("admin"));
  expect(admin.length).toBeGreaterThan(0);
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(TEST_EDITOR) },
  });
  for (const [n, { method, url }] of admin.entries()) {
    const response = await signedIn.inject(
      READS.has(method)
        ? {
            method: method as InjectOptions["method"],
            url,
            headers: TEST_HEADERS,
          }
        : await requestFor(method, url, n),
    );
    expect(response.statusCode, `${method} ${url}`).toBe(403);
  }
  await signedIn.close();
  expect(
    (
      await db.execute(
        sql`select 1 from user_roles where user_id = ${TEST_EDITOR.id} and role = 'admin'`,
      )
    ).rows,
  ).toEqual([]);
});

it("lists the review queue for any signed-in employee, an approver without the editor role included (#3202)", async () => {
  const signedOut = await app.inject({ url: "/revisions?status=submitted" });
  expect(signedOut.statusCode).toBe(401);
  expect(signedOut.json()).toEqual({ error: "unauthenticated" });
  const approverOnly: Employee = { ...NO_ROLES, roles: ["approver"] };
  const signedIn = await createTestApp(db, {
    sessions: { findSession: async () => ok(approverOnly) },
  });
  const listed = await signedIn.inject({
    url: "/revisions?status=submitted",
    headers: TEST_HEADERS,
  });
  await signedIn.close();
  expect(listed.statusCode).toBe(200);
  expect(listed.json()).toEqual({ revisions: [] });
});
