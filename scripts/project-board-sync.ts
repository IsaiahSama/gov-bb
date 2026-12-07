// Board automation for the Platform Team project (#7), and for v2-rewrite
// issues the Platform Upgrade to Version 2 API project (#28). See
// docs/superpowers/specs/2026-05-29-board-label-automation-design.md
import { readFileSync } from "node:fs";

export type Status =
  | "Backlog"
  | "Ready"
  | "In progress"
  | "In review"
  | "Done"
  | "Closed";
export type ExclusiveLabel = "ready" | "progressing";

export type Action =
  | { type: "ensureOnBoard" }
  | { type: "setStatus"; status: Status }
  | { type: "removeLabel"; label: ExclusiveLabel }
  | { type: "assignIfUnassigned"; login: string }
  | { type: "closeIssue" }
  | { type: "removeFromBoard" };

export type Board = "platform" | "v2";

export interface IssuePlan {
  issue: number;
  // Board that ensureOnBoard/setStatus act on; absent means "platform".
  // removeFromBoard always targets the platform board.
  board?: Board;
  actions: Action[];
}

export type SyncInput =
  | {
      eventName: "issues";
      action: string;
      issueNumber: number;
      labelName?: string;
      // Reason an issue was closed: "completed", "not_planned", "duplicate",
      // or absent. Only present on `closed` events.
      stateReason?: string;
      title?: string;
      labels?: string[];
    }
  | {
      eventName: "pull_request";
      action: string;
      merged?: boolean;
      baseRef?: string;
      linkedIssues?: number[];
      // Linked issues that isExcluded() routes to the v2 board.
      excludedIssues?: number[];
      // PR author login; absent for bot authors, which we never assign.
      prAuthor?: string;
    };

// Trunk-based: PRs merge into main; sandbox/staging/prod are deploy pointers.
// v2-rewrite is the long-lived v2 trunk, so merging into it finishes v2 work.
const MERGE_TARGETS = new Set(["main", "v2-rewrite"]);

// v2-rewrite work is tracked on its own project, so it moves there instead.
const EXCLUDED_LABEL = "v2-rewrite";
const EXCLUDED_TITLE = /v2[- ]rewrite/i;

export function isExcluded(title: string, labels: string[]): boolean {
  return EXCLUDED_TITLE.test(title) || labels.includes(EXCLUDED_LABEL);
}

/**
 * Pure: maps a normalized event to an ordered per-issue action plan. Excluded
 * issues get the same plan on the v2 board, and lose any platform-board card.
 */
export function decideActions(input: SyncInput): IssuePlan[] {
  if (
    input.eventName === "issues" &&
    input.action === "labeled" &&
    input.labelName === EXCLUDED_LABEL
  ) {
    return [
      {
        issue: input.issueNumber,
        board: "v2",
        actions: [{ type: "removeFromBoard" }, { type: "ensureOnBoard" }],
      },
    ];
  }
  const excluded =
    input.eventName === "issues"
      ? isExcluded(input.title ?? "", input.labels ?? [])
        ? [input.issueNumber]
        : []
      : (input.excludedIssues ?? []);
  return planActions(input).map((plan) =>
    excluded.includes(plan.issue)
      ? {
          issue: plan.issue,
          board: "v2",
          actions: plan.actions.flatMap((a): Action[] =>
            a.type === "ensureOnBoard" ? [{ type: "removeFromBoard" }, a] : [a],
          ),
        }
      : plan,
  );
}

