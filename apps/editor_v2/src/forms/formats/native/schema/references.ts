import { nativeRefElement, nativeRefQuestion } from "./component-refs";
import type { NativePath } from "./diagnostics";
import { v2 } from "./engine";
import { nativePlacementOrder, nativeSemanticDifference } from "./semantics";
import type {
  AnyFormBlock,
  AnyFormDefinition,
  AnyFormStep,
  AnyPlacedForm,
  AnyPlacedStep,
  Condition,
  ContentBlock,
  Expression,
  FormBlock,
  FormCalculated,
  FormLogicAction,
  FormLogicRule,
  FormNotifications,
  LogicAction,
  LogicBlock,
  LogicRule,
  NativeScope,
  PageRepeat,
  QuestionBase,
  ChoiceConfig,
  RichText,
  RichTextInline,
  VisibilityTarget,
} from "./types";

export type NativeReference = {
  kind: "answer" | "value" | "context" | "block" | "question" | "page" | "option" | "list-item";
  id: string;
  ownerId?: string;
  scope?: NativeScope;
  path: NativePath;
  blockId?: string;
};

export type NativeReferenceVisitor = (reference: NativeReference) => void;

// The hint contract has homogeneous content-block or inline arrays.
function isContentHint(hint: RichText | ContentBlock[] | undefined): hint is ContentBlock[] {
  return (
    Array.isArray(hint) &&
    hint.length > 0 &&
    typeof hint[0] === "object" &&
    "type" in hint[0] &&
    hint[0].type === "content"
  );
}

