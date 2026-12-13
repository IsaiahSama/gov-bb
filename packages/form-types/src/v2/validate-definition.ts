import type { Condition, Expression } from "./expressions";
import { z } from "zod";
import {
  formDefinitionSchema,
  formShapeSchema,
  type FormDefinition,
} from "./form";
import { effectiveId } from "./ids";
import type { LogicAction } from "./logic";
import type { Page } from "./pages";
import type { Processor } from "./processors";
import {
  mergeOverrides,
  questionSchema,
  type Component,
  type ComponentRef,
  type Overrides,
  type Question,
} from "./questions";
import {
  displayReferenceSchema,
  type ContentBlock,
  type displayFormatSchema,
} from "./rich-text";
import { ruleKinds } from "./validation";

/*
 * The definition validator (#90): every check on a v2 definition that needs
 * the whole form, or the registry, in one pure function. The API, CI and
 * editor_v2 all run it, so it touches no I/O and no Node API. ADR 0142 has
 * editor_v2 run it before api_v2 stores a definition.
 *
 * `validateDefinition` never throws and reports every issue it finds, each
 * with a stable `code` and the `path` into the definition where it is.
 * - A definition whose shape doesn't parse reports the schema's issues, code
 *   `schema`, and nothing else: the checks below need its shape. The schema
 *   holds unique option and rule ids per question, and known override keys
 *   (the strict overrides schema, which replaces v1's `checkOverrideKeys`
 *   and keeps logic out of overrides).
 * - Its checks over the whole form are `schema` issues too, each at a path,
 *   and the checks below still run past them: unique ids across the form
 *   (ADR 0020) and keys per scope (`checkIdsAndKeys`), the CAMS connector's
 *   flat keys (`checkCamsFormData`) and `mode` against the pages.
 * - Each component ref is merged with `applyOverrides`' merge. A merge that
 *   fails reports its issues at the override that caused them, or at the
 *   ref when the component itself is at fault. A component is strict, so
 *   one holding logic fails to merge; one that reads an answer is reported.
 * - Every id a reference names resolves to the right kind of element, and
 *   only what runs per entry of a repeating page reads into it (#68, #72).
 * - A display format suits what it shows (rich-text.ts): number and currency
 *   a number, date a date (`today` and `submittedAt` are dates), choice-label
 *   a choice's answer, boolean-label a boolean. An answer is typed by its
 *   question's kind, a calculated value by its `valueType`.
 * - Answers carry no type at runtime, so a condition is checked by the types
 *   of what it reads (#153). A choice reads as its option values: a single
 *   choice of numbers as a number, any other as text. gt, gte, lt and lte
 *   never read text or a boolean; eq and ne never compare text with a date
 *   or time, or an answer with "", which no answer is; and `selected` never
 *   tests a repeated question.
 * - A rule type applies only to the kinds validation.ts's `ruleKinds` gives
 *   it, and a fileTypes entry names an extension or a whole MIME type. A
 *   file question doesn't repeat: `config.multiple` takes several files.
 * - No element sits under itself, no rule hides the review or confirmation
 *   page or skips the review page, and a hidden question sits on a page
 *   that always shows: no enabled rule hides it or skips it. CAMS
 *   catchment routing reads hidden coordinates and a single-choice parish
 *   every applicant sees: neither it nor its page can hide (#82). An
 *   address lookup filling those coordinates fills that parish.
 * - An email recipient other than the bare `{ answer }` receipt gets every
 *   answer and file, so its value holds no answer, directly or through
 *   calculated values, by their expressions or the setValue rules that set
 *   them (#240). A lookup's key may read one: it only picks
 *   one of the lookup's own entries, as the textbook grant's school does.
 *   Each literal a recipient's lookups and coalesces can give as the whole
 *   address is an email address, as the schema checks a fixed recipient:
 *   the API sends only to one (#253). A concat's parts aren't addresses,
 *   so they are deliberately not checked.
 * - A processor field's expression can give the type the API checks it for
 *   on submit: a number for a payment's amount, text for every other field
 *   (#260). It is typed by its shape: a literal, what it reads (its
 *   question's kind or its valueType, with a date or time as the ISO text
 *   it is), or an op's result. One whose shape can't say, such as
 *   a coalesce of a number and text, is not reported.
 * - What the API doesn't serve yet (calculators, and the setValue, error,
 *   goTo and setCompletionEnabled actions) is #10's `checkServable`, not
 *   this.
 *
 * Stored definitions. Each environment's definitions live in its database,
 * so a registry edit that drops or renames a rule or option id turns a
 * stored patch on it into an add. Run this over the stored definitions
 * against the edited registry to find the patches that then can't merge:
 * - A partial patch becomes an add that can't merge: `override-unknown-id`,
 *   or `invalid-override` at the field it lacks.
 * - A patch written as a whole rule or option (as the converter writes every
 *   restated rule) becomes an add that merges, so both rules run. Nothing
 *   here can tell it from a deliberate add. The registry pins its ids to
 *   catch a rename (#71).
 */

/** The registry's v2 components, keyed `components/<name>` (#61). */
export type Registry = Readonly<Record<string, Component>>;