function planActions(input: SyncInput): IssuePlan[] {
  if (input.eventName === "issues") {
    const issue = input.issueNumber;
    if (input.action === "opened") {
      return [
        {
          issue,
          actions: [
            { type: "ensureOnBoard" },
            { type: "setStatus", status: "Backlog" },
          ],
        },
      ];
    }
    if (input.action === "labeled") {
      if (input.labelName === "ready") {
        return [
          {
            issue,
            actions: [
              { type: "removeLabel", label: "progressing" },
              { type: "ensureOnBoard" },
              { type: "setStatus", status: "Ready" },
            ],
          },
        ];
      }
      if (input.labelName === "progressing") {
        return [
          {
            issue,
            actions: [
              { type: "removeLabel", label: "ready" },
              { type: "ensureOnBoard" },
              { type: "setStatus", status: "In progress" },
            ],
          },
        ];
      }
    }
    // Closing an issue as *completed* moves it to Done — idempotent with the
    // PR-merge path, which closes the issue as completed and also sets Done.
    // Any other close (not_planned, duplicate, or no reason) moves it to the
    // Closed column instead.
    if (input.action === "closed") {
      const status: Status =
        input.stateReason === "completed" ? "Done" : "Closed";
      return [
        {
          issue,
          actions: [{ type: "ensureOnBoard" }, { type: "setStatus", status }],
        },
      ];
    }
    return [];
  }

  // pull_request
  const linked = input.linkedIssues ?? [];
  if (linked.length === 0) return [];

  if (["opened", "reopened", "ready_for_review"].includes(input.action)) {
    return linked.map((issue): IssuePlan => ({
      issue,
      actions: [
        { type: "ensureOnBoard" },
        { type: "setStatus", status: "In review" },
      ],
    }));
  }

  if (
    input.action === "closed" &&
    input.merged &&
    MERGE_TARGETS.has(input.baseRef ?? "")
  ) {
    const prAuthor = input.prAuthor;
    return linked.map((issue): IssuePlan => ({
      issue,
      actions: [
        { type: "ensureOnBoard" },
        { type: "setStatus", status: "Done" },
        { type: "removeLabel", label: "progressing" },
        ...(prAuthor
          ? [{ type: "assignIfUnassigned", login: prAuthor } as const]
          : []),
        { type: "closeIssue" },
      ],
    }));
  }

  return [];
}

const API = "https://api.github.com";
const PROJECT_OWNER = "govtech-bb";
const PROJECT_NUMBERS: Record<Board, number> = { platform: 7, v2: 28 };

type FetchFn = typeof fetch;

/** Minimal GraphQL client over fetch. Throws on transport or GraphQL errors. */
export async function gql<T>(
  query: string,
  variables: Record<string, unknown>,
  token: string,
  f: FetchFn = fetch,
): Promise<T> {
  const res = await f(`${API}/graphql`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "User-Agent": "platform-board-bot",
    },
    body: JSON.stringify({ query, variables }),
  });
  let json: { data?: T; errors?: { message: string }[] };
  try {
    json = (await res.json()) as { data?: T; errors?: { message: string }[] };
  } catch {
    throw new Error(`GraphQL HTTP ${res.status} (response body was not JSON)`);
  }
  if (json.errors?.length)
    throw new Error(json.errors.map((e) => e.message).join("; "));
  if (!res.ok || !json.data) throw new Error(`GraphQL HTTP ${res.status}`);
  return json.data;
}

interface ProjectMeta {
  projectId: string;
  statusFieldId: string;
  optionIds: Record<Status, string>;
}

export async function resolveProjectMeta(
  token: string,
  f: FetchFn = fetch,
  board: Board = "platform",
): Promise<ProjectMeta> {
  const data = await gql<{
    organization: {
      projectV2: {
        id: string;
        field: { id: string; options: { id: string; name: string }[] };
      };
    };
  }>(
    `query($org:String!,$num:Int!){
      organization(login:$org){ projectV2(number:$num){
        id
        field(name:"Status"){ ... on ProjectV2SingleSelectField { id options { id name } } }
      } }
    }`,
    { org: PROJECT_OWNER, num: PROJECT_NUMBERS[board] },
    token,
    f,
  );
  const field = data.organization.projectV2.field;
  const byName = (name: Status): string => {
    const opt = field.options.find((o) => o.name === name);
    if (!opt) throw new Error(`Status option not found on board: "${name}"`);
    return opt.id;
  };
  return {
    projectId: data.organization.projectV2.id,
    statusFieldId: field.id,
    optionIds: {
      Backlog: byName("Backlog"),
      Ready: byName("Ready"),
      "In progress": byName("In progress"),
      "In review": byName("In review"),
      Done: byName("Done"),
      // The v2 board has no Closed column; any close lands in Done there.
      Closed: byName(board === "v2" ? "Done" : "Closed"),
    },
  };
}