/** Visits structural reference positions only. Literal strings, keys, and submitted option values are never references. */
export function visitNativeBlockReferences(
  input: AnyFormBlock,
  visitor: NativeReferenceVisitor,
  path: NativePath = [],
): void {
  // SAFETY: Built-in kinds own the config layouts visited below. Custom kinds use
  // their module reference handlers; this projection does not validate draft completeness.
  const block = input as FormBlock<QuestionBase & { config?: Partial<ChoiceConfig> }>;

  const emit = (
    kind: NativeReference["kind"],
    id: string,
    at: NativePath,
    scope?: NativeScope,
    ownerId?: string,
  ) => {
    const reference: NativeReference = { kind, id, path: at, blockId: block.id };

    if (scope !== undefined) reference.scope = scope;

    if (ownerId !== undefined) reference.ownerId = ownerId;
    visitor(reference);
  };

  const reference = (
    value: Exclude<Expression | RichTextInline, string | number | boolean>,
    at: NativePath,
  ): boolean => {
    if ("answer" in value) {
      emit(
        "answer",
        String(value.answer),
        [...at, "answer"],
        "scope" in value ? value.scope : undefined,
      );

      return true;
    }

    if ("value" in value && !("op" in value)) {
      emit(
        "value",
        String(value.value),
        [...at, "value"],
        "scope" in value ? value.scope : undefined,
      );

      return true;
    }

    if ("context" in value) {
      emit("context", String(value.context), [...at, "context"]);

      return true;
    }

    return false;
  };

  const text = (value: RichText | undefined, at: NativePath): void => {
    if (!Array.isArray(value)) return;
    value.forEach((inline, index) => {
      if (typeof inline !== "object") return;
      const where = [...at, index];

      if (!reference(inline, where) && "link" in inline)
        text(inline.content, [...where, "content"]);
    });
  };

  const expression = (value: Expression, at: NativePath): void => {
    if (typeof value !== "object" || reference(value, at)) return;

    if ("op" in value) {
      value.args.forEach((arg, index) => expression(arg, [...at, "args", index]));

      if (value.op === "lookup") {
        value.entries.forEach((entry, index) =>
          expression(entry.value, [...at, "entries", index, "value"]),
        );
        expression(value.fallback, [...at, "fallback"]);
      }
    }
  };

  const condition = (value: Condition, at: NativePath): void => {
    if (typeof value === "boolean") return;

    if (value.op === "all" || value.op === "any")
      value.conditions.forEach((child, index) => condition(child, [...at, "conditions", index]));
    else if (value.op === "not") condition(value.condition, [...at, "condition"]);
    else if (value.op === "empty") expression(value.value, [...at, "value"]);
    else if (value.op === "selected") {
      emit("question", value.question, [...at, "question"], value.scope);
      emit("option", value.option, [...at, "option"], value.scope, value.question);
    } else if ("left" in value) {
      expression(value.left, [...at, "left"]);
      expression(value.right, [...at, "right"]);
    }
  };

  const target = (value: VisibilityTarget, at: NativePath): void => {
    if (typeof value === "string") emit("block", value, at);
    else if ("question" in value) {
      emit("question", value.question, [...at, "question"]);

      if ("option" in value)
        emit("option", value.option, [...at, "option"], undefined, value.question);
    } else {
      emit("block", value.list, [...at, "list"]);
      emit("list-item", value.item, [...at, "item"], undefined, value.list);
    }
  };

  if ("layout" in block && block.layout) {
    const under = block.layout.under,
      at = [...path, "layout", "under"];

    if ("block" in under) emit("block", under.block, [...at, "block"]);
    else target(under, at);
  }

  switch (block.type) {
    case "page":
      text(block.title, [...path, "title"]);
      text(block.description, [...path, "description"]);
      break;
    case "question": {
      text(block.label, [...path, "label"]);

      if (isContentHint(block.hint))
        block.hint.forEach((child, index) =>
          visitNativeBlockReferences(child, visitor, [...path, "hint", index]),
        );
      else text(block.hint, [...path, "hint"]);
      block.options?.forEach((option, index) =>
        text(option.label, [...path, "options", index, "label"]),
      );

      if (block.kind === "choice")
        block.config?.groups?.forEach((group, index) => {
          text(group.label, [...path, "config", "groups", index, "label"]);
          group.optionIds.forEach((id, option) =>
            emit(
              "option",
              id,
              [...path, "config", "groups", index, "optionIds", option],
              undefined,
              block.id,
            ),
          );
        });
      // v2's bounds are expressions, and its messages rich text that may show an answer (#76)
      text(block.required?.message, [...path, "required", "message"]);
      block.validation?.forEach((rule, index) => {
        text(rule.message, [...path, "validation", index, "message"]);

        if (
          rule.type === "dateAfter" ||
          rule.type === "dateBefore" ||
          rule.type === "minimum" ||
          rule.type === "maximum" ||
          rule.type === "equals"
        )
          expression(rule.value, [...path, "validation", index, "value"]);
      });
      break;
    }

    case "content":
      text(block.content, [...path, "content"]);

      if (block.kind === "list" && Array.isArray(block.config.items))
        block.config.items.forEach((item, index) => {
          text(item.content, [...path, "config", "items", index, "content"]);
          item.items?.forEach((child, at) =>
            text(child.content, [...path, "config", "items", index, "items", at, "content"]),
          );
        });

      if (block.kind === "expandable" || block.kind === "callout")
        block.config?.blocks?.forEach((child, index) =>
          visitNativeBlockReferences(child, visitor, [...path, "config", "blocks", index]),
        );
      break;
    case "calculated":
      if (block.expression !== undefined) expression(block.expression, [...path, "expression"]);
      break;
    case "logic": {
      // A form-level rule (#43) also names its pages: its scope, and the page a goTo leaves
      const rules: readonly (LogicRule | FormLogicRule)[] = block.rules;

      rules.forEach((rule, ruleIndex) => {
        const at = [...path, "rules", ruleIndex];
        const actions: readonly (LogicAction | FormLogicAction)[] = rule.actions;

        if ("scope" in rule && rule.scope !== undefined) emit("page", rule.scope, [...at, "scope"]);
        condition(rule.when, [...at, "when"]);
        actions.forEach((action, index) => {
          const actionPath = [...at, "actions", index];

          if ("from" in action) emit("page", action.from, [...actionPath, "from"]);

          if (action.type === "setVisible")
            action.targets.forEach((item, targetIndex) =>
              target(item, [...actionPath, "targets", targetIndex]),
            );
          else if ("target" in action)
            emit(
              action.type === "setValue"
                ? "value"
                : action.type === "setTitle" ||
                    action.type === "goTo" ||
                    action.type === "setCompletionEnabled"
                  ? "page"
                  : action.type === "setRequired" ||
                      action.type === "setLabel" ||
                      action.type === "setHint"
                    ? "question"
                    : "block",
              action.target,
              [...actionPath, "target"],
            );

          if (action.type === "setValue") expression(action.value, [...actionPath, "value"]);
          else if (
            action.type === "setLabel" ||
            action.type === "setHint" ||
            action.type === "setTitle"
          )
            text(action.value, [...actionPath, "value"]);
        });
      });
      break;
    }
  }
}

