import type {
  SubmissionValues,
  ValidationConfig,
} from "@govtech-bb/form-types";
import type { RuleRunner } from "../types";

interface FileEntry {
  name: string;
  size: number;
  type?: string;
}

/**
 * What a client sends when the browser could not type the file at all — an
 * extensionless scan, an unrecognised document. It means "unknown binary", NOT
 * a claim about the content, so it is never evidence that a file is allowed:
 * an unverified upload has to earn acceptance on its extension instead.
 *
 * Shared so the browser-side pre-check and the API's presign gate agree on
 * which value carries that meaning — if they drift, a file one accepts the
 * other refuses.
 */
export const UNVERIFIED_CONTENT_TYPE = "application/octet-stream";

// A submitted file value is client-supplied JSON, so an entry can be anything.
// One that is not a file (`"x"`, `null`, `{}`) fails the rule instead of
// throwing: `toFiles` returns null for it.
const isFileEntry = (v: unknown): v is FileEntry => {
  const f = v as Partial<FileEntry> | null;
  return (
    typeof f?.name === "string" &&
    typeof f.size === "number" &&
    (f.type === undefined || typeof f.type === "string")
  );
};

const toFiles = (v: unknown): FileEntry[] | null => {
  if (!Array.isArray(v)) return [];
  return v.every(isFileEntry) ? v : null;
};

// The bare, dotless, lowercase extension of a filename ("doc.PDF" -> "pdf").
const extOf = (name: string): string => {
  const parts = name.split(".");
  return parts.length > 1 ? parts[parts.length - 1]!.toLowerCase() : "";
};

// An allowed entry may be authored as a MIME type ("application/pdf"), a dotted
// extension (".pdf"), or a bare extension ("pdf"). Reduce it to a bare dotless
// token so it can be compared against a file's extension regardless of how the
// recipe wrote it.
const toBareExt = (allowed: string): string => {
  const lower = allowed.toLowerCase();
  if (lower.includes("/")) return lower.slice(lower.indexOf("/") + 1); // MIME subtype
  return lower.startsWith(".") ? lower.slice(1) : lower;
};

// Extensions that name the same type. `image/jpeg` reduces to "jpeg", but most
// JPEG files are named ".jpg", so without this an untyped `photo.jpg` was
// refused while `photo.jpeg` passed (#2708).
const SAME_TYPE_EXTS: Record<string, string[]> = {
  jpeg: ["jpeg", "jpg"],
  jpg: ["jpeg", "jpg"],
};

const toBareExts = (allowed: string): string[] => {
  const ext = toBareExt(allowed);
  return SAME_TYPE_EXTS[ext] ?? [ext];
};

// Typed with `allValues` OPTIONAL rather than as a bare RuleRunner: this rule
// reads nothing from the surrounding form state, and its two direct callers —
// the browser pre-check and the API presign gate — validate a single file with
// no such state to pass. Still assignable where RULE_REGISTRY wants a
// RuleRunner, so the registry keeps calling it with the form state.
export const fileTypesRunner: (
  value: unknown,
  config: ValidationConfig,
  allValues?: SubmissionValues,
) => string | null = (value, config) => {
  const allowed = config.value as string[];
  if (!Array.isArray(allowed)) return null;
  const msg = config.error ?? `Allowed file types: ${allowed.join(", ")}`;
  // A file is accepted when its extension matches an allowed entry (after
  // normalising MIME / dotted / dotless forms to a bare extension) OR its
  // browser-reported MIME type matches an allowed MIME entry verbatim. Matching
  // the extension covers the common case where `file.type` is empty.
  const allowedExts = new Set(allowed.flatMap(toBareExts));
  const allowedMimes = new Set(allowed.map((t) => t.toLowerCase()));
  const files = toFiles(value);
  if (files === null) return msg;
  for (const file of files) {
    const ext = extOf(file.name);
    const mime = (file.type ?? "").toLowerCase();
    if (!allowedExts.has(ext) && !(mime !== "" && allowedMimes.has(mime))) {
      return msg;
    }
  }
  return null;
};

export const itemMaxSizeRunner: RuleRunner = (value, config) => {
  const maxBytes = config.value as number;
  const msg = config.error ?? `Each file must be at most ${maxBytes} bytes`;
  const files = toFiles(value);
  if (files === null) return msg;
  for (const file of files) {
    if (file.size > maxBytes) return msg;
  }
  return null;
};

export const maxSizeRunner: RuleRunner = (value, config) => {
  const maxBytes = config.value as number;
  const msg =
    config.error ?? `Total file size must be at most ${maxBytes} bytes`;
  const files = toFiles(value);
  if (files === null) return msg;
  const total = files.reduce((sum, f) => sum + f.size, 0);
  return total <= maxBytes ? null : msg;
};
