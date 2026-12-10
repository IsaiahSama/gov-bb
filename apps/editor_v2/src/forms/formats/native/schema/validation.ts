import { nativeDiagnostic, type NativeDiagnostic, type NativePath } from "./diagnostics";
import { isDateOnly } from "./semantics";
import {
  nativeFormEntries,
  nativeNotifications,
  visitNativeReferences,
  type NativeReference,
} from "./references";
import { REGISTRY_COMPONENTS_V2, v2 } from "./engine";
import type {
  AnyFormBlock,
  AnyFormDefinition,
  ContentBase,
  ContentBlock,
  Expression,
  NativeScalar,
  NativeValueType,
  PageBlock,
  QuestionBase,
  QuestionBlock,
  Condition,
  VisibilityTarget,
} from "./types";

export type NativeFieldCapability = {
  readonly kind: string;
  readonly config?: Readonly<Record<string, NativeScalar>>;
  readonly valueType: NativeValueType;
  readonly validate?: (block: QuestionBase, path: NativePath) => readonly NativeDiagnostic[];
  readonly references?: (
    block: QuestionBase,
    visit: (reference: NativeReference) => string,
  ) => void;
};

export type NativeContentCapability = {
  readonly kind: string;
  readonly config?: Readonly<Record<string, NativeScalar>>;
  readonly validate?: (block: ContentBase, path: NativePath) => readonly NativeDiagnostic[];
  readonly references?: (block: ContentBase, visit: (reference: NativeReference) => string) => void;
};

export type NativeSchemaCapabilities = {
  readonly fields: readonly NativeFieldCapability[];
  readonly contents: readonly NativeContentCapability[];
  readonly structural?: readonly ("logic" | "calculated")[];
  readonly pageRoles?: readonly string[];
  readonly actions?: readonly string[];
  readonly operators?: readonly string[];
  readonly formats?: readonly string[];
};

export type NativeValidationResult =
  | { status: "ready"; schema: AnyFormDefinition; diagnostics: NativeDiagnostic[] }
  | { status: "blocked"; schema: null; diagnostics: NativeDiagnostic[] };

type ObjectValue = Record<string, unknown>;

const own = (value: object, key: string) => Object.hasOwn(value, key);

const object = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const stringFields = new Set(["text", "long-text", "email", "phone", "address-lookup"]);

const scalar = (value: unknown): value is NativeScalar =>
  typeof value === "string" ||
  typeof value === "boolean" ||
  (typeof value === "number" && Number.isFinite(value));

/** Claims may use disjoint literal configurations, but an unconstrained claim overlaps every same-kind claim. */
export function validateNativeCapabilities(
  capabilities: NativeSchemaCapabilities,
): NativeDiagnostic[] {
  const diagnostics: NativeDiagnostic[] = [];

  for (const [category, claims] of [
    ["fields", capabilities.fields],
    ["contents", capabilities.contents],
  ] as const)
    claims.forEach((claim, index) => {
      if (!claim.kind.trim())
        diagnostics.push(
          nativeDiagnostic("capability-kind", "A native module needs a nonempty kind.", [
            category,
            index,
            "kind",
          ]),
        );

      for (let other = 0; other < index; other++) {
        const previous = claims[other]!;

        if (claim.kind !== previous.kind) continue;

        const disjoint = Object.entries(claim.config ?? {}).some(
          ([key, value]) =>
            previous.config && own(previous.config, key) && previous.config[key] !== value,
        );

        if (!disjoint)
          diagnostics.push(
            nativeDiagnostic(
              "capability-overlap",
              `Overlapping native ${category} claims for ${claim.kind}.`,
              [category, index],
            ),
          );
      }
    });

  return diagnostics;
}

function effectiveConfig(kind: string, value: unknown): ObjectValue {
  const config = object(value) ? { ...value } : {};

  if (kind === "choice" && config.presentation === undefined)
    config.presentation = config.selection === "multiple" ? "checkboxes" : "radio";

  if (kind === "callout" && config.tone === undefined) config.tone = "inset";

  if (kind === "list" && config.ordered === undefined) config.ordered = false;

  return config;
}