type AnyStep = AnyFormStep | AnyPlacedStep;

/**
 * A v2 page as the editing document holds it (#65): a page boundary (`type: "page"`), whose repeat keeps the page's
 * key, which defaults to its id. A page already placed is itself.
 */
function placedStep<S extends AnyStep>(step: S): S & AnyPlacedStep {
  if ("type" in step)
    // SAFETY: a step with a `type` is already a page boundary of the editing document.
    return step as S & AnyPlacedStep;

  const { id, key, repeat, ...page } = step;

  // SAFETY: the page gains only `type`, and its key moves into its repeat; its elements stay as they were.
  return {
    id,
    type: "page",
    ...page,
    ...(repeat ? { repeat: { key: key ?? id, ...repeat } } : key !== undefined && { key }),
  } as S & AnyPlacedStep;
}

// A page's elements as the editing document holds them: a component ref as the question it places (#74)
const placedElements = (step: AnyStep): AnyPlacedStep["elements"] =>
  step.elements.map((element) => ("ref" in element ? nativeRefQuestion(element) : element));

/**
 * A definition as the canvas copies and inserts it: its pages placed, and its notification emails as settings. Its
 * processors stay as they are, the notification emails among them, so export writes each back where it was (#69).
 */
export function nativePlacedForm({ steps, settings, ...form }: AnyFormDefinition): AnyPlacedForm {
  const { notifications } = nativeNotifications(form.processors);

  return {
    ...form,
    settings: {
      ...settings,
      ...(Object.keys(notifications).length > 0 && { notifications }),
    },
    steps: steps.map((step) => ({ ...placedStep(step), elements: placedElements(step) })),
  };
}

/** Each page, then its elements: the order the canvas edits in, with each block's path in the nested definition. */
export const nativeFormEntries = (form: {
  steps: readonly AnyStep[];
}): { block: AnyFormBlock; path: (string | number)[] }[] =>
  form.steps.flatMap((step, index) => [
    { block: placedStep(step), path: ["steps", index] },
    ...placedElements(step).map((block, at) => ({ block, path: ["steps", index, "elements", at] })),
  ]);

// The first of base, base-2, base-3… not taken, which it then takes: model/identities' claimId, which the schema
// can't import
function claim(base: string, taken: Set<string>) {
  let id = base;

  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  taken.add(id);

  return id;
}

// The page a form-level rule sits on: the repeating page it runs per entry of, or the page its goTo leaves or its
// setCompletionEnabled names
const rulePage = (rule: FormLogicRule) =>
  rule.scope ??
  rule.actions.flatMap((action) =>
    action.type === "goTo"
      ? [action.from]
      : action.type === "setCompletionEnabled"
        ? [action.target]
        : [],
  )[0];

/**
 * Where the canvas places form-level logic and calculated values (#43), each in turn so export reads them back in
 * the same order. One with a scope or a page sits on that page. Any other rule sits on the page of the first thing
 * it changes, if that page doesn't repeat, isn't before the previous rule's page and isn't past the next page a rule
 * names. Anything else sits on the first page that doesn't repeat, at or after the previous one's page. A page holds
 * its calculated values, then one logic block of its rules, after its elements.
 */
