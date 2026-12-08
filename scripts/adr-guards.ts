// Parses the ADRs in docs/decisions/ and renders their index (README.md).
// Every ADR must carry a status line, so a reader can tell a live decision
// from a historical one (ADR 0136).

export const STATUS_KINDS = [
  "Proposed",
  "Accepted",
  "Deferred",
  "Superseded",
  "Deprecated",
] as const;

export type StatusKind = (typeof STATUS_KINDS)[number];

export type Adr = {
  file: string;
  number: string;
  title: string;
  status: string;
  kind: StatusKind;
};

const FILE_NAME = /^(\d{4})-.+\.md$/;

/**
 * The status text, from the first of these before the first other `##`
 * section: `**Status:** X`, `Status: X`, or a `## Status` heading with X on
 * the next non-empty line.
 */
export function findStatus(text: string): string | undefined {
  const lines = text.split("\n").map((l) => l.trim());
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s+status\s*$/i.test(line)) {
      return lines.slice(i + 1).find((l) => l !== "") || undefined;
    }
    if (line.startsWith("## ")) return undefined;
    const inline = /^(?:\*\*Status:\*\*|Status:)\s*(.+)$/.exec(line);
    if (inline) return inline[1];
  }
  return undefined;
}

export function parseAdr(file: string, text: string): Adr | string {
  const name = FILE_NAME.exec(file);
  if (!name) return `${file}: file name must be NNNN-slug.md`;

  const heading = /^#\s+(.+)$/m.exec(text);
  if (!heading) return `${file}: no "# " title heading`;
  const title = heading[1].replace(/^\d{4}\s*[.:—–-]\s*/, "").trim();

  const status = findStatus(text);
  if (!status) {
    return `${file}: no status line. Add "**Status:** Accepted" (or Proposed, Deferred, Superseded, Deprecated) under the title`;
  }
  const word = /^[A-Za-z]+/.exec(status.replace(/\*/g, ""))?.[0] ?? "";
  const kind = STATUS_KINDS.find((k) => k.toLowerCase() === word.toLowerCase());
  if (!kind) {
    return `${file}: status "${status}" must start with one of ${STATUS_KINDS.join(", ")}`;
  }

  return { file, number: name[1], title, status, kind };
}

// #3953 restored the ADRs that #3120 blanket-deprecated, giving each exactly one
// scope (or "applies to v2") so a v1 rule is never read as v2 guidance (ADR
// 0136). Each scope is recognised by a distinctive phrase from its status line.
// The markers are deliberately specific so they can't overlap: the trailing
// backtick separates `apps/form_builder` from `apps/form_builder_api`, and "until
// submissions move" (api v1) is distinct from "must meet the same rule" (api v1
// security). Add a new scope here as the convention grows.
const RESTORED_SCOPES: { key: string; marker: string }[] = [
  { key: "form_builder_api", marker: "for `apps/form_builder_api`" },
  { key: "form_builder", marker: "for `apps/form_builder`" },
  { key: "api v1", marker: "until submissions move to api_v2" },
  { key: "api v1 security", marker: "api_v2 must meet the same rule" },
  { key: "landing static markdown", marker: "for landing's static markdown" },
  { key: "v1 recipe files", marker: "for v1's recipe files" },
  { key: "applies to v2", marker: "It applies to v2 work too" },
];

/**
 * A restored ADR (status `Accepted (restored …)`) must carry exactly one scope
 * (#4058). Returns an error when it carries none (unscoped) or more than one,
 * so a later edit can't silently break the partition #3953 established. Returns
 * undefined for a non-restored ADR (the scope convention doesn't apply) or a
 * well-scoped one.
 */