export function nativeCapabilityMatches(
  claim: { kind: string; config?: Readonly<Record<string, NativeScalar>> },
  block: { kind: string; config?: unknown },
): boolean {
  const config = effectiveConfig(block.kind, block.config);

  return (
    claim.kind === block.kind &&
    Object.entries(claim.config ?? {}).every(([key, value]) => config[key] === value)
  );
}

/**
 * Validate without coercing, stripping properties, changing IDs, or touching the input object (#65):
 * 1. The value must be plain JSON.
 * 2. The contract checks the rest of what it defines: shape, ids and keys, references, repeat scopes, display formats
 *    (`v2.validateDefinition`, #90), with each issue's code and path.
 * 3. The canvas refuses what it can't keep yet, and what no installed module supports.
 * 4. The canvas's own checks the contract doesn't make: value types, dependency cycles, layout order and a rule's page.
 */
export function validateFormDefinition(
  value: unknown,
  capabilities?: NativeSchemaCapabilities,
): NativeValidationResult {
  const diagnostics: NativeDiagnostic[] = [];

  const issue = (code: string, message: string, path: NativePath, blockId?: string) =>
    diagnostics.push(nativeDiagnostic(code, message, path, blockId));

  const blocked = (): NativeValidationResult => ({ status: "blocked", schema: null, diagnostics });

  const json = (item: unknown, path: NativePath, ancestors: Set<object>, depth: number): void => {
    if (item === null || scalar(item)) return;

    if (typeof item !== "object" || depth > 128) {
      issue(
        "not-json",
        depth > 128 ? "The JSON definition is nested too deeply." : "Use only finite JSON values.",
        path,
      );

      return;
    }

    if (ancestors.has(item)) {
      issue("not-json", "JSON cannot contain a circular reference.", path);

      return;
    }

    const proto = Object.getPrototypeOf(item);

    if (!Array.isArray(item) && proto !== Object.prototype && proto !== null) {
      issue("not-json", "Use a plain JSON object.", path);

      return;
    }

    if (Object.getOwnPropertySymbols(item).length)
      issue("not-json", "JSON cannot contain symbol properties.", path);
    const next = new Set(ancestors);
    next.add(item);

    if (Array.isArray(item)) {
      for (let index = 0; index < item.length; index++) {
        const descriptor = Object.getOwnPropertyDescriptor(item, String(index));

        if (!descriptor || !own(descriptor, "value"))
          issue("not-json", "JSON arrays cannot contain holes or accessors.", [...path, index]);
        else json(descriptor.value, [...path, index], next, depth + 1);
      }

      for (const key of Object.keys(item))
        if (!/^(0|[1-9]\d*)$/.test(key) || Number(key) >= item.length)
          issue("not-json", "JSON arrays cannot contain named properties.", [...path, key]);
    } else
      for (const key of Object.getOwnPropertyNames(item)) {
        const descriptor = Object.getOwnPropertyDescriptor(item, key)!;

        if (!descriptor.enumerable || !own(descriptor, "value"))
          issue("not-json", "JSON cannot contain hidden properties or accessors.", [...path, key]);
        else json(descriptor.value, [...path, key], next, depth + 1);
      }
  };

  json(value, [], new Set(), 0);

  if (diagnostics.length) return blocked();

  if (object(value) && own(value, "blocks"))
    issue(
      "flat-blocks",
      "This is the older flat shape: put each page's blocks in its elements, in steps.",
      ["blocks"],
    );

  if (!object(value) || value.schemaVersion !== 2) {
    issue(
      "schema-version",
      object(value) && own(value, "schemaVersion")
        ? "Unsupported form schema version; expected 2."
        : "This is not a v2 form definition. Import a JSON file exported from this form builder.",
      ["schemaVersion"],
    );

    return blocked();
  }

  // The contract's own checks (#90). Its paths are zod's: strings and numbers.
  for (const { code, message, path } of v2.validateDefinition(value, REGISTRY_COMPONENTS_V2))
    issue(
      code,
      message,
      path.map((part) => (typeof part === "symbol" ? String(part) : part)),
    );

  if (diagnostics.length) return blocked();
  // SAFETY: the contract parsed this value as a v2 definition just above.
  const schema = value as AnyFormDefinition;

  diagnostics.push(...unsupported(schema));

  const invalidModules = new Set<string>();

  if (capabilities) {
    diagnostics.push(...validateNativeCapabilities(capabilities));

    const check = (entry: AnyFormBlock, path: NativePath) => {
      if (entry.type === "question" || entry.type === "content") {
        const before = diagnostics.length;
        const modules = entry.type === "question" ? capabilities.fields : capabilities.contents;
        const matches = modules.filter((module) => nativeCapabilityMatches(module, entry));

        if (matches.length !== 1)
          diagnostics.push(
            nativeDiagnostic(
              matches.length ? "ambiguous-module" : "missing-module",
              matches.length
                ? `More than one installed module claims ${entry.kind}.`
                : `No installed module supports ${entry.kind} with this configuration.`,
              path,
              entry.id,
            ),
          );
        else
          try {
            if (entry.type === "question")
              // SAFETY: modules was selected from capabilities.fields for this question, and exactly one match was found.
              diagnostics.push(
                ...((matches[0] as NativeFieldCapability).validate?.(entry, path) ?? []),
              );
            else
              // SAFETY: modules was selected from capabilities.contents for this content block, and exactly one match was found.
              diagnostics.push(
                ...((matches[0] as NativeContentCapability).validate?.(entry, path) ?? []),
              );
          } catch (error) {
            diagnostics.push(
              nativeDiagnostic(
                "module-validation",
                error instanceof Error
                  ? error.message
                  : `The ${entry.kind} module could not validate this block.`,
                path,
                entry.id,
              ),
            );
          }

        if (diagnostics.slice(before).some((issue) => issue.severity === "error"))
          invalidModules.add(entry.id);
      }

      nestedBlocks(entry).forEach((child) => check(child.block, [...path, ...child.path]));
    };

    for (const { block, path } of nativeFormEntries(schema))
      if (!("ref" in block)) check(block, path);

    for (const type of ["logic", "calculated"] as const)
      if (
        schema[type]?.length &&
        capabilities.structural &&
        !capabilities.structural.includes(type)
      )
        diagnostics.push(
          nativeDiagnostic("missing-module", `No installed module supports ${type}.`, [type]),
        );
  }

  diagnostics.push(...validateSemantics(schema, capabilities, invalidModules));

  return diagnostics.some((item) => item.severity === "error")
    ? blocked()
    : { status: "ready", schema, diagnostics };
}