export type DefinitionIssue = {
  code:
    | "schema"
    | "unknown-component"
    | "invalid-component"
    | "invalid-override"
    | "override-unknown-id"
    | "duplicate-id"
    | "component-logic"
    | "unknown-reference"
    | "unknown-option"
    | "unknown-item"
    | "repeat-scope"
    | "bad-scope"
    | "first-page-hidden"
    | "hidden-target"
    | "required-missing"
    | "repeat-continue"
    | "bad-goto"
    | "address-target"
    | "hidden-without-source"
    | "inline-secret"
    | "bad-format"
    | "file-types-missing"
    | "file-repeat"
    | "rule-kind"
    | "layout-cycle"
    | "fixed-page-hidden"
    | "hidden-on-hideable-page"
    | "catchment-target"
    | "ordered-type"
    | "text-date-compare"
    | "selected-repeat"
    | "empty-literal"
    | "bad-file-type"
    | "answer-recipient"
    | "recipient-not-email"
    | "processor-type";
  /** Where the issue is: a path into the definition, as zod's. */
  path: PropertyKey[];
  message: string;
};

type Path = PropertyKey[];
type What = "page" | "question" | "content block" | "calculated value";
// Where a part of an element sits in the definition: for a ref, undefined
// when the part is its component's own.
type Locate = (sub: Path) => Path | undefined;

// An id the form defines.
type Found = {
  what: What;
  path: Path;
  // The repeating page it sits in, or "" for none.
  home: string;
  // Its page's place in the form; -1 for a calculated value.
  at: number;
  page?: Page;
  // An element's question or content block: none for a ref that didn't merge.
  node?: Question | ContentBlock;
  locate?: Locate;
  // What a question's answer or a calculated value is, for a display format.
  valueType?: ValueType;
};

// An answer, calculated value or context read, with the display format it
// shows in, or a `selected` condition.
type Read = {
  id: string;
  what: What | "context";
  scope?: "form" | "current";
  option?: string;
  format?: DisplayFormat["type"];
};

type DisplayFormat = z.infer<typeof displayFormatSchema>;
type ValueType = "string" | "number" | "boolean" | "date" | "time" | "choice";
// The kinds whose answer isn't text (questions.ts).
const kindTypes: Partial<Record<Question["kind"], ValueType>> = {
  number: "number",
  date: "date",
  time: "time",
  boolean: "boolean",
  choice: "choice",
};
const contextTypes: Record<string, ValueType> = {
  today: "date",
  submittedAt: "date",
  submissionReference: "string",
  polyclinic: "string",
};
// What each display format shows (rich-text.ts).
const formatTypes: Record<DisplayFormat["type"], ValueType> = {
  number: "number",
  currency: "number",
  date: "date",
  "choice-label": "choice",
  "boolean-label": "boolean",
};

// Every read in a value (rich text, an expression, a condition), with its
// path.
function* reads(value: unknown, path: Path): Generator<[Read, Path]> {
  if (!value || typeof value !== "object") return;
  const reference = displayReferenceSchema.safeParse(value);
  if (reference.success) {
    const { data } = reference;
    const format = data.format?.type;
    yield [
      "answer" in data
        ? { id: data.answer, what: "question", scope: data.scope, format }
        : "value" in data
          ? {
              id: data.value,
              what: "calculated value",
              scope: data.scope,
              format,
            }
          : { id: data.context, what: "context", format },
      path,
    ];
  } else if ("op" in value && value.op === "selected") {
    const { question, option, scope } = value as Extract<
      Condition,
      { op: "selected" }
    >;
    yield [{ id: question, what: "question", scope, option }, path];
  } else
    for (const [key, child] of Object.entries(value))
      yield* reads(child, [...path, Array.isArray(value) ? Number(key) : key]);
}

type Comparison = Extract<Condition, { left: unknown }>;
// Every comparison in a condition, with its path.
function* comparisons(
  value: unknown,
  path: Path,
): Generator<[Comparison, Path]> {
  if (!value || typeof value !== "object") return;
  if ("left" in value) yield [value as Comparison, path];
  else
    for (const [key, child] of Object.entries(value))
      yield* comparisons(child, [
        ...path,
        Array.isArray(value) ? Number(key) : key,
      ]);
}
// What the runtime never orders (form-runtime's evaluate-condition.ts).
const unordered = new Set<ValueType | undefined>(["string", "boolean"]);

// What each action but setVisible targets (logic.ts).
const actionTargets = {
  setRequired: ["question"],
  setLabel: ["question"],
  setHint: ["question"],
  setTitle: ["page"],
  setValue: ["calculated value"],
  error: ["question", "page"],
  setCompletionEnabled: ["page"],
  goTo: ["page"],
} satisfies Record<Exclude<LogicAction["type"], "setVisible">, What[]>;

// A fileTypes entry: an extension, or a whole MIME type but the one a
// browser sends for any file it can't type. form-runtime's
// isAllowedFileType reads "." and "image/" as no extension.
const fileType =
  /^(?!application\/octet-stream$)(?:\.?[a-z0-9]+|[a-z]+\/[a-z0-9][\w.+-]*)$/i;

// The question an address lookup's target names (questions.ts).
const fills = {
  line2: ["a text question", (q: Question) => q.kind === "text"],
  parish: [
    "a dropdown choice",
    (q: Question) =>
      q.kind === "choice" && q.config.presentation === "dropdown",
  ],
  coordinates: ["a hidden question", (q: Question) => q.kind === "hidden"],
} as const;