export function checkRestoredScope(adr: Adr): string | undefined {
  if (!/^Accepted \(restored/i.test(adr.status.replace(/\*/g, "").trim())) {
    return undefined;
  }
  const matched = RESTORED_SCOPES.filter((s) => adr.status.includes(s.marker));
  const scopeList = RESTORED_SCOPES.map((s) => s.key).join(", ");
  if (matched.length === 0) {
    return `${adr.file}: a restored ADR must carry exactly one scope (one of: ${scopeList}); found none`;
  }
  if (matched.length > 1) {
    return `${adr.file}: a restored ADR must carry exactly one scope; found ${matched.length} (${matched
      .map((m) => m.key)
      .join(", ")})`;
  }
  return undefined;
}

/**
 * Parses every ADR and renders the index. `readme` is the committed README
 * ("" if it is missing): when given, a README that differs from the index is
 * an error. Leave it out to only build the index.
 */
export function checkAdrs(
  files: { name: string; text: string }[],
  readme?: string,
): { index: string; errors: string[] } {
  const adrs: Adr[] = [];
  const errors: string[] = [];
  for (const { name, text } of files) {
    const result = parseAdr(name, text);
    if (typeof result === "string") errors.push(result);
    else adrs.push(result);
  }
  // Every restored ADR (#3953) must carry exactly one scope (#4058).
  for (const adr of adrs) {
    const scopeErr = checkRestoredScope(adr);
    if (scopeErr) errors.push(scopeErr);
  }
  // A guard that inspects nothing passes (#504), so finding no ADRs is an error.
  if (files.length === 0) {
    errors.push("no ADRs found: the guard inspected nothing");
  }

  const index = renderIndex(adrs);
  if (errors.length === 0 && readme !== undefined && readme !== index) {
    errors.push(
      "docs/decisions/README.md is out of date. Run `pnpm adr-index` and commit it",
    );
  }
  return { index, errors };
}

function supersededBy(status: string): string {
  // A root ADR shows as its number; anything else (another ADR series)
  // shows as its link text.
  const match =
    /Superseded by \[(?:ADR )?(\d{4})\b|Superseded by \[([^\]]+)\]/i.exec(
      status,
    );
  return match ? (match[1] ?? match[2]) : "";
}

export function renderIndex(adrs: Adr[]): string {
  const sorted = [...adrs].sort((a, b) => a.number.localeCompare(b.number));
  const out = [
    "# Architecture decision records",
    "",
    "<!-- Generated by scripts/adr-index.ts. Do not edit by hand: run `pnpm adr-index`. -->",
    "",
    "Each file records one decision: its context, what was decided and what follows.",
    "A new ADR takes the next free number when it merges, and an ADR that stops",
    "applying is marked Deprecated, never deleted ([ADR 0136](0136-adr-numbers-are-unique-and-deprecated-adrs-stay.md)).",
    "editor_v2 keeps its own series in [apps/editor_v2/docs/decisions](../../apps/editor_v2/docs/decisions/).",
    "",
    "Every ADR needs a status line under its title, for example `**Status:** Accepted`.",
    "After you add an ADR or change a status, run `pnpm adr-index` to update this",
    "file. CI (`pnpm validate-adrs`) fails if a status is missing or this file is out of date.",
    "If this file conflicts in a merge, don't resolve it by hand: run `pnpm adr-index` again.",
  ];

  for (const kind of STATUS_KINDS) {
    const group = sorted.filter((a) => a.kind === kind);
    if (group.length === 0) continue;
    const showBy = kind === "Superseded";
    out.push("", `## ${kind}`, "");
    out.push(
      showBy ? "| ADR | Decision | Superseded by |" : "| ADR | Decision |",
    );
    out.push(showBy ? "| --- | --- | --- |" : "| --- | --- |");
    for (const adr of group) {
      const cells = [
        `[${adr.number}](${adr.file})`,
        adr.title.replace(/\\/g, "\\\\").replace(/\|/g, "\\|"),
      ];
      if (showBy) cells.push(supersededBy(adr.status));
      out.push(`| ${cells.join(" | ")} |`);
    }
  }

  return out.join("\n") + "\n";
}
