import { v2 } from "@govtech-bb/form-types";
import { type ConditionContext, evaluateCondition } from "./evaluate-condition";
import {
  type ExpressionContext,
  evaluateExpression,
} from "./evaluate-expression";
import {
  Invalid,
  Missing,
  type Parsed,
  isDate,
  parseAnswer,
} from "./parse-answer";

/*
 * Evaluating logic rules (#109).
 *
 * What rules mean is form-types' v2/logic.ts (#72, canvas ADR 0004), and so
 * is its v1 → v2 table. This runs them over a form without repeats.
 *
 * - A rule fires only when its condition is true (#108): Unknown never does.
 *   `enabled: false` turns it off.
 * - For one property of one target, the last matching action wins; with
 *   none, the starting value holds. Matching `error` messages accumulate,
 *   and only a shown target keeps them.
 * - Rules are judged in the document order of their targets: each page's
 *   visibility, its elements in order (a question with its options and
 *   parts, a block with the blocks and list items it holds), then the page's
 *   title, errors, Continue and goTo. A rule is judged afresh at each target,
 *   reading the answers as they stand there.
 * - A question is hidden when it, its input part or its page is hidden, or a
 *   goTo skips its page. From then on its answer reads as Missing, whatever
 *   `settings.hiddenAnswers` says: that only decides what the browser keeps.
 *   What holds an element ANDs its visibility in: a page its elements, a
 *   question its options, parts and hint blocks, a block the blocks and items
 *   in it. A `hidden` question is never hidden (#84).
 * - A calculated value is worked out each time it is read, its setValue
 *   rules judged then. A result that isn't its `valueType` is Invalid.
 *   Calculated values that read each other in a cycle throw, naming them.
 * - Answers are raw, grouped by page key then question key (#7), and parsed
 *   by kind (#106). A question's `default` is the browser's to fill in, as
 *   v1's `defaultValues`: this reads only the answers it is given.
 * - `today` is pinned once per pass (#108). Component refs are placed from
 *   `context.registry`. A ref the registry lacks, or a reference to no
 *   question or calculated value, throws: the definition is wrong (#90). So
 *   do a page repeat and a `scope`, until #110 runs them.
 */

export type LogicContext = Pick<
  ExpressionContext,
  "today" | "submissionReference" | "submittedAt"
> & {
  /** The registry's v2 components, which the form's refs place. */
  registry?: v2.Registry;
};

type Part = "label" | "hint" | "input";
type Hint = v2.RichText | v2.ContentBlock[];

/** The state the rules leave a form in, by id. */
export type LogicResult = {
  /** Whether each page, question and content block shows. */
  visible: Record<string, boolean>;
  /** Whether each choice's options show, by question id, then option id. */
  options: Record<string, Record<string, boolean>>;
  /** Whether each question's label, hint and input show. */
  parts: Record<string, Record<Part, boolean>>;
  /** Whether each list's items show, by list id, then item id. */
  items: Record<string, Record<string, boolean>>;
  /**
   * Whether each question is required, decided whatever its visibility:
   * callers AND it with `visible` (#115).
   */
  required: Record<string, boolean>;
  labels: Record<string, v2.RichText>;
  hints: Record<string, Hint | undefined>;
  /** Each page's title. */
  titles: Record<string, v2.RichText>;
  /** The matching `error` messages, by shown question or page. */
  errors: Record<string, string[]>;
  /** Where Continue on a page leads, when a goTo matches. */
  goTo: Record<string, string>;
  /** Whether Continue on each page works. */
  completion: Record<string, boolean>;
  /** Each question's answer as the rules leave it: Missing once hidden. */
  answers: Record<string, Parsed>;
  /** Each calculated value, from those answers. */
  values: Record<string, Parsed>;
};

// What a question may carry that the `hidden` kind doesn't.
type Asked = {
  id: string;
  label: v2.RichText;
  visible?: boolean;
  required?: { value: boolean };
  hint?: Hint;
  parts?: Partial<Record<Part, { visible?: boolean }>>;
  options?: v2.Option[];
};