/**
 * What the contract accepts but the canvas can't keep yet, each where it is: component refs (#74), processors other
 * than its two notification emails (#69), rich-text validation messages, the maxDecimalPlaces and maxTotalFileSize
 * rules, an expression bound on minimum, maximum or equals, list items read from a context or nested in another item,
 * a callout's further paragraphs, a link to a context, and an address lookup's targets, which the canvas would not
 * rename. No installed module claims a hidden question, so its import reports a missing module.
 */
function unsupported(form: AnyFormDefinition): NativeDiagnostic[] {
  const diagnostics: NativeDiagnostic[] = [];

  const issue = (message: string, path: NativePath, code = "unsupported") =>
    diagnostics.push(nativeDiagnostic(code, message, path));

  form.processors?.forEach((processor, index) => {
    if (!nativeNotifications(form.processors!.slice(0, index + 1)))
      issue(
        `The canvas keeps only the applicant's and the department's notification emails, not this ${processor.type} processor (#69).`,
        ["processors", index],
      );
  });

  const walk = (item: unknown, path: NativePath): void => {
    if (Array.isArray(item)) return item.forEach((child, index) => walk(child, [...path, index]));

    if (!object(item)) return;

    if (object(item.link))
      issue("The canvas can't keep a link to a context yet.", [...path, "link"]);

    if (item.type === "question" && "ref" in item)
      issue("The canvas can't show a component ref yet (#74).", path);

    // The canvas's field modules edit plain-text messages, their own rule types and literal number bounds
    if (
      item.type === "question" &&
      object(item.required) &&
      typeof item.required.message !== "string"
    )
      issue("The canvas keeps only a plain-text message yet.", [...path, "required", "message"]);

    if (item.type === "question" && Array.isArray(item.validation))
      item.validation.forEach((rule, index) => {
        const at = [...path, "validation", index];

        if (!object(rule)) return;

        if (rule.type === "maxDecimalPlaces" || rule.type === "maxTotalFileSize")
          issue(`The canvas has no ${rule.type} rule yet.`, [...at, "type"]);

        if (typeof rule.message !== "string")
          issue("The canvas keeps only a plain-text message yet.", [...at, "message"]);

        if (["minimum", "maximum", "equals"].includes(String(rule.type)) && object(rule.value))
          issue("The canvas keeps only a literal bound here yet.", [...at, "value"]);
      });

    if (item.type === "question" && item.kind === "address-lookup" && object(item.config))
      if (own(item.config, "targets"))
        issue("The canvas can't keep an address lookup's targets yet.", [
          ...path,
          "config",
          "targets",
        ]);

    if (item.type === "content" && object(item.config)) {
      const { items, blocks } = item.config;

      if (item.kind === "list" && !Array.isArray(items))
        issue("The canvas can't keep list items read from a context yet.", [
          ...path,
          "config",
          "items",
        ]);

      if (Array.isArray(items))
        items.forEach((child, index) => {
          if (object(child) && own(child, "items"))
            issue("The canvas can't keep a list item's own items yet.", [
              ...path,
              "config",
              "items",
              index,
              "items",
            ]);
        });

      if (item.kind === "callout" && blocks !== undefined)
        issue("The canvas can't keep a callout's further paragraphs yet.", [
          ...path,
          "config",
          "blocks",
        ]);
    }

    for (const [key, child] of Object.entries(item)) walk(child, [...path, key]);
  };

  walk(form, []);

  return diagnostics;
}

