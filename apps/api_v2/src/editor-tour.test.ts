/**
 * The editor's guided tour starts only for someone who hasn't finished it
 * (#4076): `GET /editor/me` says when they did, and `POST /editor/me/tour`
 * records it, for the caller only, once.
 */

import { sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Database } from "./db";
import { UserId, type Employee } from "./modules/auth";
import { ContentStoreUnavailable } from "./modules/page";
import { err } from "./modules/result";
import {
  createTestApp,
  createTestDb,
  registerEmployees,
  requestAs,
  sessionsFor,
  TEST_EDITOR,
  TEST_EMPLOYEE,
  TEST_HTTP_CONFIG,
} from "./test-db";

/** A signed-in employee with no role but the default one, as after their first sign-in. */
const NEWCOMER: Employee = {
  id: UserId.parse("newcomer-test"),
  email: "newcomer@govtech.bb",
  name: "Test newcomer",
  roles: [],
};

let app: FastifyInstance;
let db: Database;
let close: () => Promise<void>;

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  await registerEmployees(db, [NEWCOMER]);
  app = await createTestApp(db, {
    sessions: sessionsFor([TEST_EMPLOYEE, TEST_EDITOR, NEWCOMER]),
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  await close();
});

const me = async (employee: Employee) =>
  (await requestAs(app, employee, { url: "/editor/me" })).json<{
    tourCompletedAt: string | null;
  }>().tourCompletedAt;

const finish = (employee: Employee) =>
  requestAs(app, employee, { method: "POST", url: "/editor/me/tour" });

const stored = async () =>
  (
    await db.execute<{ id: string; at: string | null }>(
      sql`select id, tour_completed_at::text as at from auth_user order by id`,
    )
  ).rows;

describe("the editor tour", () => {
  it("is not finished for someone who has just signed in", async () => {
    expect(await me(NEWCOMER)).toBeNull();
  });

  it("is finished from the first call, for someone with no role but the default one", async () => {
    const before = Date.now();

    const response = await finish(NEWCOMER);

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe("");
    const at = await me(NEWCOMER);
    expect(at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    expect(Date.parse(at ?? "")).toBeGreaterThanOrEqual(before - 1000);
    expect(Date.parse(at ?? "")).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it("keeps the first time when it is finished again", async () => {
    await finish(NEWCOMER);
    const first = await me(NEWCOMER);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect((await finish(NEWCOMER)).statusCode).toBe(204);

    expect(await me(NEWCOMER)).toBe(first);
  });

  it("changes only the caller's row", async () => {
    const before = await stored();
    expect(before.length).toBeGreaterThan(2);
    expect(before.every((row) => row.at === null)).toBe(true);

    await finish(TEST_EDITOR);

    expect(await stored()).toEqual(
      before.map((row) =>
        row.id === TEST_EDITOR.id ? { ...row, at: expect.any(String) } : row,
      ),
    );
    expect(await me(TEST_EDITOR)).not.toBeNull();
    expect(await me(TEST_EMPLOYEE)).toBeNull();
    expect(await me(NEWCOMER)).toBeNull();
  });

  it("refuses a caller with no session, and records nothing", async () => {
    const before = await stored();

    for (const request of [
      { method: "POST" as const, url: "/editor/me/tour" },
      { method: "GET" as const, url: "/editor/me" },
    ]) {
      const response = await app.inject({
        ...request,
        headers: { origin: TEST_HTTP_CONFIG.editorOrigin },
      });
      expect(response.statusCode, request.method).toBe(401);
      expect(response.json(), request.method).toEqual({
        error: "unauthenticated",
      });
    }
    expect(await stored()).toEqual(before);
  });

  it("refuses a request from another origin, as every editor write does", async () => {
    const response = await requestAs(app, NEWCOMER, {
      method: "POST",
      url: "/editor/me/tour",
      headers: { origin: "https://elsewhere.example" },
    });

    expect(response.statusCode).toBe(403);
    expect(await me(NEWCOMER)).toBeNull();
  });
});

describe("when the tour can't be read or recorded", () => {
  it("answers 500 rather than a time it doesn't know, and says nothing of why", async () => {
    const broken = await createTestApp(db, {
      sessions: sessionsFor([NEWCOMER]),
      tour: {
        completedAt: async () =>
          err(
            new ContentStoreUnavailable("tourCompletedAt", new Error("down")),
          ),
        complete: async () =>
          err(new ContentStoreUnavailable("completeTour", new Error("down"))),
      },
    });
    try {
      for (const request of [
        { method: "GET" as const, url: "/editor/me" },
        { method: "POST" as const, url: "/editor/me/tour" },
      ]) {
        const response = await requestAs(broken, NEWCOMER, request);
        expect(response.statusCode, request.method).toBe(500);
        expect(response.json(), request.method).toEqual({
          error: "internal_error",
        });
      }
    } finally {
      await broken.close();
    }
  });
});