// The calculated values a part of the definition reads: `{ value, scope? }`.
// A lookup entry's `{ key, value }` is a literal, not a read.
const reads = (node: unknown): string[] => {
  if (!node || typeof node !== "object") return [];
  const { value, ...rest } = node as { value?: unknown };
  return typeof value === "string" &&
    Object.keys(rest).every((k) => k === "scope")
    ? [value]
    : Object.values(node).flatMap(reads);
};

/** Run a form's logic rules over its raw answers. */
export const evaluateLogic = (
  definition: Pick<
    v2.FormDefinition,
    "steps" | "logic" | "calculated" | "timeZone"
  >,
  answers: Readonly<Record<string, unknown>>,
  { registry = {}, ...pinned }: LogicContext = {},
): LogicResult => {
  // What the enabled rules change, by action, target and part, in order.
  const changes = new Map<string, { when: v2.Condition; value: unknown }[]>();
  const change = (key: string, when: v2.Condition, value: unknown) =>
    changes.set(key, [...(changes.get(key) ?? []), { when, value }]);
  for (const { id, when, actions, enabled, scope } of definition.logic ?? []) {
    if (enabled === false) continue;
    if (scope) throw new Error(`Rule "${id}" has a scope: repeats are #110's`);
    for (const action of actions)
      if (action.type === "setVisible")
        for (const t of action.targets)
          change(
            typeof t === "string"
              ? `setVisible ${t}`
              : "option" in t
                ? `setVisible ${t.question} option ${t.option}`
                : "part" in t
                  ? `setVisible ${t.question} part ${t.part}`
                  : `setVisible ${t.list} item ${t.item}`,
            when,
            action.value,
          );
      else if (action.type === "goTo")
        change(`goTo ${action.from}`, when, action.target);
      else
        change(
          `${action.type} ${action.target}`,
          when,
          action.type === "error" ? action.message : action.value,
        );
  }

  // Each page with its elements, refs placed as questions.
  const pages = definition.steps.map((page) => {
    if (page.role === "questions" && page.repeat)
      throw new Error(`Page "${page.id}" repeats: repeats are #110's`);
    const elements = page.elements.map((element) => {
      if (!("ref" in element)) return element;
      const component = registry[element.ref];
      if (!component) throw new Error(`The registry has no "${element.ref}"`);
      return v2.applyOverrides(component, element);
    });
    return { page, elements };
  });
  const questions = new Map(
    pages.flatMap(({ page, elements }) =>
      elements.flatMap((element) => {
        if (element.type !== "question") return [];
        const group = answers[v2.effectiveKey(page)] as
          | Record<string, unknown>
          | undefined;
        const raw = group?.[v2.effectiveKey(element)];
        return [[element.id, { question: element, raw }] as const];
      }),
    ),
  );
  const calculated = new Map(
    (definition.calculated ?? []).map((value) => {
      if (value.scope)
        throw new Error(
          `Calculated value "${value.id}" has a scope: repeats are #110's`,
        );
      return [value.id, value] as const;
    }),
  );
  const find = <T>(map: Map<string, T>, id: string, what: string) => {
    const found = map.get(id);
    if (!found) throw new Error(`The form has no ${what} "${id}"`);
    return found;
  };

  // Each calculated value reads only values that don't read it back.
  const done = new Set<string>();
  const check = (id: string, path: string[]) => {
    if (path.includes(id))
      throw new Error(
        `Calculated values read each other in a cycle: ${[...path.slice(path.indexOf(id)), id].join(" → ")}`,
      );
    if (done.has(id)) return;
    const rules = changes.get(`setValue ${id}`);
    for (const next of reads([calculated.get(id)?.expression, rules]))
      check(next, [...path, id]);
    done.add(id);
  };
  for (const id of calculated.keys()) check(id, []);

  const visible: Record<string, boolean> = {};
  const context: ConditionContext = {
    timeZone: definition.timeZone,
    ...pinned,
    answer: (id) => {
      const { question, raw } = find(questions, id, "question");
      return visible[id] === false ? Missing : parseAnswer(question, raw);
    },
    value: (id) => {
      const { expression, valueType } = find(
        calculated,
        id,
        "calculated value",
      );
      const value = evaluateExpression(
        decide(`setValue ${id}`, expression),
        context,
      );
      const fits =
        valueType === "date" ? isDate(value) : typeof value === valueType;
      return fits || value === Missing || value === Invalid ? value : Invalid;
    },
    question: (id) => find(questions, id, "question").question,
  };
  // Pinned once, so rules judged around midnight agree (#108).
  context.today = evaluateExpression({ context: "today" }, context) as string;

  // The values of the changes to `key` whose rule matches now, in order.
  const matches = (key: string) =>
    (changes.get(key) ?? []).flatMap(({ when, value }) =>
      evaluateCondition(when, context) === true ? [value] : [],
    );
  // The last match wins; with none, the starting value holds.
  const decide = <T>(key: string, start: T) =>
    (matches(key).at(-1) as T | undefined) ?? start;
  const show = (start: boolean, ...target: string[]) =>
    decide(["setVisible", ...target].join(" "), start);

  const result: LogicResult = {
    visible,
    options: {},
    parts: {},
    items: {},
    required: {},
    labels: {},
    hints: {},
    titles: {},
    errors: {},
    goTo: {},
    completion: {},
    answers: {},
    values: {},
  };
  const addErrors = (id: string, shown: boolean) => {
    const messages = shown ? (matches(`error ${id}`) as string[]) : [];
    if (messages.length > 0) result.errors[id] = messages;
  };

  const showBlock = (block: v2.ContentBlock, holder: boolean) => {
    const shown = holder && show(block.visible ?? true, block.id);
    visible[block.id] = shown;
    if (block.kind === "list" && Array.isArray(block.config.items)) {
      const items: Record<string, boolean> = {};
      result.items[block.id] = items;
      for (const item of block.config.items) {
        const itemShown =
          shown && show(item.visible ?? true, block.id, "item", item.id);
        items[item.id] = itemShown;
        for (const child of item.items ?? [])
          items[child.id] =
            itemShown &&
            show(child.visible ?? true, block.id, "item", child.id);
      }
    }
    if (block.kind === "callout" || block.kind === "expandable")
      for (const inner of block.config?.blocks ?? []) showBlock(inner, shown);
  };

  const showQuestion = (question: v2.Question, page: boolean) => {
    const {
      id,
      label,
      visible: start = true,
      required,
      hint,
      parts = {},
      options,
    }: Asked = question;
    const part = (name: Part) =>
      show(parts[name]?.visible ?? true, id, "part", name);
    const shown =
      question.kind === "hidden" || (page && show(start, id) && part("input"));
    visible[id] = shown;
    const hintShown = shown && part("hint");
    result.parts[id] = {
      label: shown && part("label"),
      hint: hintShown,
      input: shown,
    };
    if (options)
      result.options[id] = Object.fromEntries(
        options.map((option) => [
          option.id,
          shown && show(option.visible ?? true, id, "option", option.id),
        ]),
      );
    result.required[id] = decide(`setRequired ${id}`, required?.value ?? false);
    result.labels[id] = decide(`setLabel ${id}`, label);
    result.hints[id] = decide(`setHint ${id}`, hint);
    addErrors(id, shown);
    // A hint of blocks; inline rich text has no `type`.
    for (const block of Array.isArray(hint) ? hint : [])
      if (typeof block === "object" && "type" in block)
        showBlock(block, hintShown);
  };

  // The page a goTo leads to: the pages it skips on the way count as hidden.
  let skipTo: string | undefined;
  for (const { page, elements } of pages) {
    if (page.id === skipTo) skipTo = undefined;
    const start = !(page.role === "questions" && page.visible === false);
    const shown = !skipTo && show(start, page.id);
    visible[page.id] = shown;
    for (const element of elements)
      if (element.type === "question") showQuestion(element, shown);
      else showBlock(element, shown);
    result.titles[page.id] = decide(`setTitle ${page.id}`, page.title);
    addErrors(page.id, shown);
    result.completion[page.id] = decide(
      `setCompletionEnabled ${page.id}`,
      true,
    );
    const target = decide<string | undefined>(`goTo ${page.id}`, undefined);
    if (target) {
      result.goTo[page.id] = target;
      // A hidden page's Continue never runs.
      if (shown) skipTo = target;
    }
  }

  for (const id of questions.keys()) result.answers[id] = context.answer(id);
  for (const id of calculated.keys()) result.values[id] = context.value(id);
  return result;
};