export function nativePlacedSteps(
  form: Pick<AnyPlacedForm, "logic" | "calculated"> & { steps: readonly AnyStep[] },
): AnyPlacedStep[] {
  const steps: AnyPlacedStep[] = form.steps.map((step) => ({
      ...placedStep(step),
      elements: placedElements(step),
    })),
    index = (id: string | undefined) => steps.findIndex((step) => step.id === id);

  const placer = () => {
    let at = 0;

    return (page: string | undefined, near?: number, limit = steps.length) => {
      const next = [
        index(page),
        near !== undefined && near >= at && near <= limit && !steps[near]?.repeat ? near : -1,
        steps.findIndex((step, i) => i >= at && !step.repeat),
      ].find((i) => i >= 0);

      if (next !== undefined) at = next;

      return steps[at];
    };
  };

  const placeValue = placer();

  for (const { scope, ...value } of form.calculated ?? [])
    placeValue(scope)?.elements.push({ ...value, type: "calculated" });

  const rules = form.logic ?? [],
    placeRule = placer(),
    blocks = new Map<AnyPlacedStep, LogicBlock>(),
    taken = new Set(steps.flatMap((step) => [step.id, ...step.elements.map(({ id }) => id)])),
    pageOf = new Map(
      steps.flatMap((step, i) => [
        [step.id, i] as const,
        ...step.elements.map(({ id }) => [id, i] as const),
      ]),
    );

  // The page of the first thing a rule changes
  const near = (rule: FormLogicRule) =>
    rule.actions
      .flatMap((action) =>
        action.type === "setVisible"
          ? action.targets.map((target) =>
              typeof target === "string"
                ? target
                : "question" in target
                  ? target.question
                  : target.list,
            )
          : [action.target],
      )
      .map((id) => pageOf.get(id))
      .find((page) => page !== undefined);

  // How far each rule may go: no further than the next rule with a page of its own
  const limits = rules.map(() => steps.length);

  for (let i = rules.length - 2, limit = steps.length; i >= 0; i--) {
    const own = index(rulePage(rules[i + 1]!));

    if (own >= 0) limit = Math.min(limit, own);
    limits[i] = limit;
  }

  for (const [i, formRule] of rules.entries()) {
    const step = placeRule(rulePage(formRule), near(formRule), limits[i]),
      { scope: _, ...rule } = formRule;

    if (!step) continue;
    let block = blocks.get(step);

    if (!block) {
      block = { id: claim(`${step.id}-logic`, taken), type: "logic", rules: [] };
      blocks.set(step, block);
      step.elements.push(block);
    }

    block.rules.push({
      ...rule,
      actions: rule.actions.map((action) =>
        action.type === "goTo"
          ? { type: action.type, target: action.target }
          : action.type === "setCompletionEnabled"
            ? { type: action.type, value: action.value }
            : action,
      ),
    });
  }

  return steps;
}

/** The flat run the canvas edits: each page, without its elements, followed by them (#42) and what it places there. */
export const nativeBlocks = (
  form: Pick<AnyPlacedForm, "logic" | "calculated"> & { steps: readonly AnyStep[] },
): AnyFormBlock[] =>
  nativePlacedSteps(form).flatMap(({ elements, ...page }) => [page, ...elements]);

/** Groups a flat run that starts with a page into steps: each page holds the blocks after it (#42). */
export const nativeSteps = (blocks: readonly AnyFormBlock[]): AnyPlacedStep[] =>
  blocks.reduce<AnyPlacedStep[]>((steps, block) => {
    if (block.type === "page") steps.push({ ...block, elements: [] });
    else steps.at(-1)!.elements.push(block);

    return steps;
  }, []);

// A rule id v2 accepts (#64): a camelCase part becomes kebab-case, and one that doesn't start with a letter, such as
// a new rule's UUID, starts "rule-". Nothing names a rule, so export may rename one.
const ruleId = (id: string) => {
  const slug = id
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

  return /^[a-z]/.test(slug) ? slug : slug ? `rule-${slug}` : "rule";
};

const withoutKey = (repeat: PageRepeat): v2.PageRepeat => {
  const { key: _key, ...rest } = repeat;

  return rest;
};

/** The email processors the canvas's notification settings send (C5, #65): none for one turned off. */
export const nativeNotificationProcessors = (
  notifications: FormNotifications = {},
): Extract<v2.Processor, { type: "email" }>[] =>
  [notifications.applicant, notifications.department].flatMap((notification) =>
    notification?.enabled
      ? [
          {
            type: "email" as const,
            config: {
              recipient: notification.recipient,
              ...(notification.subject !== undefined && { subject: notification.subject }),
            },
          },
        ]
      : [],
  );

/**
 * The canvas's notification settings for a definition's processors (C5): the first email to an answer is the
 * applicant's, and the first to the department or the contact address the department's, each without a label and
 * with a plain-text subject. `at` is each one's index. Every other processor is kept as it is (#69).
 */