/** Looks up the issue's node id and its item on this board, if any. */
async function findItem(
  owner: string,
  repo: string,
  issue: number,
  meta: Pick<ProjectMeta, "projectId">,
  token: string,
  f: FetchFn = fetch,
): Promise<{ issueId: string; itemId?: string }> {
  const data = await gql<{
    repository: {
      issue: {
        id: string;
        projectItems: { nodes: { id: string; project: { id: string } }[] };
      };
    };
  }>(
    `query($owner:String!,$repo:String!,$num:Int!){
      repository(owner:$owner,name:$repo){ issue(number:$num){
        id projectItems(first:50){ nodes { id project { id } } }
      } }
    }`,
    { owner, repo, num: issue },
    token,
    f,
  );
  return {
    issueId: data.repository.issue.id,
    itemId: data.repository.issue.projectItems.nodes.find(
      (n) => n.project.id === meta.projectId,
    )?.id,
  };
}

/** Returns the issue's project item id, adding it to the board if missing. */
async function ensureItem(
  owner: string,
  repo: string,
  issue: number,
  meta: ProjectMeta,
  token: string,
  f: FetchFn = fetch,
): Promise<string> {
  const { issueId, itemId } = await findItem(
    owner,
    repo,
    issue,
    meta,
    token,
    f,
  );
  if (itemId) return itemId;
  const added = await gql<{ addProjectV2ItemById: { item: { id: string } } }>(
    `mutation($project:ID!,$content:ID!){ addProjectV2ItemById(input:{projectId:$project,contentId:$content}){ item { id } } }`,
    { project: meta.projectId, content: issueId },
    token,
    f,
  );
  return added.addProjectV2ItemById.item.id;
}

/** Deletes the issue's card from this board; a no-op when it has none. */
export async function removeFromBoard(
  owner: string,
  repo: string,
  issue: number,
  meta: Pick<ProjectMeta, "projectId">,
  token: string,
  f: FetchFn = fetch,
): Promise<void> {
  const { itemId } = await findItem(owner, repo, issue, meta, token, f);
  if (!itemId) return;
  await gql(
    `mutation($project:ID!,$item:ID!){ deleteProjectV2Item(input:{projectId:$project,itemId:$item}){ deletedItemId } }`,
    { project: meta.projectId, item: itemId },
    token,
    f,
  );
}

async function setStatus(
  itemId: string,
  status: Status,
  meta: ProjectMeta,
  token: string,
  f: FetchFn = fetch,
): Promise<void> {
  await gql(
    `mutation($project:ID!,$item:ID!,$field:ID!,$opt:String!){
      updateProjectV2ItemFieldValue(input:{projectId:$project,itemId:$item,fieldId:$field,value:{singleSelectOptionId:$opt}}){ projectV2Item { id } }
    }`,
    {
      project: meta.projectId,
      item: itemId,
      field: meta.statusFieldId,
      opt: meta.optionIds[status],
    },
    token,
    f,
  );
}