type NestedBlock = { block: ContentBlock; path: (string | number)[] };

function nestedBlocks(block: AnyFormBlock): NestedBlock[] {
  if (block.type === "question" && Array.isArray(block.hint))
    return block.hint.flatMap((child, index) =>
      typeof child === "object" && "type" in child && child.type === "content"
        ? [{ block: child, path: ["hint", index] }]
        : [],
    );

  if (block.type === "content" && block.kind === "expandable")
    // SAFETY: the contract checked expandable.config.blocks before semantic traversal began.
    return ((block as Extract<ContentBlock, { kind: "expandable" }>).config?.blocks ?? []).map(
      (child, index) => ({ block: child, path: ["config", "blocks", index] }),
    );

  return [];
}

type BlockEntry = {
  block: AnyFormBlock;
  path: NativePath;
  page?: PageBlock;
  scope: string;
  order: number;
  parent?: string;
};

// The rule types each built-in question kind takes
const allowedKinds: Record<string, string[]> = {
  minimum: ["number"],
  maximum: ["number"],
  integer: ["number"],
  minAge: ["date"],
  maxAge: ["date"],
  dateBefore: ["date"],
  dateAfter: ["date"],
  dateIn: ["date"],
  minSelections: ["choice"],
  maxSelections: ["choice"],
  fileTypes: ["file"],
  minFiles: ["file"],
  maxFiles: ["file"],
  maxFileSize: ["file"],
  minLength: [...stringFields],
  maxLength: [...stringFields],
  pattern: [...stringFields, "opening-hours"],
  email: [...stringFields],
  phone: [...stringFields],
};

