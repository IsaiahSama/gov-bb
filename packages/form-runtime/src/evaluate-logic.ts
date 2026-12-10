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
 * Evaluating logic rules (#109), and inside page repeats (#110).
 *
 * What rules mean is form-types' v2/logic.ts (#72, canvas ADR 0004), and so
 * is its v1 → v2 table.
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
 * - A calculated value is worked out where it is read, its setValue rules
 *   judged then. A result that isn't its `valueType` is Invalid. Calculated
 *   values that read each other in a cycle throw, naming them. What an answer
 *   reads changes only when a question hides, so a value is kept until the
 *   next one does: values that share what they read are worked out once.
 * - Answers are raw, grouped by page key then question key (#7), and parsed
 *   by kind (#106), so a question `repeat`'s answer is a list. A repeating
 *   page's answers are a list of entries under its key, each holding its
 *   questions' keys. A question's `default` is the browser's to fill in, as
 *   v1's `defaultValues`: this reads only the answers it is given.
 * - `today` is pinned once per pass (#108). The form's component refs are
 *   placed once, by `placeRefs`, before any pass (#115): logic, the route and
 *   the verdict read the placed form. A ref the registry lacks, or a
 *   reference to no question or calculated value, throws: the definition is
 *   wrong (#90).
 *
 * Repeats (#110)
 * - A rule or calculated value with a `scope` runs once per entry of the
 *   repeating page it names, in the entry's document order. An unscoped or
 *   `scope: "current"` reference reads that entry, `scope: "form"` the form.
 *   Each entry's state is in `entries`, under the page's key as its answers
 *   are: entry i there is entry i of the answers.
 * - What runs in one scope (the form, or the entries of one repeating page)
 *   reads and changes only that scope. A reference that crosses scopes any
 *   other way throws, as does a rule judged at a target outside its scope:
 *   the definition is wrong (#90).
 * - The page itself is the form's: rules with no scope decide its
 *   visibility, title and errors once, for every entry. A hidden page hides
 *   every entry; a hidden question reads as Missing in its own entry only.
 * - A shown repeating page with fewer entries than its `min`, or more than
 *   its `max`, is reported in `counts` under its key, not on a question. A
 *   hidden page's entries aren't counted. A question repeat's `min` is the
 *   inputs it shows at first, so its items aren't counted, as today.
 */

export type LogicContext = Pick<
  ExpressionContext,
  "today" | "submissionReference" | "submittedAt"
>;

type Placed<P> = P extends { elements: (infer E)[] }
  ? Omit<P, "elements"> & { elements: Exclude<E, v2.ComponentRef>[] }
  : never;
/** A page whose component refs are placed as questions. */
export type PlacedPage = Placed<v2.Page>;
/** A form whose component refs are placed as questions, by `placeRefs`. */
export type PlacedForm = Omit<v2.FormDefinition, "steps"> & {
  steps: PlacedPage[];
};

/**
 * Place a form's component refs from the registry as questions. Run it once
 * when the form loads: each ref is a zod parse (#115).
 */
export const placeRefs = <F extends Pick<v2.FormDefinition, "steps">>(
  definition: F,
  registry: v2.Registry,
): Omit<F, "steps"> & { steps: PlacedPage[] } => ({
  ...definition,
  // A cast: TS can't see that a page of content only keeps content only, as
  // content blocks pass through.
  steps: definition.steps.map((page) => ({
    ...page,
    elements: page.elements.map((element) => {
      if (!("ref" in element)) return element;
      const component = registry[element.ref];
      if (!component) throw new Error(`The registry has no "${element.ref}"`);
      return v2.applyOverrides(component, element);
    }),
  })) as PlacedPage[],
});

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
  /**
   * Each repeating page's entries, under its key as its answers are (#7):
   * entry i is what the rules leave entry i of the answers in. The records
   * above hold the page itself, but none of its elements.
   */
  entries: Record<string, EntryResult[]>;
  /** Each shown repeating page whose entries are out of its `min` or `max`. */
  counts: Record<string, "below-min" | "above-max">;
};

/** The state the rules leave one entry of a repeating page in, by id. */
export type EntryResult = Pick<
  LogicResult,
  | "visible"
  | "options"
  | "parts"
  | "items"
  | "required"
  | "labels"
  | "hints"
  | "errors"
  | "answers"
  | "values"
>;

// With no prototype, so an id such as "constructor" reads only what was set.
const blank = () => Object.create(null);

const records = (): EntryResult => ({
  visible: blank(),
  options: blank(),
  parts: blank(),
  items: blank(),
  required: blank(),
  labels: blank(),
  hints: blank(),
  errors: blank(),
  answers: blank(),
  values: blank(),
});

// A raw answer under its key: its own, never one of Object.prototype's.
const field = (group: unknown, key: string) =>
  typeof group === "object" && group !== null && Object.hasOwn(group, key)
    ? (group as Record<string, unknown>)[key]
    : undefined;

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

/** Run a placed form's logic rules over its raw answers. */
export const evaluateLogic = (
  definition: Pick<PlacedForm, "steps" | "logic" | "calculated" | "timeZone">,
  answers: Readonly<Record<string, unknown>>,
  pinned: LogicContext = {},
): LogicResult => {
  // What the enabled rules change, by action, target and part, in order,
  // each with its rule: the scope it runs in is its repeating page, or ""
  // for the form.
  type Rule = { id: string; scope: string; when: v2.Condition };
  const changes = new Map<string, { rule: Rule; value: unknown }[]>();
  const change = (key: string, rule: Rule, value: unknown) =>
    changes.set(key, [...(changes.get(key) ?? []), { rule, value }]);
  for (const { id, when, actions, enabled, scope = "" } of definition.logic ??
    []) {
    if (enabled === false) continue;
    const rule = { id, scope, when };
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
            rule,
            action.value,
          );
      else if (action.type === "goTo")
        change(`goTo ${action.from}`, rule, action.target);
      else
        change(
          `${action.type} ${action.target}`,
          rule,
          action.type === "error" ? action.message : action.value,
        );
  }

  const pages = definition.steps.map((page) => ({
    page,
    elements: page.elements,
    repeat: page.role === "questions" && page.repeat,
  }));
  // Each question with the scope it is answered in, and its page's key.
  const questions = new Map(
    pages.flatMap(({ page, elements, repeat }) =>
      elements.flatMap((element) =>
        element.type === "question"
          ? [
              [
                element.id,
                {
                  question: element,
                  home: repeat ? page.id : "",
                  group: v2.effectiveKey(page),
                },
              ] as const,
            ]
          : [],
      ),
    ),
  );
  const calculated = new Map(
    (definition.calculated ?? []).map((value) => [value.id, value] as const),
  );
  const find = <T>(map: Map<string, T>, id: string, what: string) => {
    const found = map.get(id);
    if (!found) throw new Error(`The form has no ${what} "${id}"`);
    return found;
  };
  // What runs in a scope reads only what is answered or worked out there.
  const inScope = (id: string, home: string, scope: string) => {
    if (home !== scope)
      throw new Error(
        home
          ? `"${id}" is on the repeating page "${home}": only what runs per entry of it reads it`
          : `"${id}" is outside the repeating page "${scope}": read it with scope "form"`,
      );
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

  // Counts the questions hidden so far: what an answer reads, and so every
  // calculated value, holds until the next one hides.
  let hides = 0;

  // Judging rules in one scope, into its state: the form's (""), or, given
  // the form's context, one entry's of a repeating page. `group` gives the
  // raw answers under a page key.
  const judge = (
    scope: string,
    state: EntryResult,
    group: (key: string) => unknown,
    form?: ConditionContext,
  ) => {
    const { visible } = state;
    const known = new Map<string, { hides: number; value: Parsed }>();
    const own = {
      answer: (id: string) => {
        const { question, home, group: key } = find(questions, id, "question");
        inScope(id, home, scope);
        return visible[id] === false
          ? Missing
          : parseAnswer(question, field(group(key), v2.effectiveKey(question)));
      },
      value: (id: string) => {
        const kept = known.get(id);
        if (kept?.hides === hides) return kept.value;
        const {
          expression,
          valueType,
          scope: home = "",
        } = find(calculated, id, "calculated value");
        inScope(id, home, scope);
        const value = evaluateExpression(
          decide(`setValue ${id}`, expression),
          context,
        );
        const fits =
          valueType === "date" ? isDate(value) : typeof value === valueType;
        const result =
          fits || value === Missing || value === Invalid ? value : Invalid;
        known.set(id, { hides, value: result });
        return result;
      },
    };
    const context: ConditionContext = form
      ? { ...form, entry: own }
      : {
          timeZone: definition.timeZone,
          ...pinned,
          ...own,
          question: (id) => find(questions, id, "question").question,
        };

    // The values of the changes to `key` whose rule matches now, in order.
    const matches = (key: string) =>
      (changes.get(key) ?? []).flatMap(({ rule, value }) => {
        if (rule.scope !== scope)
          throw new Error(
            `Rule "${rule.id}" changes a target outside its scope: ${key}`,
          );
        return evaluateCondition(rule.when, context) === true ? [value] : [];
      });
    // The last match wins; with none, the starting value holds.
    const decide = <T>(key: string, start: T) =>
      (matches(key).at(-1) as T | undefined) ?? start;
    const show = (start: boolean, ...target: string[]) =>
      decide(["setVisible", ...target].join(" "), start);

    const addErrors = (id: string, shown: boolean) => {
      const messages = shown ? (matches(`error ${id}`) as string[]) : [];
      if (messages.length > 0) state.errors[id] = messages;
    };

    const showBlock = (block: v2.ContentBlock, holder: boolean) => {
      const shown = holder && show(block.visible ?? true, block.id);
      visible[block.id] = shown;
      if (block.kind === "list" && Array.isArray(block.config.items)) {
        const items: Record<string, boolean> = {};
        state.items[block.id] = items;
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
        question.kind === "hidden" ||
        (page && show(start, id) && part("input"));
      visible[id] = shown;
      if (!shown) hides += 1;
      const hintShown = shown && part("hint");
      state.parts[id] = {
        label: shown && part("label"),
        hint: hintShown,
        input: shown,
      };
      if (options)
        state.options[id] = Object.fromEntries(
          options.map((option) => [
            option.id,
            shown && show(option.visible ?? true, id, "option", option.id),
          ]),
        );
      state.required[id] = decide(
        `setRequired ${id}`,
        required?.value ?? false,
      );
      state.labels[id] = decide(`setLabel ${id}`, label);
      state.hints[id] = decide(`setHint ${id}`, hint);
      addErrors(id, shown);
      // A hint of blocks; inline rich text has no `type`.
      for (const block of Array.isArray(hint) ? hint : [])
        if (typeof block === "object" && "type" in block)
          showBlock(block, hintShown);
    };

    return {
      context,
      decide,
      show,
      addErrors,
      walk: (elements: (v2.Question | v2.ContentBlock)[], page: boolean) => {
        for (const element of elements)
          if (element.type === "question") showQuestion(element, page);
          else showBlock(element, page);
      },
      // Each answer and value of the scope, as the rules leave them.
      settle: () => {
        for (const [id, { home }] of questions)
          if (home === scope) state.answers[id] = own.answer(id);
        for (const [id, { scope: home = "" }] of calculated)
          if (home === scope) state.values[id] = own.value(id);
      },
    };
  };

  const result: LogicResult = {
    ...records(),
    titles: blank(),
    goTo: blank(),
    completion: blank(),
    entries: blank(),
    counts: blank(),
  };
  const form = judge("", result, (key) => field(answers, key));
  // Pinned once, so rules judged around midnight agree (#108).
  form.context.today = evaluateExpression(
    { context: "today" },
    form.context,
  ) as string;
  const scopes = [form];

  // The page a goTo leads to: the pages it skips on the way count as hidden.
  let skipTo: string | undefined;
  for (const { page, elements, repeat } of pages) {
    if (page.id === skipTo) skipTo = undefined;
    const start = !(page.role === "questions" && page.visible === false);
    const shown = !skipTo && form.show(start, page.id);
    result.visible[page.id] = shown;
    if (!repeat) form.walk(elements, shown);
    else {
      const key = v2.effectiveKey(page);
      const raw = field(answers, key);
      const entries = (Array.isArray(raw) ? raw : []).map((group) => {
        const entry = records();
        const scope = judge(page.id, entry, () => group, form.context);
        scope.walk(elements, shown);
        scopes.push(scope);
        return entry;
      });
      result.entries[key] = entries;
      const { length } = entries;
      if (shown && length < repeat.min) result.counts[key] = "below-min";
      else if (shown && length > (repeat.max ?? Infinity))
        result.counts[key] = "above-max";
    }
    result.titles[page.id] = form.decide(`setTitle ${page.id}`, page.title);
    form.addErrors(page.id, shown);
    result.completion[page.id] = form.decide(
      `setCompletionEnabled ${page.id}`,
      true,
    );
    const target = form.decide<string | undefined>(
      `goTo ${page.id}`,
      undefined,
    );
    if (target) {
      result.goTo[page.id] = target;
      // A hidden page's Continue never runs.
      if (shown) skipTo = target;
    }
  }

  for (const scope of scopes) scope.settle();
  return result;
};
