/**
 * Journey 3 (#3946): a form builder *Services-flow* publish opens a well-formed
 * `Update service:` PR that touches only the test service and keeps the recipe's
 * hand-edited processors.
 *
 * Runs nightly against sandbox and alerts Slack on failure. Like J2 it never
 * gates a deploy — it watches the release path rather than blocking it — and it
 * never merges the PR it opens (a nightly merge to main would deploy every
 * night). Before and after each run it closes the PR and deletes the branch and
 * the checkpoint tags the publish created.
 *
 * DRAFT: this cannot run until the test service fixture (PR #4056) is merged and
 * deployed to sandbox — the builder loads `services/e2e-j3-publish-check.json`,
 * its content page and recipe from the sandbox branch. It is committed now so it
 * is ready. The UI selectors below mirror the Services workspace as mapped for
 * #3946; the first real `workflow_dispatch` run is expected to fine-tune them.
 *
 * The branch-length assertion (#3947, now fixed) guards that the publish branch
 * fits the 63-char preview label for this service — a regression would break the
 * PR preview host and the A11y + smoke gates.
 *
 * The helpers (mintSessionCookie, github, jsonAt, required, baseUrl) are
 * duplicated from journey-2 on purpose: J2 is a working nightly and this keeps
 * the blast radius zero. A shared e2e/helpers/form-builder.ts is a reasonable
 * follow-up once both have settled.
 *
 * Required env (a subset of J2's — J3 never opens the public form, so it needs
 * no PREVIEW_TOKEN or E2E_API_URL):
 *   SMOKE_BASE_URL                    forms base URL (playwright.smoke.config needs it)
 *   E2E_FORM_BUILDER_URL              form builder base URL
 *   E2E_FORM_BUILDER_SESSION_SECRET   the builder's session_secret (base64, 32 bytes)
 *   E2E_FORM_BUILDER_GITHUB_TOKEN     GitHub token with write access to gov-bb
 */