export function nativeNotifications(processors: readonly v2.Processor[] = []) {
  const notifications: FormNotifications = {},
    at: { [Role in keyof FormNotifications]?: number } = {};

  processors.forEach(({ type, config }, index) => {
    if (type !== "email" || config.label !== undefined) return;
    const { recipient, subject } = config;

    if (subject !== undefined && typeof subject !== "string") return;
    const extra = subject === undefined ? {} : { subject };

    if (typeof recipient === "object" && "answer" in recipient && !("scope" in recipient)) {
      if (notifications.applicant) return;
      notifications.applicant = { enabled: true, recipient, ...extra };
      at.applicant = index;
    } else if (
      typeof recipient === "object" &&
      (("context" in recipient && recipient.context === "departmentEmail") ||
        "contact" in recipient)
    ) {
      if (notifications.department) return;
      notifications.department = { enabled: true, recipient, ...extra };
      at.department = index;
    }
  });

  return { notifications, at };
}

/**
 * The processors export writes (#69): the definition's own, each where it was and as it was, but the two notification
 * emails written from the canvas's settings, and left out when turned off. One turned on that the definition didn't
 * send goes last, so no other processor moves and the definition round-trips as written (#69).
 */
export function nativeProcessors(
  processors: readonly v2.Processor[] = [],
  notifications: FormNotifications = {},
): v2.Processor[] {
  const { at } = nativeNotifications(processors),
    email = (role: keyof FormNotifications) =>
      nativeNotificationProcessors({ [role]: notifications[role] });

  return [
    ...processors.flatMap((processor, index) =>
      index === at.applicant
        ? email("applicant")
        : index === at.department
          ? email("department")
          : [processor],
    ),
    ...(at.applicant === undefined ? email("applicant") : []),
    ...(at.department === undefined ? email("department") : []),
  ];
}

/** What a diagnostic's path holds in a form: an id, or the reference or target that names one. */
export function nativePathValues(form: AnyFormDefinition, path: NativePath): unknown[] {
  const value = path.reduce<unknown>(
    (at, part) =>
      at && typeof at === "object"
        ? Object.entries(at).find(([key]) => key === String(part))?.[1]
        : undefined,
    form,
  );

  return value && typeof value === "object" ? Object.values(value) : [value];
}

/**
 * The form with `blocks` as its content (#43): each page holds its questions and content, and its logic rules and
 * calculated values move to form level. One on a repeating page takes it as its `scope`; a goTo names the page it
 * leaves and setCompletionEnabled its page. A rule id used again takes the next free suffix: v2's rule ids are unique
 * across the form, the canvas's only within their logic block.
 *
 * What only the editing document holds stays there (#65): a page boundary's `type`, a repeat's `key` (in v2 the
 * page's own key, left out when it is the page id), a calculated value's `name` and `visible`, and the notification
 * settings, which become email processors among the definition's own (#69).
 */
export function nativeFormFromBlocks(
  form: Omit<AnyPlacedForm, "steps"> & { steps: readonly AnyStep[] },
  blocks: readonly AnyFormBlock[],
): AnyFormDefinition {
  const {
      steps: _,
      logic: __,
      calculated: ___,
      settings: editorSettings,
      processors: kept,
      ...rest
    } = form,
    { notifications, ...settings } = editorSettings,
    processors = nativeProcessors(kept, notifications);

  const steps: AnyFormStep[] = [],
    logic: FormLogicRule[] = [],
    calculated: FormCalculated[] = [],
    ruleIds = new Set<string>();

  for (const block of blocks) {
    if (block.type === "page") {
      const { type: _type, id, key: own, repeat, ...page } = block,
        key = repeat ? repeat.key : own;

      steps.push({
        id,
        ...(key !== undefined && key !== id && { key }),
        ...page,
        ...(repeat && { repeat: withoutKey(repeat) }),
        elements: [],
      });
      continue;
    }

    const page = steps.at(-1)!,
      scope = page.repeat && { scope: page.id };

    if (block.type === "logic")
      for (const rule of block.rules)
        logic.push({
          ...rule,
          id: claim(ruleId(rule.id), ruleIds),
          actions: rule.actions.map((action) =>
            action.type === "goTo"
              ? { ...action, from: page.id }
              : action.type === "setCompletionEnabled"
                ? { ...action, target: page.id }
                : action,
          ),
          ...scope,
        });
    else if (block.type === "calculated") {
      const { type: _type, name: _name, visible: _visible, ...value } = block;
      // SAFETY: a value may still lack its expression; validateFormDefinition reports it where it is.
      calculated.push({ ...value, ...scope } as FormCalculated);
    } else if (
      block.type === "question" &&
      block.kind === "choice" &&
      block.config instanceof Object &&
      !("presentation" in block.config)
    ) {
      // v2 always names a choice's presentation; the canvas's radios and checkboxes leave it to their selection
      const multiple = "selection" in block.config && block.config.selection === "multiple";

      page.elements.push({
        ...block,
        config: { ...block.config, presentation: multiple ? "checkboxes" : "radio" },
      });
    } else if (block.type === "question" && block.component)
      page.elements.push(nativeRefElement(block));
    else page.elements.push(block);
  }

  return {
    ...rest,
    settings,
    steps,
    ...(logic.length > 0 && { logic }),
    ...(calculated.length > 0 && { calculated }),
    ...(processors.length > 0 && { processors }),
  };
}

