import type { v2 } from "./engine";

/*
 * The form definition is the engine's: every definition type here is the contract's (`v2.*` in
 * @govtech-bb/form-types, #65). The rest are the canvas's own: the editing document's flat run of blocks (a page
 * boundary, then its elements, logic blocks and calculated values), and the erased envelopes installed modules are
 * dispatched through.
 */

export type NativeScalar = string | number | boolean;

export type JsonValue = NativeScalar | null | JsonValue[] | { [key: string]: JsonValue };

export type NativeScope = "form" | "current";

export type NativeValueType =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "time"
  | "string[]"
  | "number[]"
  | "boolean[]"
  | "file[]";

// The contract's definition types
export type RichText = v2.RichText;

export type RichTextInline = Exclude<RichText, string>[number];

export type NativeReferenceValue = v2.Reference;

export type DisplayReference = Extract<
  RichTextInline,
  { answer: string } | { value: string } | { context: string }
>;

export type DisplayFormat = NonNullable<DisplayReference["format"]>;

export type TextMark = NonNullable<Extract<RichTextInline, { text: string }>["marks"]>[number];

export type Expression = v2.Expression;

export type Condition = v2.Condition;

export type FormLogicAction = v2.LogicAction;

export type FormLogicRule = v2.LogicRule;

export type VisibilityTarget = Extract<FormLogicAction, { type: "setVisible" }>["targets"][number];

export type QuestionRepeat = v2.QuestionRepeat;

export type QuestionOption = v2.Option;

// What the canvas's field modules edit of a question (#65): validation messages in plain text, the canvas's rule
// types, and a literal bound on minimum, maximum and equals. Validation refuses the rest of the contract's, where it
// is.
type RuleOf<T> = v2.ValidationRule extends infer R
  ? R extends { type: infer U }
    ? T extends U
      ? R
      : never
    : never
  : never;

type CanvasRule<T extends v2.ValidationRule["type"]> = T extends
  | "maxDecimalPlaces"
  | "maxTotalFileSize"
  ? never
  : Omit<RuleOf<T>, "type" | "message" | "value"> & { type: T; message: string } & (T extends
        | "minimum"
        | "maximum"
        ? { value: number }
        : T extends "equals"
          ? { value: NativeScalar }
          : Pick<RuleOf<T>, Extract<"value", keyof RuleOf<T>>>);

export type ValidationRule = CanvasRule<v2.ValidationRule["type"]>;

/**
 * The component a question places, kept in the editing document while the canvas shows the question hydrated (#74):
 * its ref, the overrides it was imported with, and whether it wrote an id or key that matched the default. Export
 * writes the ref and the overrides the question now needs, and an id or key the ref wrote.
 */
export type QuestionComponent = Pick<v2.ComponentRef, "ref" | "overrides"> & {
  writesId?: true;
  writesKey?: true;
};

type CanvasQuestion<Q> = Q extends unknown
  ? Omit<Q, "required" | "validation"> & {
      required?: { value: boolean; message: string };
      validation?: ValidationRule[];
      component?: QuestionComponent;
    }
  : never;

/** A question the canvas's field modules edit: the contract's, but `hidden`, as above. */
export type QuestionBlock = CanvasQuestion<Exclude<v2.Question, { kind: "hidden" }>>;

export type ContentBlock = v2.ContentBlock;

export type Layout = NonNullable<ContentBlock["layout"]>;

export type QuestionParts = NonNullable<Extract<QuestionBlock, { kind: "date" }>["parts"]>;

export type FormCalculated = v2.Calculated;

export type FormDefinitionV2 = v2.FormDefinition;

export type PageRole = v2.Page["role"];

export type InputWidth = NonNullable<Extract<QuestionBlock, { kind: "choice" }>["config"]["width"]>;

export type TextConfig = NonNullable<Extract<QuestionBlock, { kind: "email" }>["config"]>;

export type ChoiceConfig = Extract<QuestionBlock, { kind: "choice" }>["config"];

// The editing document's own shapes

/** A rule in a logic block: its page names where goTo leaves from and whose Continue it sets (#43). */
export type LogicAction =
  | Exclude<FormLogicAction, { type: "goTo" | "setCompletionEnabled" }>
  | { type: "goTo"; target: string }
  | { type: "setCompletionEnabled"; value: boolean };

