import { format } from "date-fns";
import { $getRoot, type LexicalNode } from "lexical";
import { $setSettings } from "../../canvas/block-state";
import type { NativeScalar, RichText, ValidationRule } from "./schema/types";
import type { ErrorMessage, RuleName } from "../../model/validation-messages";
import { isAuthoredMessage, isFieldless } from "../../model/validation-messages";
import type { Setting } from "../../model/settings";
import { parseDay } from "../../model/dates";
import { formatMessage } from "../../canvas/preset-settings";
import { kindName } from "../../canvas/readable-ids";
import { selectionRequiredMessage, withVerb } from "../../fields/field-wording";
import { fileExtensions, fileTypesOf } from "../../fields/file-upload-file-types";
import { $native, $setNative, type NativeNodeData } from "./native-state";
import { nativeQuestionSettings } from "./native-settings";
import { $formDefinition } from "../../canvas/form-context";

type Question = NonNullable<NativeNodeData["question"]>;

type MessageContext = { kind: string; label: string; optionCount: number };

/** The wording a built-in field type has of its own, by its canvas kind; anything else takes the general wording. */
function kindMessage(
  rule: RuleName,
  { kind, label, optionCount, value }: MessageContext & { value?: Setting },
) {
  switch (kind) {
    // Legacy-ssb only: a native date question takes minAge/maxAge, never min/max. Goes with the adapter (#40).
    case "date":
      return rule === "min"
        ? `Age must be ${value} or over`
        : rule === "max"
          ? `Age must be ${value} or under`
          : undefined;
    case "file-upload":
      return rule === "required" && !label.trim().endsWith("?")
        ? withVerb(
            "Upload",
            (label.trim() || "File upload")
              .replace(/[?:]$/, "")
              .trim()
              .replace(/^[A-Z][a-z]/, (start) => start[0]!.toLowerCase() + start[1]),
          )
        : rule === "fileTypes"
          ? `The file must be a ${fileExtensions(fileTypesOf({ allowedFiles: value ?? [] }))}`
          : rule === "itemMaxSize"
            ? `The file must be smaller than ${value}MB`
            : rule === "minItems"
              ? `Upload at least ${value} files`
              : rule === "maxItems"
                ? `Upload no more than ${value} files`
                : undefined;
    case "multiple-choice":
      return rule === "required" ? selectionRequiredMessage(label, "Radios") : undefined;
    // The standard declaration's message (#2920, apps/api declaration-wording.spec.ts)
    case "declaration":
      return rule === "required" ? "You must confirm the declaration to continue." : undefined;
    case "checkboxes":
      return rule === "required"
        ? optionCount === 1
          ? "You must confirm the declaration to continue"
          : selectionRequiredMessage(label, "Checkboxes")
        : undefined;
    case "dropdown":
      return rule === "required" ? selectionRequiredMessage(label, "Dropdown") : undefined;
    case "checkbox-accordion":
      return rule === "required"
        ? selectionRequiredMessage(label, "Grouped checkboxes")
        : undefined;
  }
}

const dateText = (value: Setting | undefined) => {
  const day = parseDay(value);

  return day ? format(day, "d MMMM yyyy") : String(value ?? "");
};