export function visitNativeReferences(
  form: Omit<AnyPlacedForm, "steps"> & { steps: readonly AnyStep[]; processors?: v2.Processor[] },
  visitor: NativeReferenceVisitor,
): void {
  for (const { block, path } of nativeFormEntries(form))
    visitNativeBlockReferences(block, visitor, path);

  form.calculated?.forEach((value, index) => {
    const at = ["calculated", index];

    if (value.scope !== undefined)
      visitor({ kind: "page", id: value.scope, path: [...at, "scope"], blockId: value.id });
    visitNativeBlockReferences({ ...value, type: "calculated" }, visitor, at);
  });

  // A rule visits as a logic block of one rule, its paths from the rule
  form.logic?.forEach((rule, index) =>
    visitNativeBlockReferences({ id: rule.id, type: "logic", rules: [rule] }, (reference) =>
      visitor({ ...reference, path: ["logic", index, ...reference.path.slice(2)] }),
    ),
  );

  if (form.description !== undefined)
    visitNativeBlockReferences(
      { id: form.id, type: "content", kind: "paragraph", content: form.description },
      (ref) => visitor({ ...ref, path: ["description", ...ref.path.slice(1)], blockId: undefined }),
      [],
    );
  const applicant = form.settings.notifications?.applicant;

  if (applicant)
    visitor({
      kind: "answer",
      id: applicant.recipient.answer,
      scope: "form",
      path: ["settings", "notifications", "applicant", "recipient", "answer"],
    });

  // What each processor reads (#69), so a rename or copy follows into the processors the canvas keeps. In a
  // definition the applicant's notification is an email processor (C5).
  form.processors?.forEach((processor, index) => {
    const at = ["processors", index, "config"],
      id = (kind: "question" | "page", value: string, path: NativePath) =>
        visitor({ kind, id: value, path: [...at, ...path] });

    // An expression visits as a calculated value's, its paths from the processor's field
    const expression = (value: Expression, path: NativePath) =>
      visitNativeBlockReferences(
        { id: form.id, type: "calculated", valueType: "string", expression: value },
        (reference) =>
          visitor({
            ...reference,
            path: [...at, ...path, ...reference.path.slice(1)],
            blockId: undefined,
          }),
      );

    switch (processor.type) {
      case "cams": {
        const { applicant, excludeSteps, catchmentRouting } = processor.config;

        applicant.name.forEach((name, k) => id("question", name, ["applicant", "name", k]));
        id("question", applicant.email, ["applicant", "email"]);
        id("question", applicant.phone, ["applicant", "phone"]);
        excludeSteps?.forEach((page, k) => id("page", page, ["excludeSteps", k]));

        if (catchmentRouting) {
          id("question", catchmentRouting.coordinates, ["catchmentRouting", "coordinates"]);
          id("question", catchmentRouting.parish, ["catchmentRouting", "parish"]);
        }

        break;
      }

      case "payment":
        for (const field of [
          "paymentCode",
          "amount",
          "description",
          "customerEmail",
          "customerName",
        ] as const)
          expression(processor.config[field], [field]);
        break;
      case "webhook":
        for (const [name, value] of Object.entries(processor.config.headers ?? {}))
          expression(value, ["headers", name]);
        break;
      case "email": {
        const { recipient, subject } = processor.config;

        if (typeof recipient === "object" && "answer" in recipient)
          visitor({
            kind: "answer",
            id: recipient.answer,
            scope: "form",
            path: [...at, "recipient", "answer"],
          });
        else if (
          typeof recipient === "object" &&
          !("contact" in recipient || "context" in recipient)
        )
          expression(recipient, ["recipient"]);

        if (subject !== undefined) expression(subject, ["subject"]);
      }
    }
  });
}