/** The checks the contract doesn't make: value types, dependency cycles, layout order and installed modules. */
function validateSemantics(
  form: AnyFormDefinition,
  capabilities?: NativeSchemaCapabilities,
  invalidModules: ReadonlySet<string> = new Set(),
): NativeDiagnostic[] {
  const diagnostics: NativeDiagnostic[] = [],
    entries = new Map<string, BlockEntry>();

  const issue = (code: string, message: string, path: NativePath, blockId?: string) =>
    diagnostics.push(nativeDiagnostic(code, message, path, blockId));

  let currentPage: PageBlock | undefined;

  const add = (block: AnyFormBlock, path: NativePath, order: number, parent?: string): void => {
    entries.set(block.id, {
      block,
      path,
      page: currentPage,
      scope: currentPage?.repeat ? currentPage.id : "form",
      order,
      parent,
    });

    nestedBlocks(block).forEach((child) =>
      add(child.block, [...path, ...child.path], order, block.id),
    );
  };

  // Every block belongs to the page that holds it
  nativeFormEntries(form).forEach(({ block, path }, order) => {
    if (block.type === "page") currentPage = block;
    add(block, path, order);
  });

  // A calculated value belongs to the repeating page its scope names, else to the form
  form.calculated?.forEach((value, index) => {
    const page = value.scope === undefined ? undefined : entries.get(value.scope)?.block;

    currentPage = page?.type === "page" ? page : undefined;
    add({ ...value, type: "calculated" }, ["calculated", index], entries.size);
  });

  for (const { block, path } of entries.values())
    if (
      block.type === "page" &&
      capabilities?.pageRoles &&
      !capabilities.pageRoles.includes(block.role)
    )
      issue(
        "missing-module",
        `No installed module supports the ${block.role} page role.`,
        [...path, "role"],
        block.id,
      );

  const questionType = (question: QuestionBase): string => {
    let type: string;

    if (question.kind === "choice") {
      // SAFETY: the contract checked this choice question and its options before semantic traversal.
      const choice = question as Extract<QuestionBlock, { kind: "choice" }>;
      type = typeof choice.options[0]?.value;

      if (choice.config.selection === "multiple") type += "[]";
    } else if (stringFields.has(question.kind) || question.kind === "hidden") type = "string";
    else if (question.kind === "opening-hours") type = "string[]";
    else if (question.kind === "file") type = "file[]";
    else if (["number", "boolean", "date", "time"].includes(question.kind)) type = question.kind;
    else
      type =
        capabilities?.fields.find((module) => nativeCapabilityMatches(module, question))
          ?.valueType ?? "unknown";

    return question.repeat ? `${type}[]` : type;
  };

  const refType = (reference: { answer?: string; value?: string; context?: string }): string => {
    if (reference.context)
      return reference.context === "today" || reference.context === "submittedAt"
        ? "date"
        : "string";
    const target = entries.get(reference.answer ?? reference.value ?? "")?.block;

    return target?.type === "question"
      ? questionType(target)
      : target?.type === "calculated"
        ? target.valueType
        : "unknown";
  };

  const compatible = (left: string, right: string) =>
    left === right || left === "unknown" || right === "unknown";

  const expressionType = (
    expression: Expression,
    path: NativePath,
    blockId: string,
    expected?: string,
  ): string => {
    if (typeof expression !== "object")
      return expected === "date" && isDateOnly(expression) ? "date" : typeof expression;

    if (!("op" in expression)) return refType(expression);

    const argumentType = [
      "year",
      "monthsBetween",
      "wholeYearsBetween",
      "daysBetween",
      "addMonths",
    ].includes(expression.op)
      ? "date"
      : undefined;

    const types = expression.args.map((arg, index) =>
      expressionType(arg, [...path, "args", index], blockId, argumentType),
    );

    if (capabilities?.operators && !capabilities.operators.includes(expression.op))
      issue(
        "missing-module",
        `No installed module supports ${expression.op}.`,
        [...path, "op"],
        blockId,
      );

    const requireType = (type: string, from = 0) =>
      types.forEach((actual, index) => {
        if (index >= from && !compatible(actual, type))
          issue(
            "expression-type",
            `${expression.op} needs ${type} arguments; this argument is ${actual}.`,
            [...path, "args", index],
            blockId,
          );
      });

    switch (expression.op) {
      case "lookup": {
        const output = expressionType(
          expression.fallback,
          [...path, "fallback"],
          blockId,
          expected,
        );

        expression.entries.forEach((entry, index) => {
          const keyType = types[0] === "date" && isDateOnly(entry.key) ? "date" : typeof entry.key;

          if (!compatible(keyType, types[0]!))
            issue(
              "lookup-key-type",
              "The lookup key and table keys must use the same type.",
              [...path, "entries", index, "key"],
              blockId,
            );

          const actual = expressionType(
            entry.value,
            [...path, "entries", index, "value"],
            blockId,
            output,
          );

          if (!compatible(actual, output))
            issue(
              "expression-type",
              "All lookup results and the fallback must use the same type.",
              [...path, "entries", index, "value"],
              blockId,
            );
        });

        return output;
      }

      case "coalesce":
        if (!compatible(types[0]!, types[1]!))
          issue("expression-type", "Coalesce must preserve the value type.", path, blockId);

        return types[0]!;
      case "addMonths":
        if (!compatible(types[0]!, "date"))
          issue(
            "expression-type",
            `addMonths needs a date; this argument is ${types[0]}.`,
            [...path, "args", 0],
            blockId,
          );
        requireType("number", 1);

        return "date";
      case "year":
      case "monthsBetween":
      case "wholeYearsBetween":
      case "daysBetween":
        requireType("date");

        return "number";
      case "concat":
        requireType("string");

        return "string";
      case "toText":
        if (types[0]!.endsWith("[]"))
          issue("expression-type", "toText cannot implicitly flatten a collection.", path, blockId);

        return "string";
      default:
        requireType("number");

        return "number";
    }
  };

  const conditionTypes = (condition: Condition, path: NativePath, blockId: string): void => {
    if (typeof condition === "boolean") return;

    if (capabilities?.operators && !capabilities.operators.includes(condition.op))
      issue(
        "missing-module",
        `No installed module supports ${condition.op}.`,
        [...path, "op"],
        blockId,
      );

    if (condition.op === "all" || condition.op === "any")
      condition.conditions.forEach((child, index) =>
        conditionTypes(child, [...path, "conditions", index], blockId),
      );
    else if (condition.op === "not")
      conditionTypes(condition.condition, [...path, "condition"], blockId);
    else if (condition.op === "empty") expressionType(condition.value, [...path, "value"], blockId);
    else if (condition.op !== "selected" && "left" in condition) {
      const expectedLeft =
        typeof condition.right === "object" && !("op" in condition.right)
          ? refType(condition.right)
          : undefined;

      const left = expressionType(condition.left, [...path, "left"], blockId, expectedLeft),
        right = expressionType(condition.right, [...path, "right"], blockId, left);

      if (!compatible(left, right))
        issue("condition-type", `Cannot compare ${left} with ${right}.`, path, blockId);

      if (left.endsWith("[]") || right.endsWith("[]"))
        issue(
          "condition-type",
          "Use selected/empty for collections; scalar comparisons cannot read a repeated answer.",
          path,
          blockId,
        );

      if (
        ["gt", "gte", "lt", "lte"].includes(condition.op) &&
        !["number", "date", "time", "unknown"].includes(left)
      )
        issue(
          "condition-type",
          "Ordered comparisons require numbers, dates or times.",
          path,
          blockId,
        );

      if (["contains", "startsWith", "endsWith"].includes(condition.op) && left !== "string")
        issue("condition-type", "Text comparisons require text operands.", path, blockId);
    }
  };

  // A display format no installed module supports, and an applicant's email sent to a question that asks no email
  visitNativeReferences(form, (reference) => {
    let holder: unknown = form;

    for (const part of reference.path.slice(0, -1))
      // SAFETY: only arrays and non-null records are indexed; their property values stay unknown until the next check.
      holder =
        object(holder) || Array.isArray(holder)
          ? (holder as Record<string | number, unknown>)[part]
          : undefined;

    if (
      object(holder) &&
      object(holder.format) &&
      capabilities?.formats &&
      !capabilities.formats.includes(String(holder.format.type))
    )
      issue(
        "missing-module",
        `No installed module supports the ${String(holder.format.type)} format.`,
        [...reference.path.slice(0, -1), "format"],
        reference.blockId,
      );
  });

  form.processors?.forEach((processor, index) => {
    const recipient = processor.type === "email" ? processor.config.recipient : undefined,
      target =
        typeof recipient === "object" && "answer" in recipient
          ? entries.get(recipient.answer)?.block
          : undefined;

    // A component ref (#74) has its kind in the registry
    if (target?.type === "question" && !("ref" in target) && target.kind !== "email")
      issue("notification-recipient", "Applicant notifications must reference an email question.", [
        "processors",
        index,
        "config",
        "recipient",
        "answer",
      ]);
  });

  const dependencies = new Map<string, Set<string>>();

  const edge = (from: string, to: string) => {
    const edges = dependencies.get(from) ?? new Set<string>();
    edges.add(to);
    dependencies.set(from, edges);
  };

  const expressionDependencies = (expression: Expression): string[] => {
    if (typeof expression !== "object") return [];

    if ("answer" in expression) return [expression.answer];

    if ("value" in expression) return [expression.value];

    if ("context" in expression) return [];

    return [
      ...expression.args.flatMap(expressionDependencies),
      ...(expression.op === "lookup"
        ? [
            ...expression.entries.flatMap((entry) => expressionDependencies(entry.value)),
            ...expressionDependencies(expression.fallback),
          ]
        : []),
    ];
  };

  const conditionDependencies = (condition: Condition): string[] => {
    if (typeof condition === "boolean") return [];

    if (condition.op === "all" || condition.op === "any")
      return condition.conditions.flatMap(conditionDependencies);

    if (condition.op === "not") return conditionDependencies(condition.condition);

    if (condition.op === "selected") return [condition.question];

    if (condition.op === "empty") return expressionDependencies(condition.value);

    return "left" in condition
      ? [...expressionDependencies(condition.left), ...expressionDependencies(condition.right)]
      : [];
  };

  const targetId = (target: VisibilityTarget): string =>
    typeof target === "string" ? target : "question" in target ? target.question : target.list;

  for (const entry of entries.values()) {
    const { block, path } = entry;

    if (block.type === "question" && !invalidModules.has(block.id)) {
      if (entry.page) edge(block.id, entry.page.id);
      const type = questionType(block);

      if (block.kind === "choice") {
        const values = block.options?.map((option) => option.value) ?? [];

        if (values.some((value) => typeof value !== typeof values[0]))
          issue(
            "option-type",
            "A choice question must use one scalar type for all option values.",
            [...path, "options"],
            block.id,
          );
      }

      block.validation?.forEach((validation, index) => {
        const at = [...path, "validation", index],
          kinds = allowedKinds[validation.type];

        if (kinds && !kinds.includes(block.kind))
          issue(
            "validation-kind",
            `${validation.type} does not apply to ${block.kind} questions.`,
            [...at, "type"],
            block.id,
          );

        const bound =
          validation.type === "dateAfter" || validation.type === "dateBefore"
            ? "date"
            : validation.type === "minimum" || validation.type === "maximum"
              ? "number"
              : validation.type === "equals"
                ? type === "date" || type === "time"
                  ? "string"
                  : type
                : undefined;

        if (bound && "value" in validation) {
          // SAFETY: these three rule types hold an expression in `value`, as the contract checked.
          const actual = expressionType(
            validation.value as Expression,
            [...at, "value"],
            block.id,
            bound,
          );

          if (!compatible(actual, bound))
            issue(
              "validation-type",
              validation.type === "equals"
                ? "An exact answer constraint must match the question's value type."
                : `A ${bound} bound must be a ${bound} or a ${bound} reference.`,
              [...at, "value"],
              block.id,
            );
        }
      });

      for (const [min, max] of [
        ["minLength", "maxLength"],
        ["minimum", "maximum"],
        ["minAge", "maxAge"],
        ["minSelections", "maxSelections"],
        ["minFiles", "maxFiles"],
      ]) {
        const low = block.validation?.find((rule) => rule.type === min),
          high = block.validation?.find((rule) => rule.type === max);

        if (
          low &&
          high &&
          "value" in low &&
          "value" in high &&
          typeof low.value === "number" &&
          typeof high.value === "number" &&
          low.value > high.value
        )
          issue(
            "validation-bounds",
            `${min} cannot exceed ${max}.`,
            [...path, "validation"],
            block.id,
          );
      }
    }

    if (block.type === "calculated" && block.expression !== undefined) {
      const actual = expressionType(
        block.expression,
        [...path, "expression"],
        block.id,
        block.valueType,
      );

      if (!compatible(actual, block.valueType))
        issue(
          "calculated-type",
          `The expression produces ${actual}, but this value declares ${block.valueType}.`,
          [...path, "expression"],
          block.id,
        );
      expressionDependencies(block.expression).forEach((id) => edge(block.id, id));
    }

    if ((block.type === "question" || block.type === "content") && block.layout) {
      const under = block.layout.under,
        id = "block" in under ? under.block : under.question,
        target = entries.get(id);

      if (
        target &&
        (target.page?.id !== entry.page?.id ||
          target.order >= entry.order ||
          target.scope !== entry.scope ||
          (target.parent && target.parent !== entry.parent))
      )
        issue(
          "layout-order",
          "Layout must refer to an earlier anchor in the same page and repeat scope.",
          [...path, "layout", "under"],
          block.id,
        );

      if (target && "block" in under && target.block.type !== "content")
        issue(
          "layout-kind",
          "A block layout anchor must be content; use a question/option address for choices.",
          [...path, "layout", "under"],
          block.id,
        );
    }
  }

  // A rule reads its scope and the pages it acts from off itself, not from where it sits (#43)
  form.logic?.forEach((rule, index) => {
    const at = ["logic", index],
      pages = new Set<string>();

    conditionTypes(rule.when, [...at, "when"], rule.id);
    const inputs = conditionDependencies(rule.when);
    rule.actions.forEach((action, actionIndex) => {
      const actionPath = [...at, "actions", actionIndex];

      if (capabilities?.actions && !capabilities.actions.includes(action.type))
        issue(
          "missing-module",
          `No installed module supports ${action.type}.`,
          [...actionPath, "type"],
          rule.id,
        );

      // The canvas shows a rule on one page, the one its goTo leaves or its Continue belongs to
      if (action.type === "goTo" || action.type === "setCompletionEnabled") {
        pages.add(action.type === "goTo" ? action.from : action.target);

        if (pages.size > 1)
          issue(
            "rule-page",
            "A rule's go-to and Continue actions must all act on one page.",
            actionPath,
            rule.id,
          );
      }

      // Only whole block and input-part visibility mask effective answers; labels/hints/options are presentation.
      if (action.type === "setVisible")
        action.targets.forEach((target) => {
          if (typeof target === "string" || ("part" in target && target.part === "input"))
            inputs.forEach((input) => edge(targetId(target), input));
        });

      if (action.type === "setValue") {
        const target = entries.get(action.target)?.block,
          actual = expressionType(
            action.value,
            [...actionPath, "value"],
            rule.id,
            target?.type === "calculated" ? target.valueType : undefined,
          );

        if (target?.type === "calculated" && !compatible(actual, target.valueType))
          issue(
            "calculated-type",
            `This assignment produces ${actual}, but ${target.id} declares ${target.valueType}.`,
            [...actionPath, "value"],
            rule.id,
          );
        [...inputs, ...expressionDependencies(action.value)].forEach((id) =>
          edge(action.target, id),
        );
      }
    });
  });

  const visited = new Set<string>(),
    stack = new Set<string>(),
    reported = new Set<string>();

  const walk = (id: string, chain: string[]) => {
    if (stack.has(id)) {
      const cycle = [...chain.slice(chain.indexOf(id)), id],
        signature = [...new Set(cycle)].sort().join("|");

      if (!reported.has(signature)) {
        const entry = entries.get(id);
        issue(
          "dependency-cycle",
          `Cyclic effective-answer/calculation dependency: ${cycle.join(" → ")}.`,
          entry?.path ?? [],
          id,
        );
        reported.add(signature);
      }

      return;
    }

    if (visited.has(id)) return;
    stack.add(id);

    for (const dependency of dependencies.get(id) ?? []) walk(dependency, [...chain, id]);
    stack.delete(id);
    visited.add(id);
  };

  dependencies.forEach((_, id) => walk(id, []));

  return diagnostics;
}