/** A rule's default message, worded from the question's current label. */
export function defaultMessage(rule: RuleName, ctx: MessageContext & { value?: Setting }) {
  const { kind, value } = ctx;
  const own = kindMessage(rule, ctx);

  if (own !== undefined) return own;
  const label = ctx.label.trim() || kindName(kind);
  const question = label.endsWith("?");

  const phrase = (label.replace(/[?:]$/, "").trim() || kindName(kind)).replace(
    /^[A-Z][a-z]/,
    (start) => start[0]!.toLowerCase() + start[1],
  );

  const capital = phrase.charAt(0).toUpperCase() + phrase.slice(1);
  const answer = question ? "Your answer" : capital;
  const date = question ? "The date" : capital;

  switch (rule) {
    case "required": {
      if (question) return `Answer “${label}”`;
      const message = withVerb("Enter", phrase);

      return isFieldless(message) ? `Answer “${label}”` : message;
    }

    case "minLength":
      return `${answer} must be ${value} characters or more`;
    case "maxLength":
      return `${answer} must be ${value} characters or less`;
    case "min":
      return `${answer} must be ${value} or more`;
    case "max":
      return `${answer} must be ${value} or less`;
    case "email":
      return "Enter an email address in the correct format, like name@example.com";
    case "phone":
      return "Enter a telephone number, like 246 123 4567";
    case "before":
      return `${date} must be before ${dateText(value)}`;
    case "after":
      return `${date} must be after ${dateText(value)}`;
    case "onOrAfter":
    case "onOrBefore": {
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A date range is the one object-shaped setting value a date rule takes.
      const range = value && typeof value === "object" && !Array.isArray(value) ? value : undefined;

      if (range?.from && range.to)
        return `${date} must be between ${dateText(range.from)} and ${dateText(range.to)}`;

      return `${date} must be on or ${rule === "onOrAfter" ? "after" : "before"} ${dateText(range?.from ?? range?.to ?? value)}`;
    }

    case "past":
      return `${date} must be in the past`;
    case "pastOrToday":
      return `${date} must be today or in the past`;
    case "future":
      return `${date} must be in the future`;
    case "futureOrToday":
      return `${date} must be today or in the future`;
    case "pattern":
      return (
        formatMessage(String(value ?? ""), answer) ??
        `${question ? "Enter your answer" : withVerb("Enter", phrase)} in the correct format`
      );
    case "minSelection":
      return `Select at least ${value}`;
    case "maxSelection":
      return `Select no more than ${value}`;
    case "fileTypes":
    case "itemMaxSize":
    case "minItems":
    case "maxItems":
      return "Check this file";
  }
}

export type NativeErrorMessage = Omit<ErrorMessage, "rule"> & {
  native: true;
  rule: string;
  required?: boolean;
  format?: "email" | "phone";
  /** A rich-text message, such as one that shows an answer (#272): shown, kept and reset, but not typed over. */
  fixed?: true;
  /** Says why a kept message is empty (#346), so it doesn't read as broken. */
  note?: string;
};

const ruleLabels: Record<ValidationRule["type"], string> = {
  minLength: "Minimum length",
  maxLength: "Maximum length",
  minimum: "Minimum value",
  maximum: "Maximum value",
  minAge: "Minimum age",
  maxAge: "Maximum age",
  minSelections: "Minimum choices",
  maxSelections: "Maximum choices",
  minFiles: "Minimum files",
  maxFiles: "Maximum files",
  maxFileSize: "Maximum file size",
  maxTotalFileSize: "Maximum total file size",
  maxDecimalPlaces: "Decimal places",
  fileTypes: "File types",
  pattern: "Format",
  integer: "Whole number",
  email: "Email address",
  phone: "Telephone number",
  equals: "Expected answer",
  dateBefore: "Latest date",
  dateAfter: "Earliest date",
  dateIn: "Permitted dates",
};