export type LogicRule = Omit<FormLogicRule, "actions" | "scope"> & { actions: LogicAction[] };

/** A repeating page's settings in the editing document, which keeps the page's key in `key` (v2: the page's own). */
export type PageRepeat = v2.PageRepeat & { key: string };

type PageOf<R extends PageRole> = Extract<v2.Page, { role: R }>;

/** The page boundary in the editing document: a v2 page's own properties, any role's, with no elements. */
export type PageBlock = Pick<v2.Page, "id" | "key" | "title" | "description" | "navigation"> &
  Partial<
    Pick<PageOf<"questions">, "visible"> &
      Pick<PageOf<"review">, "review"> &
      Pick<PageOf<"confirmation">, "hideReferenceNumber">
  > & { type: "page"; role: PageRole; repeat?: PageRepeat };

/** A calculated value as the canvas places it on a page. `name` and `visible` stay in the editing document (#65). */
export type CalculatedBlock = Omit<FormCalculated, "expression" | "scope"> & {
  type: "calculated";
  name?: string;
  expression?: Expression;
  visible?: boolean;
};

/** The canvas groups rules in logic blocks it places on a page. They exist only in the editor (#43). */
export type LogicBlock = { id: string; type: "logic"; rules: LogicRule[]; visible?: boolean };

/** The canvas's notification settings, which export writes as email processors (C5, #65). */
export type FormNotifications = {
  applicant?: { enabled: boolean; recipient: { answer: string }; subject?: string };
  department?: {
    enabled: boolean;
    recipient: { context: "departmentEmail" } | { contact: "email" };
    subject?: string;
  };
};

export type FormSettingsV2 = FormDefinitionV2["settings"] & { notifications?: FormNotifications };

// The erased envelopes installed modules are dispatched through: a question or content block of any kind

type AskedQuestion = Omit<Extract<QuestionBlock, { kind: "date" }>, "kind" | "default">;

export type QuestionBase = AskedQuestion & {
  kind: string;
  default?: NativeScalar | NativeScalar[] | { context: "today" };
  options?: QuestionOption[];
  config?: unknown;
};

export type NativeQuestion<K extends string, C = never> = Omit<
  QuestionBase,
  "kind" | "config" | "default"
> & {
  kind: K;
  config?: C;
  default?: NativeScalar | NativeScalar[] | ("date" extends K ? { context: "today" } : never);
};

export type ContentBase = Omit<Extract<ContentBlock, { kind: "paragraph" }>, "kind"> & {
  kind: string;
  config?: unknown;
};

export type NativeContent<K extends string, C = never> = Omit<ContentBase, "kind" | "config"> & {
  kind: K;
  config?: C;
};

/** What a page holds. Logic and calculated values sit at form level (#43). */
export type FormElement<
  Q extends QuestionBase = QuestionBlock,
  C extends ContentBase = ContentBlock,
> = Q | C;

/**
 * A page, an element, or a calculated value or logic block the canvas places on a page: the flat run the canvas
 * edits and registry fragments hold.
 */
export type FormBlock<
  Q extends QuestionBase = QuestionBlock,
  C extends ContentBase = ContentBlock,
> = PageBlock | FormElement<Q, C> | CalculatedBlock | LogicBlock;

export type AnyFormBlock = FormBlock<QuestionBase, ContentBase>;

export type AnyFormElement = FormElement<QuestionBase, ContentBase>;

/** A v2 page whose elements are any installed module's (#42), or component refs (#74). */
export type AnyFormStep = Omit<PageBlock, "type" | "repeat"> & {
  repeat?: v2.PageRepeat;
  elements: (AnyFormElement | v2.ComponentRef)[];
};

/** A v2 definition whose elements are any installed module's. */
export type AnyFormDefinition = Omit<FormDefinitionV2, "steps"> & { steps: AnyFormStep[] };

/** A page with what the canvas places on it: its elements, calculated values and logic blocks (#43). */
export type AnyPlacedStep = PageBlock & { elements: Exclude<AnyFormBlock, PageBlock>[] };

/**
 * A form as the canvas copies and inserts it: each page as the editing document holds it, with its logic and
 * calculated values, and the canvas's notification settings beside the processors it keeps as they are (#69).
 */
export type AnyPlacedForm = Omit<AnyFormDefinition, "steps" | "settings"> & {
  settings: FormSettingsV2;
  steps: AnyPlacedStep[];
};