// The question CAMS catchment routing reads (processors.ts): the "lat,lon"
// an address lookup fills, then a parish's one value.
const routes = {
  coordinates: fills.coordinates,
  parish: [
    "a single choice",
    (q: Question) => q.kind === "choice" && q.config.selection === "single",
  ],
} as const;

// Credentials go through a webhook's `auth` and a `secretEnv` (#9). A name
// that holds any of these is taken for one. It is broad on purpose: a
// harmless name such as X-Idempotency-Key is reported too.
const secret = /auth|key|token|secret|pass|pwd|sig|cred|cookie|session/i;
// A header value that starts with a credential scheme.
const scheme = /^\s*(?:bearer|basic|token|digest|apikey)\b/i;
// Every string in a value: a header may be an expression, such as a concat.
const strings = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : value && typeof value === "object"
      ? Object.values(value).flatMap(strings)
      : [];
// A URL's query parameter names, %-decoded as the server reads them.
const queryNames = (target: string) =>
  target
    .split(/[?#]/)
    .slice(1)
    .join("&")
    .split(/[&;]/)
    .map((pair) =>
      pair
        .replace(/=.*/s, "")
        .replace(/%([0-9a-f]{2})|\+/gi, (_match, hex?: string) =>
          hex ? String.fromCharCode(parseInt(hex, 16)) : " ",
        ),
    );

// What an element's layout places it under, and that element's id.
const underOf = (node: Found["node"]) => {
  const under = node && "layout" in node ? node.layout?.under : undefined;
  return (
    under && { under, id: "block" in under ? under.block : under.question }
  );
};

const hasOption = (node: Found["node"], option: string) =>
  !node ||
  (node.kind === "choice" && node.options.some(({ id }) => id === option));

type EmailRecipient = Extract<
  Processor,
  { type: "email" }
>["config"]["recipient"];

/**
 * Whether an email recipient is an expression the API evaluates on submit
 * (#247), such as a lookup or a calculated value: not a fixed address, the
 * bare `{ answer }` receipt, `departmentEmail` or the contact, which the
 * email handler reads.
 */
export function isExpressionRecipient(
  recipient: EmailRecipient,
): recipient is Extract<EmailRecipient, { value: string } | { op: string }> {
  return (
    typeof recipient === "object" &&
    !("answer" in recipient || "context" in recipient || "contact" in recipient)
  );
}

/**
 * Whether an email recipient other than the bare `{ answer }` receipt can
 * hold an answer's text, directly or through calculated values: their
 * expressions and the setValue rules that set them, enabled or not. A
 * lookup's key only picks one of its entries, so only the entries and
 * fallback count. Such a recipient would get every answer and file, so
 * `validateDefinition` refuses it (#240), and the API won't send to it
 * (#247).
 */
export function recipientCarriesAnswer(
  recipient: EmailRecipient,
  form: Pick<FormDefinition, "calculated" | "logic">,
): boolean {
  if (!isExpressionRecipient(recipient)) return false;
  // `seen` stops a loop of values.
  const carries = (value: Expression, seen: Set<string>): boolean => {
    if (typeof value !== "object" || "context" in value) return false;
    if ("answer" in value) return true;
    if ("value" in value) {
      if (seen.has(value.value)) return false;
      seen.add(value.value);
      const found = form.calculated?.find(({ id }) => id === value.value);
      const set = (form.logic ?? []).flatMap(({ actions }) =>
        actions.flatMap((a) =>
          a.type === "setValue" && a.target === value.value ? [a.value] : [],
        ),
      );
      return [...(found ? [found.expression] : []), ...set].some((v) =>
        carries(v, seen),
      );
    }
    if (value.op === "lookup")
      return [...value.entries.map((e) => e.value), value.fallback].some((v) =>
        carries(v, seen),
      );
    return value.args.some((v: Expression) => carries(v, seen));
  };
  return carries(recipient, new Set());
}

/**
 * Every issue in a v2 definition, checked against the registry's
 * components. Empty when the definition is valid.
 */
export function validateDefinition(
  definition: unknown,
  registry: Registry,
): DefinitionIssue[] {
  const schemaIssues = (error?: z.ZodError): DefinitionIssue[] =>
    (error?.issues ?? []).map(({ path, message }) => ({
      code: "schema",
      path,
      message,
    }));
  const parsed = formShapeSchema.safeParse(definition);
  if (!parsed.success) return schemaIssues(parsed.error);
  const form = parsed.data;
  // The checks over the whole form: each issue sits at a path, so the
  // checks below still run.
  const issues = schemaIssues(formDefinitionSchema.safeParse(form).error);
  const report = (code: DefinitionIssue["code"], path: Path, message: string) =>
    void issues.push({ code, path, message });

  const repeating = new Set(
    form.steps.flatMap((page) =>
      "repeat" in page && page.repeat ? [page.id] : [],
    ),
  );
  const homeOf = (scope?: string) =>
    scope && repeating.has(scope) ? scope : "";
  const checkScope = (scope: string | undefined, path: Path) => {
    if (scope && !repeating.has(scope))
      report("bad-scope", path, `"${scope}" names no repeating page`);
  };

  // The question a ref places, from its component and overrides.
  const place = (ref: ComponentRef, path: Path) => {
    const component = registry[ref.ref];
    if (!component)
      return void report(
        "unknown-component",
        [...path, "ref"],
        `The registry has no "${ref.ref}"`,
      );
    const { overrides } = ref;
    const has = (list: "validation" | "options", id: string) =>
      (component as { [key in typeof list]?: { id: string }[] })[list]?.some(
        (item) => item.id === id,
      );
    // A patch for a rule or option the component lacks adds one, so a rule
    // needs its `type` and an option its `value`. Short of that it can't
    // merge, and a `null` removes nothing.
    let adds = false;
    for (const list of ["validation", "options"] as const) {
      const patches = overrides?.[list];
      if (!patches || Array.isArray(patches)) continue;
      const needs = list === "validation" ? "type" : "value";
      for (const [id, patch] of Object.entries(
        patches as Record<string, object | null>,
      )) {
        if (has(list, id) || (patch && needs in patch)) continue;
        report(
          "override-unknown-id",
          [...path, "overrides", list, id],
          `"${ref.ref}" has no ${list === "validation" ? "rule" : "option"} "${id}" to ${patch ? `patch, and a new one needs its ${needs}` : "remove"}`,
        );
        adds ||= patch !== null;
      }
    }
    if (adds) return;

    const merged = mergeOverrides(component, ref);
    const locate: Locate = (sub) => {
      const [key, next, ...rest] = sub;
      if (key === undefined) return overrides && [...path, "overrides"];
      const own: unknown = overrides?.[key as keyof Overrides];
      if (own === undefined) return undefined;
      // Validation, and an options patch, merge by id: a field is the
      // patch's when the patch sets it or added the whole item.
      if (
        (key === "validation" || key === "options") &&
        typeof next === "number" &&
        !Array.isArray(own)
      ) {
        const { id } = (merged[key] as { id: string }[])[next]!;
        const patch = (own as Record<string, object | null>)[id];
        const [field] = rest;
        return patch && (field === undefined || !has(key, id) || field in patch)
          ? [...path, "overrides", key, id, ...rest]
          : undefined;
      }
      // Config, parts and a component's own `required` merge key by key.
      if (
        (key === "config" ||
          key === "parts" ||
          (key === "required" && "required" in component)) &&
        next !== undefined &&
        !(next in (own as object))
      )
        return undefined;
      return [...path, "overrides", ...sub];
    };
    const result = questionSchema.safeParse(merged);
    if (result.success) return { question: result.data, locate };
    for (const issue of result.error.issues)
      for (const sub of issue.code === "unrecognized_keys"
        ? issue.keys.map((key) => [...issue.path, key])
        : [issue.path]) {
        const at = locate(sub);
        if (at) report("invalid-override", at, issue.message);
        else
          report(
            "invalid-component",
            [...path, "ref"],
            `"${ref.ref}" doesn't make a question: ${issue.message} (at ${sub.map(String).join(".")})`,
          );
      }
  };

  // Every id the form defines, at its first use. `checkIdsAndKeys` reports
  // an id used again, but for the content blocks a component's own hint
  // brings: those need the registry.
  const index = new Map<string, Found>();
  const placed: Found[] = [];
  // The ids a component's own hint brings: `checkIdsAndKeys` can't see them.
  const brought = new Set<string>();
  const add = (id: string, found: Found, component = false) => {
    const again = index.has(id) && (component || brought.has(id));
    if (!index.has(id)) index.set(id, found);
    if (component) brought.add(id);
    if (again)
      report(
        "duplicate-id",
        found.path,
        `The id "${id}" is used twice: a component's hint brings it`,
      );
    return found;
  };
  // An element and the blocks it holds: a hint's, or a callout's or an
  // expandable's `config.blocks`, as `checkIdsAndKeys` reads them.
  const visit = (
    node: Question | ContentBlock,
    path: Path,
    locate: Locate,
    home: string,
    at: number,
    component = false,
  ): Found => {
    const found = add(
      node.id,
      node.type === "content"
        ? { what: "content block", path, home, at, node, locate }
        : {
            what: "question",
            path,
            home,
            at,
            node,
            locate,
            valueType: kindTypes[node.kind] ?? "string",
          },
      component,
    );
    const { hint, config } = node as { hint?: unknown; config?: object };
    for (const [list, prefix] of [
      [hint, ["hint"]],
      [
        (config as { blocks?: unknown } | undefined)?.blocks,
        ["config", "blocks"],
      ],
    ] as const)
      if (Array.isArray(list))
        list.forEach((block, k) => {
          if (block?.type !== "content") return;
          const sub = [...prefix, k];
          // No path in the definition: the component's own.
          const where = locate(sub);
          visit(
            block,
            where ?? path,
            (rest) => locate([...sub, ...rest]),
            home,
            at,
            !where,
          );
        });
    return found;
  };

  // The hidden questions address lookups fill.
  const sources = new Set<string>();
  // Every question an address lookup fills: one lookup each, or two would
  // overwrite each other's answers (#191).
  const filled = new Set<string>();
  // Each address lookup's coordinates and parish targets (#82).
  const lookups: { coordinates?: string; parish?: string }[] = [];
  form.steps.forEach((page, at) => {
    const path = ["steps", at];
    const home = homeOf(page.id);
    add(page.id, { what: "page", path, home: "", at, page });
    page.elements.forEach((element, j) => {
      const elementPath = [...path, "elements", j];
      if (!("ref" in element))
        placed.push(
          visit(
            element,
            elementPath,
            (sub) => [...elementPath, ...sub],
            home,
            at,
          ),
        );
      else {
        const merged = place(element, elementPath);
        if (merged)
          placed.push(
            visit(merged.question, elementPath, merged.locate, home, at),
          );
        else {
          add(effectiveId(element), {
            what: "question",
            path: elementPath,
            home,
            at,
          });
          // Its targets can't be checked, but the hidden question it names
          // has a source.
          const targets = element.overrides?.config?.targets as
            | { coordinates?: unknown }
            | undefined;
          if (typeof targets?.coordinates === "string")
            sources.add(targets.coordinates);
        }
      }
    });
  });
  form.calculated?.forEach(({ id, scope, valueType }, i) =>
    add(id, {
      what: "calculated value",
      path: ["calculated", i],
      home: homeOf(scope),
      at: -1,
      valueType,
    }),
  );

  // An id named as a `what`, from `context` (the repeating page it runs per
  // entry of, or ""). A read may take a scope: `"form"` reads outside the
  // repeat. A target, such as a rule's, takes none.
  const resolve = (
    id: string,
    whats: What[],
    path: Path,
    context: string,
    read?: { scope?: Read["scope"] },
  ) => {
    const found = index.get(id);
    if (!found || !whats.includes(found.what))
      return void report(
        "unknown-reference",
        path,
        `"${id}" names no ${whats.join(" or ")}`,
      );
    const scope = read?.scope;
    if (scope === "current" && !context)
      report(
        "repeat-scope",
        path,
        `Only what runs per entry of a repeating page reads with scope "current"`,
      );
    else if (found.home !== (scope === "form" ? "" : context))
      report(
        "repeat-scope",
        path,
        found.home
          ? `"${id}" is on the repeating page "${found.home}": only what runs per entry of it ${read ? "reads" : "names"} it`
          : read
            ? `"${id}" is outside the repeating page "${context}": read it with scope "form"`
            : `"${id}" is outside the repeating page "${context}": what runs per entry of it changes only that entry`,
      );
    return found;
  };
  // A display format suits what it shows (rich-text.ts).
  const checkFormat = (
    format: Read["format"],
    type: ValueType | undefined,
    id: string,
    path: Path,
  ) => {
    if (format && type && formatTypes[format] !== type)
      report(
        "bad-format",
        path,
        `A ${format} format shows a ${formatTypes[format]} value, but "${id}" is a ${type} value`,
      );
  };
  const read = (
    [{ id, what, scope, option, format }, path]: [Read, Path],
    context: string,
  ) => {
    if (what === "context")
      return checkFormat(format, contextTypes[id], id, path);
    const found = resolve(id, [what], path, context, { scope });
    if (found && option !== undefined && !hasOption(found.node, option))
      report("unknown-option", path, `"${id}" has no option "${option}"`);
    if (
      option !== undefined &&
      found?.node &&
      "repeat" in found.node &&
      found.node.repeat
    )
      report(
        "selected-repeat",
        path,
        `"${id}" is repeated, so it has no one answer to test with selected`,
      );
    checkFormat(format, found?.valueType, id, path);
  };
  // The type of what a comparison's side reads. A choice compares as its
  // option values: a single choice of numbers as a number, any other as
  // text. ponytail: a literal or an op is left untyped; type ops when a
  // check needs them.
  const typeOf = (side: Expression): ValueType | undefined => {
    if (typeof side !== "object" || "op" in side) return undefined;
    if ("context" in side) return contextTypes[side.context];
    const found = index.get("answer" in side ? side.answer : side.value);
    if (found?.node?.kind !== "choice") return found?.valueType;
    const { config, options } = found.node;
    return config.selection === "single" &&
      options.every(({ value }) => typeof value === "number")
      ? "number"
      : "string";
  };
  // What an expression gives, by its shape (#260): text (a date and a time
  // are ISO text), a number or a boolean. Undefined when the shape can't
  // say: a coalesce or lookup whose branches differ, or a choice that isn't
  // single or whose values mix types.
  type Given = "string" | "number" | "boolean";
  const given = (value: Expression): Given | undefined => {
    if (typeof value !== "object") return typeof value as Given;
    if (!("op" in value)) {
      const node =
        "context" in value
          ? undefined
          : index.get("answer" in value ? value.answer : value.value)?.node;
      if (node?.kind === "choice") {
        const [type, ...others] = new Set(
          node.options.map(({ value }) => typeof value as Given),
        );
        return node.config.selection === "single" && !others.length
          ? type
          : undefined;
      }
      const type = typeOf(value);
      // typeOf gives a choice as its values, so never "choice".
      return type === "date" || type === "time"
        ? "string"
        : (type as Given | undefined);
    }
    if (["concat", "toText", "addMonths"].includes(value.op)) return "string";
    if (value.op === "coalesce" || value.op === "lookup") {
      const [type, ...others] = new Set(
        (value.op === "lookup"
          ? [...value.entries.map((entry) => entry.value), value.fallback]
          : value.args
        ).map(given),
      );
      return others.length ? undefined : type;
    }
    // Any op not named here is left untyped, so a new one isn't misreported.
    return [
      "add",
      "subtract",
      "multiply",
      "divide",
      "min",
      "max",
      "round",
      "year",
      "daysBetween",
      "monthsBetween",
      "wholeYearsBetween",
    ].includes(value.op)
      ? "number"
      : undefined;
  };

  // Elements: what they read, where they sit, and address lookups' targets.
  for (const r of reads(form.description, ["description"])) read(r, "");
  form.steps.forEach((page, at) => {
    const pageItself = { ...page, elements: [] };
    for (const r of reads(pageItself, ["steps", at])) read(r, homeOf(page.id));
  });
  for (const { node, path, locate, home } of placed) {
    for (const [r, sub] of reads(node, [])) {
      const at = locate?.(sub);
      if (at) read([r, at], home);
      // A context value (`today`, …) names nothing in the form.
      else if (r.what === "context") read([r, [...path, "ref"]], home);
      else
        report(
          "component-logic",
          [...path, "ref"],
          `A component carries no logic, but this one reads "${r.id}"`,
        );
    }
    if (node && "validation" in node)
      node.validation?.forEach((rule, k) => {
        const { type } = rule;
        if (type !== "equals" && !ruleKinds[type].includes(node.kind))
          report(
            "rule-kind",
            locate?.(["validation", k, "type"]) ?? [...path, "ref"],
            `A ${type} rule doesn't apply to a ${node.kind} question`,
          );
        if (type === "fileTypes")
          rule.value.forEach((entry, e) => {
            if (!fileType.test(entry))
              report(
                "bad-file-type",
                locate?.(["validation", k, "value", e]) ?? [...path, "ref"],
                `Name a file type by its extension, such as .pdf, or its whole MIME type, such as application/pdf`,
              );
          });
      });
    // v1's `checkFileFieldsDeclareTypes` (#2494): the API's upload gate
    // refuses a file it can't type, which can strand a required upload.
    if (
      node?.kind === "file" &&
      !node.validation?.some(({ type }) => type === "fileTypes")
    )
      report(
        "file-types-missing",
        path,
        "A file question says which types it takes: give it a fileTypes rule",
      );
    // A file answer is a list already, so a repeated one would be a list of
    // lists, which the API's upload check and storage don't read (#57). No
    // v1 recipe repeats a file field.
    if (node?.kind === "file" && node.repeat)
      report(
        "file-repeat",
        locate?.(["repeat"]) ?? [...path, "ref"],
        "A file question doesn't repeat: let it take several files with config.multiple",
      );
    if (node?.kind !== "address-lookup") continue;
    const targets = Object.entries(
      (node.config?.targets ?? {}) as Record<string, string>,
    );
    const where = locate?.(["config", "targets"]);
    if (!where) {
      if (targets.length)
        report(
          "component-logic",
          [...path, "ref"],
          `A component carries no logic: the form sets an address lookup's targets`,
        );
      continue;
    }
    for (const [slot, id] of targets) {
      const [noun, fits] = fills[slot as keyof typeof fills];
      const at = [...where, slot];
      const target = resolve(id, ["question"], at, home);
      if (target?.node && !fits(target.node as Question))
        report(
          "address-target",
          at,
          `An address lookup's ${slot} fills ${noun}`,
        );
      else if (filled.has(id))
        report(
          "address-target",
          at,
          `Another address lookup already fills "${id}"`,
        );
      filled.add(id);
      if (slot === "coordinates") sources.add(id);
    }
    lookups.push(Object.fromEntries(targets));
  }
  for (const { node, path, at } of index.values()) {
    if (node?.kind === "hidden" && !sources.has(node.id))
      report(
        "hidden-without-source",
        path,
        `A hidden question needs a source: name it as an address lookup's coordinates`,
      );
    const placement = underOf(node);
    if (!node || !placement) continue;
    const { under, id } = placement;
    const target = index.get(id);
    const whats: What[] =
      "block" in under ? ["question", "content block"] : ["question"];
    const where = [...path, "layout", "under"];
    if (target?.at !== at || !whats.includes(target.what))
      report(
        "unknown-reference",
        where,
        `"${id}" names no ${whats.join(" or ")} on this page`,
      );
    else if ("option" in under && !hasOption(target.node, under.option))
      report(
        "unknown-option",
        where,
        `"${id}" has no option "${under.option}"`,
      );
    else {
      // What it sits under must not sit under it.
      const seen = new Set<string>();
      let up: string | undefined = id;
      while (up && up !== node.id && !seen.has(up)) {
        seen.add(up);
        up = underOf(index.get(up)?.node)?.id;
      }
      if (up === node.id)
        report("layout-cycle", where, `"${node.id}" is placed under itself`);
    }
  }

  // The pages that can hide (logic.ts), by their place: one that starts
  // hidden, one a rule hides, and those a goTo skips.
  const hideable = new Set(
    form.steps.flatMap((page, at) =>
      "visible" in page && page.visible === false ? [at] : [],
    ),
  );
  // The questions a running setVisible hides.
  const hiddenByRule = new Set<string>();
  // Whether an applicant may not see a question: it starts hidden, a rule
  // hides it, or its page can hide.
  const canHide = ({ node, at }: Found) =>
    hideable.has(at) ||
    (node?.type === "question" &&
      ((node as { visible?: boolean }).visible === false ||
        hiddenByRule.has(node.id)));

  // Logic: what each rule reads and changes (logic.ts).
  form.logic?.forEach((rule, i) => {
    const path = ["logic", i];
    const context = homeOf(rule.scope);
    // A rule turned off never runs, so it hides nothing.
    const runs = rule.enabled !== false;
    checkScope(rule.scope, [...path, "scope"]);
    for (const r of reads(rule, path)) read(r, context);
    for (const [comparison, at] of comparisons(rule.when, [...path, "when"])) {
      const { op } = comparison;
      const types = (["left", "right"] as const).map((side) => {
        const type = typeOf(comparison[side]);
        const other = comparison[side === "left" ? "right" : "left"];
        if (["gt", "gte", "lt", "lte"].includes(op) && unordered.has(type))
          report(
            "ordered-type",
            [...at, side],
            `${op} orders numbers, dates and times, never a ${type} value`,
          );
        // An op, such as coalesce's fallback, can give "".
        if (
          (op === "eq" || op === "ne") &&
          comparison[side] === "" &&
          typeof other === "object" &&
          "answer" in other
        )
          report(
            "empty-literal",
            [...at, side],
            `An answer is never "": test it with empty`,
          );
        return type;
      });
      if (
        (op === "eq" || op === "ne") &&
        types.includes("string") &&
        (types.includes("date") || types.includes("time"))
      )
        report(
          "text-date-compare",
          at,
          `${op} can't tell text from a date or time: compare like with like`,
        );
    }
    rule.actions.forEach((action, j) => {
      const at = [...path, "actions", j];
      if (action.type === "setVisible") {
        action.targets.forEach((target, k) => {
          const where = [...at, "targets", k];
          if (typeof target === "string") {
            const found = resolve(
              target,
              ["page", "question", "content block"],
              where,
              context,
            );
            if (found?.what === "page" && found.at === 0)
              report("first-page-hidden", where, "The first page always shows");
            if (found?.page && !action.value && runs) hideable.add(found.at);
            if (found?.what === "question" && !action.value && runs)
              hiddenByRule.add(target);
            if (
              found?.page?.role === "review" ||
              found?.page?.role === "confirmation"
            )
              report(
                "fixed-page-hidden",
                where,
                "The review and confirmation pages always show",
              );
            if (found?.node?.kind === "hidden")
              report(
                "hidden-target",
                where,
                "A hidden question is never shown",
              );
          } else if ("list" in target) {
            const found = resolve(
              target.list,
              ["content block"],
              where,
              context,
            );
            const items =
              found?.node?.kind === "list" &&
              Array.isArray(found.node.config.items)
                ? found.node.config.items.flatMap((item) => [
                    item,
                    ...(item.items ?? []),
                  ])
                : [];
            if (found && !items.some(({ id }) => id === target.item))
              report(
                "unknown-item",
                where,
                `"${target.list}" has no list item "${target.item}"`,
              );
          } else {
            const found = resolve(
              target.question,
              ["question"],
              where,
              context,
            );
            if (found?.node?.kind === "hidden")
              report(
                "hidden-target",
                where,
                "A hidden question is never shown",
              );
            else if (
              found &&
              "option" in target &&
              !hasOption(found.node, target.option)
            )
              report(
                "unknown-option",
                where,
                `"${target.question}" has no option "${target.option}"`,
              );
          }
        });
        return;
      }
      const where = [...at, "target"];
      const found = resolve(
        action.target,
        actionTargets[action.type],
        where,
        context,
      );
      if (
        action.type === "setRequired" &&
        found?.node &&
        !("required" in found.node && found.node.required)
      )
        report(
          "required-missing",
          where,
          "A question a rule makes required carries `required`, with its message",
        );
      if (
        action.type === "setCompletionEnabled" &&
        repeating.has(action.target)
      )
        report(
          "repeat-continue",
          where,
          "No rule sets Continue on a repeating page",
        );
      if (action.type !== "goTo") return;
      const from = resolve(action.from, ["page"], [...at, "from"], context);
      if (repeating.has(action.from))
        report(
          "repeat-continue",
          [...at, "from"],
          "No rule sets Continue on a repeating page",
        );
      if (
        found?.page &&
        (found.page.role === "confirmation" ||
          repeating.has(found.page.id) ||
          (from && found.at <= from.at))
      )
        report(
          "bad-goto",
          where,
          "goTo leads to a later page, never a confirmation or repeating page",
        );
      else if (from && found)
        for (let skipped = from.at + 1; skipped < found.at; skipped++) {
          if (runs) hideable.add(skipped);
          if (form.steps[skipped]?.role === "review")
            report(
              "fixed-page-hidden",
              where,
              "The review page always shows: no goTo skips it",
            );
        }
    });
  });

  // A hidden question is always submitted (questions.ts), even on a page
  // logic hides, so it sits on a page that always shows.
  for (const found of index.values())
    if (found.node?.kind === "hidden" && canHide(found))
      report(
        "hidden-on-hideable-page",
        found.path,
        "A hidden question is always submitted, so it sits on a page that always shows",
      );

  form.calculated?.forEach((value, i) => {
    checkScope(value.scope, ["calculated", i, "scope"]);
    for (const r of reads(value, ["calculated", i]))
      read(r, homeOf(value.scope));
  });

  // Processors run once, outside any repeat.
  form.processors?.forEach((processor, i) => {
    const path = ["processors", i, "config"];
    for (const r of reads(processor, ["processors", i])) read(r, "");
    // Any recipient but the bare receipt gets every answer and file, so an
    // applicant can't choose it (#240).
    if (
      processor.type === "email" &&
      recipientCarriesAnswer(processor.config.recipient, form)
    )
      report(
        "answer-recipient",
        [...path, "recipient"],
        "An email recipient other than the applicant's own { answer } gets every answer and file, so it can't come from an answer. A lookup on an answer may pick one of its fixed addresses",
      );
    // The API sends only to an email address (#247). The schema checks a
    // fixed recipient; this checks each literal a lookup or coalesce can
    // give as the whole address, not a concat's parts (#253).
    const fixed = (value: Expression, at: Path): void => {
      if (typeof value !== "object") {
        if (!z.email().safeParse(value).success)
          report(
            "recipient-not-email",
            [...path, "recipient", ...at],
            "A fixed address an email recipient can give must be an email address",
          );
      } else if ("op" in value && value.op === "lookup") {
        value.entries.forEach((entry, k) =>
          fixed(entry.value, [...at, "entries", k, "value"]),
        );
        fixed(value.fallback, [...at, "fallback"]);
      } else if ("op" in value && value.op === "coalesce")
        value.args.forEach((arg, k) => fixed(arg, [...at, "args", k]));
    };
    if (
      processor.type === "email" &&
      isExpressionRecipient(processor.config.recipient)
    )
      fixed(processor.config.recipient, []);
    // Each field the API evaluates, and the type it checks the value for
    // (resolvedProcessorSchema): a payment's amount is a number, every other
    // field text (#260).
    const fields: [Expression | undefined, Given, Path][] = [];
    if (processor.type === "payment")
      for (const key of [
        "paymentCode",
        "amount",
        "description",
        "customerEmail",
        "customerName",
      ] as const)
        fields.push([
          processor.config[key],
          key === "amount" ? "number" : "string",
          [key],
        ]);
    if (processor.type === "email") {
      const { recipient, subject } = processor.config;
      fields.push([subject, "string", ["subject"]]);
      // Not departmentEmail or the contact, which the handler reads.
      if (
        isExpressionRecipient(recipient) ||
        (typeof recipient === "object" && "answer" in recipient)
      )
        fields.push([recipient, "string", ["recipient"]]);
    }
    if (processor.type === "webhook")
      for (const [name, value] of Object.entries(
        processor.config.headers ?? {},
      ))
        fields.push([value, "string", ["headers", name]]);
    for (const [value, needs, at] of fields) {
      const type = value === undefined ? undefined : given(value);
      if (type && type !== needs)
        report(
          "processor-type",
          [...path, ...at],
          `This field needs ${needs === "number" ? "a number" : "text"}, but its expression gives ${type === "string" ? "text" : `a ${type}`}`,
        );
    }
    if (processor.type === "cams") {
      const {
        applicant,
        excludeSteps = [],
        catchmentRouting = {},
      } = processor.config;
      const ids: [string, What, Path][] = [
        ...applicant.name.map((id, k): [string, What, Path] => [
          id,
          "question",
          ["applicant", "name", k],
        ]),
        [applicant.email, "question", ["applicant", "email"]],
        [applicant.phone, "question", ["applicant", "phone"]],
        ...excludeSteps.map((id, k): [string, What, Path] => [
          id,
          "page",
          ["excludeSteps", k],
        ]),
        ...Object.entries(catchmentRouting as Record<string, string>).map(
          ([slot, id]): [string, What, Path] => [
            id,
            "question",
            ["catchmentRouting", slot],
          ],
        ),
      ];
      for (const [id, what, at] of ids) {
        const found = resolve(id, [what], [...path, ...at], "");
        const route =
          at[0] === "catchmentRouting"
            ? routes[at[1] as keyof typeof routes]
            : undefined;
        if (route && found?.node && !route[1](found.node as Question))
          report(
            "catchment-target",
            [...path, ...at],
            `CAMS catchment routing reads its ${String(at[1])} from ${route[0]}`,
          );
        // Every applicant answers the parish: without it and a coordinate,
        // the submission is refused on a question they couldn't see (#82).
        if (at[1] === "parish" && found && canHide(found))
          report(
            "catchment-target",
            [...path, ...at],
            "CAMS catchment routing reads its parish from a question every applicant sees: not on a page or question logic can hide",
          );
      }
      // The address lookup that fills the coordinates fills this parish,
      // the one the applicant sees, so a parish fill matches the place.
      const routing = processor.config.catchmentRouting;
      if (
        routing &&
        lookups.some(
          (lookup) =>
            lookup.coordinates === routing.coordinates &&
            lookup.parish !== routing.parish,
        )
      )
        report(
          "catchment-target",
          [...path, "catchmentRouting", "parish"],
          "CAMS catchment routing reads its parish from the question the address lookup filling its coordinates fills",
        );
    }
    if (processor.type === "webhook") checkSecrets(processor.config, path);
  });

  // No secret held in a webhook's headers or query string.
  function checkSecrets({ headers = {}, endpoint }: WebhookConfig, path: Path) {
    for (const [name, value] of Object.entries(headers))
      if (secret.test(name) || strings(value).some((text) => scheme.test(text)))
        report(
          "inline-secret",
          [...path, "headers", name],
          `A webhook sends credentials through \`auth\` with a secretEnv, never in a header`,
        );
    if (queryNames(endpoint.path ?? "").some((name) => secret.test(name)))
      report(
        "inline-secret",
        [...path, "endpoint", "path"],
        `A webhook sends credentials through \`auth\` with a secretEnv, never in its query`,
      );
  }

  return issues;
}

type WebhookConfig = Extract<Processor, { type: "webhook" }>["config"];