async function rest(
  method: string,
  path: string,
  token: string,
  body?: unknown,
  f: FetchFn = fetch,
): Promise<Response> {
  return f(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "platform-board-bot",
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
}

export async function removeLabel(
  owner: string,
  repo: string,
  issue: number,
  label: ExclusiveLabel,
  token: string,
  f: FetchFn = fetch,
): Promise<void> {
  const res = await rest(
    "DELETE",
    `/repos/${owner}/${repo}/issues/${issue}/labels/${label}`,
    token,
    undefined,
    f,
  );
  if (!res.ok && res.status !== 404)
    throw new Error(`removeLabel ${label} on #${issue}: HTTP ${res.status}`);
}

/** Assigns `login` to the issue, but only when it has no assignees yet. */
export async function assignIfUnassigned(
  owner: string,
  repo: string,
  issue: number,
  login: string,
  token: string,
  f: FetchFn = fetch,
): Promise<void> {
  const res = await rest(
    "GET",
    `/repos/${owner}/${repo}/issues/${issue}`,
    token,
    undefined,
    f,
  );
  if (!res.ok)
    throw new Error(`assignIfUnassigned read #${issue}: HTTP ${res.status}`);
  const data = (await res.json()) as { assignees?: { login: string }[] };
  if (data.assignees && data.assignees.length > 0) return;
  const add = await rest(
    "POST",
    `/repos/${owner}/${repo}/issues/${issue}/assignees`,
    token,
    { assignees: [login] },
    f,
  );
  if (!add.ok)
    throw new Error(
      `assignIfUnassigned ${login} on #${issue}: HTTP ${add.status}`,
    );
}

export async function closeIssue(
  owner: string,
  repo: string,
  issue: number,
  token: string,
  f: FetchFn = fetch,
): Promise<void> {
  // Close explicitly as "completed" so the resulting `issues.closed` event maps
  // to Done (not the Closed column, where any non-completed close now lands).
  const res = await rest(
    "PATCH",
    `/repos/${owner}/${repo}/issues/${issue}`,
    token,
    { state: "closed", state_reason: "completed" },
    f,
  );
  if (!res.ok) throw new Error(`closeIssue #${issue}: HTTP ${res.status}`);
}

/** Executes a per-issue plan in order. */
async function apply(
  owner: string,
  repo: string,
  plans: IssuePlan[],
  token: string,
  f: FetchFn = fetch,
): Promise<void> {
  const metas: Partial<Record<Board, ProjectMeta>> = {};
  const metaFor = async (board: Board): Promise<ProjectMeta> =>
    (metas[board] ??= await resolveProjectMeta(token, f, board));
  for (const plan of plans) {
    const meta = await metaFor(plan.board ?? "platform");
    let itemId: string | undefined;
    for (const action of plan.actions) {
      switch (action.type) {
        case "ensureOnBoard":
          itemId = await ensureItem(owner, repo, plan.issue, meta, token, f);
          break;
        case "setStatus":
          if (!itemId)
            itemId = await ensureItem(owner, repo, plan.issue, meta, token, f);
          await setStatus(itemId, action.status, meta, token, f);
          break;
        case "removeLabel":
          await removeLabel(owner, repo, plan.issue, action.label, token, f);
          break;
        case "assignIfUnassigned":
          await assignIfUnassigned(
            owner,
            repo,
            plan.issue,
            action.login,
            token,
            f,
          );
          break;
        case "closeIssue":
          await closeIssue(owner, repo, plan.issue, token, f);
          break;
        case "removeFromBoard":
          await removeFromBoard(
            owner,
            repo,
            plan.issue,
            await metaFor("platform"),
            token,
            f,
          );
          break;
      }
    }
    console.log(
      `#${plan.issue} (${plan.board ?? "platform"}): ${plan.actions.map((a) => a.type).join(", ")}`,
    );
  }
}

const CLOSING_REF =
  /\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi;

/** Pure: same-repo issue numbers a PR body names with a closing keyword. */
export function parseClosingRefs(body: string): number[] {
  return [...new Set([...body.matchAll(CLOSING_REF)].map((m) => +m[1]))];
}

interface LinkedIssue {
  number: number;
  title: string;
  labels: { nodes: { name: string }[] };
}

/**
 * Reads a PR's closing-keyword issue references, flagging excluded ones.
 * GitHub only links closing keywords on PRs into the default branch, so for
 * any other base pass `body` and its `Closes #N` refs are read here instead.
 */
export async function closingIssues(
  owner: string,
  repo: string,
  pr: number,
  body: string | undefined,
  token: string,
  f: FetchFn = fetch,
): Promise<{ linkedIssues: number[]; excludedIssues: number[] }> {
  const data = await gql<{
    repository: {
      pullRequest: { closingIssuesReferences: { nodes: LinkedIssue[] } };
    };
  }>(
    `query($owner:String!,$repo:String!,$num:Int!){
      repository(owner:$owner,name:$repo){ pullRequest(number:$num){ closingIssuesReferences(first:50){ nodes { number title labels(first:50){ nodes { name } } } } } }
    }`,
    { owner, repo, num: pr },
    token,
    f,
  );
  const nodes = data.repository.pullRequest.closingIssuesReferences.nodes;
  for (const num of parseClosingRefs(body ?? "")) {
    if (nodes.some((n) => n.number === num)) continue;
    try {
      const found = await gql<{
        repository: { issueOrPullRequest: Partial<LinkedIssue> | null };
      }>(
        `query($owner:String!,$repo:String!,$num:Int!){
          repository(owner:$owner,name:$repo){ issueOrPullRequest(number:$num){ ... on Issue { number title labels(first:50){ nodes { name } } } } }
        }`,
        { owner, repo, num },
        token,
        f,
      );
      // A PR number resolves to an empty object (no Issue fragment match).
      const issue = found.repository.issueOrPullRequest;
      if (issue?.number) nodes.push(issue as LinkedIssue);
    } catch (err) {
      // A typo'd ref shouldn't sink the run for the real ones.
      console.log(`Skipping #${num}: ${(err as Error).message}`);
    }
  }
  return {
    linkedIssues: nodes.map((n) => n.number),
    excludedIssues: nodes
      .filter((n) =>
        isExcluded(
          n.title,
          n.labels.nodes.map((l) => l.name),
        ),
      )
      .map((n) => n.number),
  };
}

async function main(): Promise<void> {
  const eventName = process.env.GITHUB_EVENT_NAME;
  const token = process.env.GITHUB_TOKEN;
  const repository = process.env.GITHUB_REPOSITORY;
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!token || !repository || !eventPath || !eventName) {
    console.error(
      "Missing required env: GITHUB_TOKEN, GITHUB_REPOSITORY, GITHUB_EVENT_PATH, GITHUB_EVENT_NAME",
    );
    process.exit(1);
  }
  if (eventName !== "issues" && eventName !== "pull_request") {
    console.log(`Unhandled event "${eventName}"; skipping.`);
    return;
  }
  const [owner, repo] = repository.split("/");
  const payload = JSON.parse(readFileSync(eventPath, "utf8"));

  let input: SyncInput;
  if (eventName === "issues") {
    input = {
      eventName,
      action: payload.action,
      issueNumber: payload.issue.number,
      labelName: payload.label?.name,
      stateReason: payload.issue.state_reason,
      title: payload.issue.title,
      labels: payload.issue.labels.map((l: { name: string }) => l.name),
    };
  } else {
    const pr = payload.pull_request;
    const { linkedIssues, excludedIssues } = await closingIssues(
      owner,
      repo,
      pr.number,
      pr.base.ref === payload.repository.default_branch ? undefined : pr.body,
      token,
    );
    input = {
      eventName,
      action: payload.action,
      merged: pr.merged,
      baseRef: pr.base.ref,
      linkedIssues,
      excludedIssues,
      prAuthor: pr.user?.type === "Bot" ? undefined : pr.user?.login,
    };
  }

  const plans = decideActions(input);
  if (plans.length === 0) {
    console.log(`No board actions for ${eventName}.${input.action}`);
    return;
  }
  await apply(owner, repo, plans, token);
}

// Only run main() when executed directly, not when imported by tests.
// Root package.json has no `"type": "module"`, so this file runs as CJS
// under both ts-jest and tsx — `require.main === module` works.
//
// This was `process.env.GITHUB_EVENT_NAME`, which reads as "only under GitHub
// Actions" but is set on EVERY Actions step — including the one that runs this
// repo's tests. So it passed in exactly the case it was written to block: the
// spec imports this module, main() runs for real, finds no GITHUB_TOKEN, and
// process.exit(1) kills the job after all 56 tests have already passed. It held
// locally, where GITHUB_EVENT_NAME is unset, which is why it looked right.
// "Am I in CI" cannot answer this; "am I the thing being run" can.
if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