function ruleDefault(rule: ValidationRule, context: MessageContext): ValidationRule["message"] {
  const answer = context.label.trim() || "Your answer";

  // A bound on another answer names it, as v1 does (form-types v2/validation.ts, note 1): "Must be greater than {it}"
  if (
    (rule.type === "minimum" || rule.type === "maximum" || rule.type === "equals") &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A bound is a literal or an expression (#272).
    typeof rule.value === "object" &&
    "answer" in rule.value
  )
    return [
      rule.type === "equals"
        ? "Must equal "
        : rule.type === "minimum"
          ? rule.inclusive === false
            ? "Must be greater than "
            : "Must be at least "
          : rule.inclusive === false
            ? "Must be less than "
            : "Must be at most ",
      { answer: rule.value.answer },
    ];

  switch (rule.type) {
    case "integer":
      return `${answer} must be a whole number`;
    case "equals":
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A calculated value (#272) has no literal to name.
      return typeof rule.value === "object"
        ? `${answer} must match the expected answer`
        : `${answer} must be ${rule.value}`;
    case "maxDecimalPlaces":
      return rule.value === 0
        ? `${answer} must be a whole number`
        : `${answer} must have ${rule.value} decimal place${rule.value === 1 ? "" : "s"} or fewer`;
    case "maxTotalFileSize":
      return `The files must be smaller than ${rule.value}MB in total`;
    case "minAge":
      return `${answer} must be ${rule.value} years or older`;
    case "maxAge":
      return `${answer} must be ${rule.value} years or younger`;
    case "minimum":
    case "maximum":
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A calculated bound (#272) has no literal to name; this reads true whether or not it's inclusive.
      if (typeof rule.value === "object")
        return `${answer} is too ${rule.type === "minimum" ? "low" : "high"}`;

      return rule.inclusive === false
        ? `${answer} must be ${rule.type === "minimum" ? "more" : "less"} than ${rule.value}`
        : defaultMessage(rule.type === "minimum" ? "min" : "max", {
            ...context,
            value: rule.value,
          });
    case "dateIn":
      return `${answer} must be one of the permitted dates`;
    case "dateBefore":
    case "dateAfter": {
      const before = rule.type === "dateBefore";

      const today =
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Native date expressions are a typed scalar/reference/operator union; only a context reference can denote today.
        typeof rule.value === "object" && "context" in rule.value && rule.value.context === "today";

      const name: RuleName = today
        ? before
          ? rule.inclusive
            ? "pastOrToday"
            : "past"
          : rule.inclusive
            ? "futureOrToday"
            : "future"
        : before
          ? rule.inclusive
            ? "onOrBefore"
            : "before"
          : rule.inclusive
            ? "onOrAfter"
            : "after";

      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A fixed date can be formatted directly; other typed expressions need a general date message.
      return typeof rule.value === "string" || today
        ? defaultMessage(name, { ...context, value: today ? undefined : rule.value })
        : `${answer} must be ${rule.inclusive ? "on or " : ""}${before ? "before" : "after"} the permitted date`;
    }

    default: {
      const names = {
        minLength: "minLength",
        maxLength: "maxLength",
        minSelections: "minSelection",
        maxSelections: "maxSelection",
        minFiles: "minItems",
        maxFiles: "maxItems",
        maxFileSize: "itemMaxSize",
        fileTypes: "fileTypes",
        pattern: "pattern",
        email: "email",
        phone: "phone",
      } as const;

      return defaultMessage(names[rule.type], {
        ...context,
        value: rule.type === "pattern" ? rule.pattern : "value" in rule ? rule.value : undefined,
      });
    }
  }
}

/** A rich-text message as the menu shows it: an answer or value it shows is its id in braces, such as {start-year}. */
const messageText = (message: RichText): string =>
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- RichText is a string or a list of parts.
  typeof message === "string"
    ? message
    : message
        .map((part) =>
          // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A part is a string or a tagged object.
          typeof part === "string"
            ? part
            : "text" in part
              ? part.text
              : "break" in part
                ? " "
                : "link" in part
                  ? messageText(part.content)
                  : `{${"answer" in part ? part.answer : "value" in part ? part.value : part.context}}`,
        )
        .join("");

/** A message an opened form holds that reads as none written, such as `error: ""` (#346, #359), as it was written. */
const keptMessage = (message: RichText): RichText =>
  Array.isArray(message) &&
  message.length === 1 &&
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- A rich-text part is a string or a tagged object.
  typeof message[0] === "string" &&
  !isAuthoredMessage(message[0])
    ? message[0]
    : message;

/**
 * A message for the menu: plain text is edited, and the author's rich text is shown as it reads, fixed, until reset.
 * A rich message that is the default wording, as export writes it, is the default: it can be typed over.
 */
const menuMessage = (message: RichText, fallback: RichText) => {
  const own = isAuthoredMessage(message),
    worded = messageText(fallback),
    pinned = own && JSON.stringify(message) !== JSON.stringify(fallback),
    kept = keptMessage(message);

  return {
    message: own ? messageText(message) : worded,
    default: worded,
    pinned,
    // A kept message is plain text, so it can be typed over
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- RichText is a string or a list of parts.
    ...(pinned && typeof kept !== "string" && { fixed: true as const }),
    // A kept message that is blank says why, so it doesn't read as broken
    ...(kept !== message &&
      !messageText(message).trim() && { note: "Empty, as the opened file has it" }),
  };
};

/** A question's messages for the menu: each the author's own (pinned), or else its default from the current label. */
export function nativeErrorMessages(
  question: Question,
  context: MessageContext,
): NativeErrorMessage[] {
  const messages: NativeErrorMessage[] = (question.validation ?? []).map((rule) => ({
    native: true,
    rule: rule.id,
    label: ruleLabels[rule.type],
    ...menuMessage(rule.message, ruleDefault(rule, context)),
  }));

  if (
    (question.kind === "email" || question.kind === "phone") &&
    !question.validation?.some((rule) => rule.type === question.kind)
  ) {
    const fallback = defaultMessage(question.kind, context);
    let id = `${question.id}-${question.kind}`;
    let suffix = 2;

    while (question.validation?.some((rule) => rule.id === id))
      id = `${question.id}-${question.kind}-${suffix++}`;

    messages.push({
      native: true,
      rule: id,
      format: question.kind,
      label: ruleLabels[question.kind],
      message: fallback,
      default: fallback,
      pinned: false,
    });
  }

  if (question.required?.value)
    messages.unshift({
      native: true,
      rule: "required",
      required: true,
      label: "Required",
      ...menuMessage(question.required.message, defaultMessage("required", context)),
    });

  return messages;
}

/**
 * A question as exported: each message nobody wrote says what the question asks, worded from its current label
 * (“Enter your National ID number”), as the menu shows it. A kept one (nativeKeptMessages) is written as it was.
 */
export function $withDefaultMessages<T extends Question>(question: T, context: MessageContext): T {
  const next = structuredClone(question);

  if (next.required)
    next.required.message =
      next.required.value && !isAuthoredMessage(next.required.message)
        ? defaultMessage("required", context)
        : keptMessage(next.required.message);

  for (const rule of next.validation ?? [])
    rule.message = isAuthoredMessage(rule.message)
      ? keptMessage(rule.message)
      : ruleDefault(rule, context);

  return next;
}

/** Writes the author's message, or none, so the default from the label applies again (Reset to default). */
export function $setNativeErrorMessage(
  node: LexicalNode,
  error: NativeErrorMessage,
  text: string | undefined,
) {
  const question = $native(node).question;

  if (!question) return;
  const message = text?.trim() ? text : "";

  // An email or phone format message is only stored once the author writes one
  if (error.format && !message && !question.validation?.some((rule) => rule.id === error.rule))
    return;

  const next: Question = {
    ...question,
    ...(error.required && question.required
      ? { required: { ...question.required, message } }
      : {
          validation:
            error.format && !question.validation?.some((rule) => rule.id === error.rule)
              ? [...(question.validation ?? []), { id: error.rule, type: error.format, message }]
              : question.validation?.map((rule) =>
                  rule.id === error.rule ? { ...rule, message } : rule,
                ),
        }),
  };

  for (const member of $getRoot().getChildren())
    if ($native(member).question?.id === question.id) {
      $setNative(member, { question: next });
      $setSettings(member, { errors: nativeQuestionSettings(next, $formDefinition()).errors });
    }
}

export function parseOptionValue(text: string, previous: NativeScalar): NativeScalar | undefined {
  if (!text.trim()) return undefined;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Parse the text-input boundary according to the option's existing native scalar type.
  if (typeof previous === "number") {
    const value = Number(text);

    return Number.isFinite(value) ? value : undefined;
  }

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Boolean options accept their two literal values without changing the native scalar type.
  if (typeof previous === "boolean")
    return text === "true" ? true : text === "false" ? false : undefined;

  return text;
}

export function optionValueError(text: string, previous: NativeScalar): string | null {
  if (!text.trim()) return "Enter an option value";

  if (parseOptionValue(text, previous) !== undefined) return null;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- Invalid text receives the message for its existing native scalar type.
  return typeof previous === "number" ? "Enter a number" : "Enter true or false";
}