import { createCipheriv, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { expect, test } from "@playwright/test";
import {
  serviceBranchLabel,
  serviceBranchPrefix,
  serviceIdFromServiceBranch,
} from "@govtech-bb/form-types";
import { STEP_TIMEOUT } from "../helpers/smoke";

const SERVICE_ID = "e2e-j3-publish-check";
const FORM_ID = "e2e-j3-publish-check";
const REPO = "govtech-bb/gov-bb";

const MANIFEST_PATH = `services/${SERVICE_ID}.json`;
const RECIPE_PATH = `apps/api/src/forms/form-definitions/recipes/${FORM_ID}.json`;
const CONTENT_PATH = `apps/landing/src/content/${SERVICE_ID}.md`;
// The only files a publish of this service may touch.
const ALLOWED_PATHS = new Set([MANIFEST_PATH, RECIPE_PATH, CONTENT_PATH]);

// publishServiceVersion (apps/form_builder/app/server/services.ts) names the
// branch serviceBranchName(serviceId, versionId) — fitted to the 63-char preview
// label (#3947) — and tags each version `service-checkpoints/<serviceId>/<uuid>`
// (a tag is not a DNS label, so it keeps the full serviceId).
const TAG_PREFIX = `service-checkpoints/${SERVICE_ID}/`;
// Match branches by label, never a raw-serviceId prefix: a long id is truncated
// and hashed in the branch (#3947), so join via the parser as J2 does for Deploy.
const isOurServiceBranch = (branch: string) =>
  serviceIdFromServiceBranch(branch) === serviceBranchLabel(SERVICE_ID);

// The preview host is a single DNS label (<branch> with every "/" → "-"),
// capped at 63 chars (ADR / #2488).
const MAX_PREVIEW_LABEL = 63;

// The publish makes several GitHub calls server-side.
const PUBLISH_TIMEOUT = 60_000;

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Journey 3 needs ${name} to be set`);
  return value;
}

const baseUrl = (name: string) => required(name).replace(/\/+$/, "");

/**
 * The builder's `fb_session` cookie value, in the format
 * apps/form_builder/app/server/session-cipher.server.ts `encrypt` writes and
 * `getSession` reads: AES-256-GCM over the JSON payload, as
 * `base64(iv).base64(authTag).base64(ciphertext)`.
 */
function mintSessionCookie(
  secretBase64: string,
  login: string,
  accessToken: string,
): string {
  const key = Buffer.from(secretBase64, "base64");
  if (key.length !== 32) {
    throw new Error(
      "E2E_FORM_BUILDER_SESSION_SECRET must decode to exactly 32 bytes",
    );
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const payload = JSON.stringify({
    login,
    accessToken,
    // Just past the test's own timeout: a leaked cookie dies with the run.
    expiresAt: Date.now() + 10 * 60_000,
  });
  const ciphertext = Buffer.concat([
    cipher.update(payload, "utf8"),
    cipher.final(),
  ]);
  return [iv, cipher.getAuthTag(), ciphertext]
    .map((b) => b.toString("base64"))
    .join(".");
}

async function github<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${required("E2E_FORM_BUILDER_GITHUB_TOKEN")}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "Content-Type": "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(
      `GitHub ${init.method ?? "GET"} ${path} failed: ${res.status} ${await res.text()}`,
    );
  }
  return (res.status === 204 ? undefined : await res.json()) as T;
}

type Json = Record<string, unknown>;

/** Parse a JSON file from the repo at a given ref. */
async function jsonAt(path: string, ref: string): Promise<Json> {
  const file = await github<{ content: string }>(
    `/repos/${REPO}/contents/${path}?ref=${encodeURIComponent(ref)}`,
  );
  return JSON.parse(Buffer.from(file.content, "base64").toString("utf8"));
}

/**
 * Close every open PR on, and delete, every branch under
 * `serviceBranchPrefix(SERVICE_ID)` (the serviceId may be fitted, #3947), and
 * delete every `service-checkpoints/<serviceId>/*` tag. Runs before
 * the publish too: a crashed run can leave a branch/PR/tag behind, and an open
 * PR would change how the next publish behaves.
 */
async function sweepService(): Promise<void> {
  const [owner] = REPO.split("/");

  const branchRefs = await github<{ ref: string }[]>(
    `/repos/${REPO}/git/matching-refs/heads/${serviceBranchPrefix(SERVICE_ID)}`,
  );
  for (const { ref } of branchRefs) {
    const branch = ref.replace(/^refs\/heads\//, "");
    if (!isOurServiceBranch(branch)) continue;
    const prs = await github<{ number: number }[]>(
      `/repos/${REPO}/pulls?state=open&head=${owner}:${encodeURIComponent(branch)}`,
    );
    for (const pr of prs) {
      await github(`/repos/${REPO}/pulls/${pr.number}`, {
        method: "PATCH",
        body: JSON.stringify({ state: "closed" }),
      });
    }
    await github(`/repos/${REPO}/git/refs/heads/${branch}`, {
      method: "DELETE",
    });
  }

  const tagRefs = await github<{ ref: string }[]>(
    `/repos/${REPO}/git/matching-refs/tags/${TAG_PREFIX}`,
  );
  for (const { ref } of tagRefs) {
    const tag = ref.replace(/^refs\/tags\//, "");
    await github(`/repos/${REPO}/git/refs/tags/${tag}`, { method: "DELETE" });
  }
}

// No trace: it would put the builder session cookie (which signs in as the
// E2E GitHub token) and the preview token into a downloadable artifact. A
// failure still gets its screenshot.
test.use({ trace: "off" });

test.describe("Journey 3 — form builder services publish", () => {
  test.beforeEach(sweepService);
  // afterEach, not a finally: it still runs when the test times out.
  test.afterEach(sweepService);

  test("the Update service PR touches only this service and keeps processors", async ({
    page,
    context,
  }) => {
    test.setTimeout(5 * 60_000);
    const builderUrl = baseUrl("E2E_FORM_BUILDER_URL");
    const token = required("E2E_FORM_BUILDER_GITHUB_TOKEN");
    const { login } = await github<{ login: string }>("/user");
    const serviceTitle = `E2E services publish check ${Date.now()}`;
    const versionName = `E2E ${Date.now()}`;

    await test.step("sign in and open the test service", async () => {
      await context.addCookies([
        {
          name: "fb_session",
          value: mintSessionCookie(
            required("E2E_FORM_BUILDER_SESSION_SECRET"),
            login,
            token,
          ),
          url: builderUrl,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        },
      ]);
      // Key the service by `form:<formId>`, not the bare serviceId. In a fresh
      // context the only row for this service is the one buildServiceRows makes
      // from the form, keyed `form:<formId>`; a bare-serviceId key exists only
      // for a stored localStorage draft, which a new browser has none of. That
      // row has no serviceId, so useServiceState adopts it by formId and loads
      // services/<formId>.json from the base branch.
      await page.goto(
        `${builderUrl}/services?service=form:${FORM_ID}&tab=details`,
      );
      await expect(
        page,
        "the builder rejected the session — does E2E_FORM_BUILDER_SESSION_SECRET match the builder's session_secret?",
      ).toHaveURL(/\/services\?/);
    });

    await test.step("rename the service and save", async () => {
      await page.waitForLoadState("networkidle");
      const name = page.getByLabel("Service name", { exact: true });
      await expect(
        name,
        "the Service name field never became editable — did the service load? (the row is keyed form:<formId>, adopted from the sandbox manifest)",
      ).toBeEditable();
      await name.fill(serviceTitle);
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByText("Changes saved")).toBeVisible({
        timeout: STEP_TIMEOUT,
      });
    });

    const prNumber = await test.step("publish a version", async () => {
      await page.goto(
        `${builderUrl}/services?service=form:${FORM_ID}&tab=publish`,
      );
      await page.waitForLoadState("networkidle");
      await page.getByLabel("Version name").fill(versionName);
      await page.getByRole("button", { name: "Save named version" }).click();
      // Select the version just saved, then open its publication PR.
      await page.getByText(versionName, { exact: true }).click();
      await page.getByRole("button", { name: "Open publication PR" }).click();

      const link = page.getByRole("link", { name: /^GitHub #\d+$/ });
      await expect(link)
        .toBeVisible({ timeout: PUBLISH_TIMEOUT })
        .catch(async (err: unknown) => {
          throw new Error(
            `No publication PR opened. The publish view says:\n${await page.getByRole("main").innerText()}`,
            { cause: err },
          );
        });
      return Number((await link.innerText()).replace(/\D/g, ""));
    });

    await test.step("the PR is scoped to this service", async () => {
      const pr = await github<{
        head: { ref: string; sha: string };
        base: { ref: string };
        title: string;
      }>(`/repos/${REPO}/pulls/${prNumber}`);

      expect(pr.title, "an Update service PR").toContain("Update service:");
      expect(
        isOurServiceBranch(pr.head.ref),
        `${pr.head.ref} is a service-builder branch for ${SERVICE_ID}`,
      ).toBe(true);

      // #3947 (fixed): serviceBranchName fits the label to <=63 chars; this
      // guards against a regression that would break the PR preview host.
      const label = pr.head.ref.replaceAll("/", "-");
      expect(
        label.length,
        `the preview label "${label}" (${label.length} chars) overflows ${MAX_PREVIEW_LABEL}`,
      ).toBeLessThanOrEqual(MAX_PREVIEW_LABEL);

      const files = await github<{ filename: string }[]>(
        `/repos/${REPO}/pulls/${prNumber}/files`,
      );
      const outside = files
        .map((f) => f.filename)
        .filter((f) => !ALLOWED_PATHS.has(f));
      expect(outside, "the PR touches files outside the test service").toEqual(
        [],
      );

      // The rename reached the committed manifest.
      const manifest = await jsonAt(MANIFEST_PATH, pr.head.sha);
      expect(manifest.title, "the published service title").toBe(serviceTitle);

      // The recipe keeps every hand-edited processor and every other field
      // (title/updatedAt aside): a publish rewrites the recipe from the
      // builder's copy, which has dropped processors before (#2409).
      const committed = (await jsonAt(RECIPE_PATH, pr.base.ref)) as Json & {
        processors?: unknown[];
      };
      const published = (await jsonAt(RECIPE_PATH, pr.head.sha)) as Json & {
        processors?: unknown[];
      };
      expect(
        committed.processors?.length ?? 0,
        `the committed ${FORM_ID} recipe has no processors, so this check proves nothing`,
      ).toBeGreaterThan(0);
      const lost = (committed.processors ?? []).filter(
        (p) =>
          !(published.processors ?? []).some((q) => isDeepStrictEqual(p, q)),
      );
      expect(lost, "processors the publish dropped or changed (#2409)").toEqual(
        [],
      );
      expect(
        Object.keys(committed).filter(
          (key) =>
            !["title", "updatedAt"].includes(key) &&
            !isDeepStrictEqual(committed[key], published[key]),
        ),
        "top-level recipe fields the publish dropped or changed (#2409)",
      ).toEqual([]);
    });
  });
});