export type NativeIdentityMaps = {
  blocks: ReadonlyMap<string, string>;
  options?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  listItems?: ReadonlyMap<string, ReadonlyMap<string, string>>;
  /** Keyed by the original owning block ID, not by an ambiguous scope-local submitted key. */
  keys?: ReadonlyMap<string, string>;
};

export function remapNativeForm<
  F extends Omit<AnyPlacedForm, "steps"> & { steps: readonly AnyStep[] },
>(form: F, maps: NativeIdentityMaps): F {
  const result = structuredClone(form);

  const setPath = (path: NativePath, value: string) => {
    let object: unknown = result;

    for (const part of path.slice(0, -1)) {
      // SAFETY: The visitor emits paths from form itself; result is its detached clone.
      // Traversal retains unknown values and only the final emitted reference is overwritten.
      object = (object as Record<string | number, unknown>)[part];
    }

    // SAFETY: The final parent/key exists in the same clone for the emitted reference path.
    (object as Record<string | number, unknown>)[path[path.length - 1]!] = value;
  };

  visitNativeReferences(form, (reference) => {
    if (reference.kind === "context") return;

    const mapped =
      reference.kind === "option"
        ? maps.options?.get(reference.ownerId!)?.get(reference.id)
        : reference.kind === "list-item"
          ? maps.listItems?.get(reference.ownerId!)?.get(reference.id)
          : maps.blocks.get(reference.id);

    if (mapped !== undefined) setPath(reference.path, mapped);
  });

  const own = (input: AnyFormBlock) => {
    // SAFETY: Only built-in kind-owned identity slots are inspected here; custom
    // configuration remains opaque and is remapped by its installed module handler.
    const block = input as FormBlock<QuestionBase>;
    const old = block.id;
    block.id = maps.blocks.get(old) ?? old;

    if (block.type === "question") {
      if (maps.keys?.has(old)) block.key = maps.keys.get(old)!;
      block.options?.forEach((option) => {
        option.id = maps.options?.get(old)?.get(option.id) ?? option.id;
      });

      if (Array.isArray(block.hint))
        for (const child of block.hint)
          if (typeof child === "object" && "type" in child && child.type === "content") own(child);
    } else if (block.type === "page" && block.repeat && maps.keys?.has(old))
      block.repeat.key = maps.keys.get(old)!;
    else if (block.type === "calculated" && block.key !== undefined && maps.keys?.has(old))
      block.key = maps.keys.get(old)!;
    else if (block.type === "content" && block.kind === "list" && Array.isArray(block.config.items))
      for (const item of block.config.items.flatMap((item) => [item, ...(item.items ?? [])]))
        item.id = maps.listItems?.get(old)?.get(item.id) ?? item.id;
    else if (block.type === "content" && (block.kind === "expandable" || block.kind === "callout"))
      block.config?.blocks?.forEach(own);
  };

  // The pages themselves, placed or not, so their ids change in place
  for (const step of result.steps)
    for (const block of [step, ...step.elements])
      // SAFETY: a definition page has no `type`, so `own` only renames its id.
      own(block as AnyFormBlock);

  for (const value of result.calculated ?? []) {
    const old = value.id;
    value.id = maps.blocks.get(old) ?? old;

    if (value.key !== undefined && maps.keys?.has(old)) value.key = maps.keys.get(old)!;
  }

  return result;
}

type RoundTripDifference = { path: NativePath; blockId?: string; message?: string };

/**
 * Where the form the canvas exports first differs from the one it imported, or undefined when it keeps everything.
 * Element order is compared by placement (nativePlacementOrder), and an element is named where the imported form
 * lists it. Logic is judged in element order, though (v2 logic.ts, "Order"), so a reorder that keeps every placement
 * is still refused, at the rule, when it moves what a rule changes past what it reads on that page (#281).
 */
export function nativeRoundTripDifference(
  imported: AnyFormDefinition,
  exported: AnyFormDefinition,
): RoundTripDifference | undefined {
  const before = nativePlacementOrder(imported),
    path = nativeSemanticDifference(before, nativePlacementOrder(exported));

  if (!path) return logicOrderDifference(imported, exported);
  const [steps, page, elements, at, ...within] = path;

  if (
    steps !== "steps" ||
    elements !== "elements" ||
    typeof page !== "number" ||
    typeof at !== "number"
  )
    return { path };
  const element = before.steps[page]?.elements[at];

  return element
    ? {
        path: [
          "steps",
          page,
          "elements",
          imported.steps[page]!.elements.indexOf(element),
          ...within,
        ],
        blockId: v2.effectiveId(element),
      }
    : { path };
}

/** The first rule whose target and a question it reads sit on one page in a different order in the two forms. */
function logicOrderDifference(
  imported: AnyFormDefinition,
  exported: AnyFormDefinition,
): RoundTripDifference | undefined {
  // The blocks in a hint (a ref's overridden one too), callout or expandable, at any depth: logic judges each where
  // its holder is listed
  const held = (block: AnyFormStep["elements"][number] | AnyFormBlock): string[] => {
    // SAFETY: only the built-in nesting slots are read, and only the blocks in them
    const { hint, config, overrides } = block as {
      hint?: unknown;
      config?: { blocks?: unknown };
      overrides?: { hint?: unknown };
    };

    return [hint, config?.blocks, overrides?.hint]
      .flatMap((slot) => (Array.isArray(slot) ? slot : []))
      .filter((child): child is AnyFormBlock => typeof child === "object" && "type" in child)
      .flatMap((child) => [child.id, ...held(child)]);
  };

  const positions = (form: AnyFormDefinition) =>
    new Map(
      form.steps.flatMap((step, page) =>
        step.elements.flatMap((element, at) =>
          [v2.effectiveId(element), ...held(element)].map((id) => [id, { page, at }] as const),
        ),
      ),
    );

  const before = positions(imported),
    after = positions(exported),
    rules = imported.logic ?? [];

  // What a rule changes on a page (an option, part or list item at its question or list) and what it reads
  const references = (rule: FormLogicRule) => {
    const targets: string[] = [],
      reads: string[] = [],
      values: string[] = [];

    visitNativeBlockReferences(
      { id: rule.id, type: "logic", rules: [rule] },
      ({ kind, id, path }) => {
        // ["rules", 0, "when", …] or ["rules", 0, "actions", index, "targets" | "target" | "value", …]
        if (path[2] === "actions" && (path[4] === "targets" || path[4] === "target")) {
          if (kind === "block" || kind === "question") targets.push(id);
        } else if (kind === "answer" || kind === "question") reads.push(id);
        else if (kind === "value") values.push(id);
      },
    );

    return { targets, reads, values };
  };

  // A calculated value is worked out where it is read, with its setValue rules: reading it reads what they read
  const valueReads = (id: string, seen: Set<string>): string[] => {
    if (seen.has(id)) return [];
    seen.add(id);
    const reads: string[] = [];

    for (const value of imported.calculated ?? [])
      if (value.id === id)
        visitNativeBlockReferences({ ...value, type: "calculated" }, (reference) => {
          if (reference.kind === "answer") reads.push(reference.id);
          else if (reference.kind === "value") reads.push(...valueReads(reference.id, seen));
        });

    for (const rule of rules)
      if (rule.actions.some((action) => action.type === "setValue" && action.target === id))
        reads.push(...ruleReads(rule, seen));

    return reads;
  };

  const ruleReads = (rule: FormLogicRule, seen: Set<string>): string[] => {
    const { reads, values } = references(rule);

    return [...reads, ...values.flatMap((id) => valueReads(id, seen))];
  };

  for (const [index, rule] of rules.entries()) {
    const reads = ruleReads(rule, new Set());

    for (const target of references(rule).targets)
      for (const read of reads) {
        const [t0, r0, t1, r1] = [
          before.get(target),
          before.get(read),
          after.get(target),
          after.get(read),
        ];

        if (t0 && r0 && t1 && r1 && t0.page === r0.page && t0.at < r0.at !== t1.at < r1.at)
          return {
            path: ["logic", index],
            blockId: rule.id,
            message: `This rule changes "${target}" and reads "${read}", on one page, and is judged in page order. The canvas lists an element right after what it sits under, which puts these two the other way round, so it could change what the rule decides. List the nested element right after what it sits under, then import again.`,
          };
      }
  }

  return undefined;
}
