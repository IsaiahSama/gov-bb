import type { NativePath } from "./diagnostics";
import { v2 } from "./engine";
import type { AnyFormDefinition, AnyFormStep, RichText, RichTextInline } from "./types";

/**
 * Where two values first differ, comparing every property and array position, or undefined when they are equal. In
 * particular omission is distinct from false/0/empty.
 */
function difference(left: unknown, right: unknown): (string | number)[] | undefined {
  if (Object.is(left, right)) return undefined;

  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return [];

  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) return [];

    for (let index = 0; index < Math.min(left.length, right.length); index++) {
      const at = difference(left[index], right[index]);

      if (at) return [index, ...at];
    }

    return left.length === right.length ? undefined : [];
  }

  for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
    if (!Object.hasOwn(left, key) || !Object.hasOwn(right, key)) return [key];

    // SAFETY: the guards above exclude null, scalars and arrays; indexed values remain unknown and are compared recursively.
    const at = difference(
      (left as Record<string, unknown>)[key],
      (right as Record<string, unknown>)[key],
    );

    if (at) return [key, ...at];
  }

  return undefined;
}

const exactEqual = (left: unknown, right: unknown): boolean => !difference(left, right);

/** Only text segmentation is canonicalized: adjacent equally marked runs merge, marks form a sorted set, empty text becomes a string, links recurse. */
export function normalizeNativeRichText(value: RichText): RichText {
  if (typeof value === "string") return value;
  const result: RichTextInline[] = [];

  const append = (inline: RichTextInline) => {
    if (typeof inline === "string" && typeof result[result.length - 1] === "string")
      result[result.length - 1] = String(result[result.length - 1]) + inline;
    else if (typeof inline === "object" && "text" in inline) {
      const previous = result.at(-1);

      if (
        previous &&
        typeof previous === "object" &&
        "text" in previous &&
        exactEqual(previous.marks, inline.marks)
      )
        previous.text += inline.text;
      else result.push(inline);
    } else result.push(inline);
  };

  for (const inline of value) {
    if (typeof inline === "string") append(inline);
    else if ("text" in inline) {
      const marks = inline.marks && [...new Set(inline.marks)].sort();

      if (!marks?.length) append(inline.text);
      else append({ text: inline.text, marks });
    } else if ("link" in inline)
      // SAFETY: a link holds no link (v2), and normalizing only merges and sorts what it holds.
      append({
        ...inline,
        content: normalizeNativeRichText(inline.content) as typeof inline.content,
      });
    else append(structuredClone(inline));
  }

  return !result.length
    ? ""
    : result.length === 1 && typeof result[0] === "string"
      ? result[0]
      : result;
}

function normalizeTextPositions(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalizeTextPositions);

  if (!value || typeof value !== "object") return value;
  // SAFETY: the guards above establish a non-null object; no property value is assumed to have a narrower type.
  const input = value as Record<string, unknown>;

  const result = Object.fromEntries(
    Object.entries(input).map(([key, item]) => [key, normalizeTextPositions(item)]),
  );

  const rich = (key: string) => {
    const field = input[key];

    if (
      typeof field === "string" ||
      (Array.isArray(field) &&
        field.every(
          (item) =>
            typeof item === "string" || (item && typeof item === "object" && !("type" in item)),
        ))
    )
      // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Compare native text positions without discarding incomplete draft data; import/export owns full rich-text validation.
      result[key] = normalizeNativeRichText(field as RichText);
  };

  if (input.schemaVersion === 2) rich("description");

  if (input.type === "page") {
    rich("title");
    rich("description");
  }

  if (input.type === "question") {
    rich("label");
    rich("hint");

    if (Array.isArray(input.options))
      result.options = input.options.map((option) => ({
        ...option,
        label: normalizeNativeRichText(option.label),
      }));

    if (
      input.kind === "choice" &&
      input.config &&
      typeof input.config === "object" &&
      "groups" in input.config &&
      Array.isArray(input.config.groups)
    )
      result.config = {
        // SAFETY: The config guard above and recursive object mapping preserve this object container.
        ...(result.config as object),
        groups: input.config.groups.map((group) => ({
          ...group,
          label: normalizeNativeRichText(group.label),
        })),
      };
  }

  if (input.type === "content") {
    rich("content");

    if (
      input.kind === "list" &&
      input.config &&
      typeof input.config === "object" &&
      "items" in input.config &&
      Array.isArray(input.config.items)
    )
      result.config = {
        // SAFETY: The config guard above and recursive object mapping preserve this object container.
        ...(result.config as object),
        items: input.config.items.map((item) => ({
          ...item,
          content: normalizeNativeRichText(item.content),
          ...(item.items && {
            items: item.items.map((child: { content: RichText }) => ({
              ...child,
              content: normalizeNativeRichText(child.content),
            })),
          }),
        })),
      };
  }

  if (input.type === "setLabel" || input.type === "setHint" || input.type === "setTitle")
    rich("value");

  return result;
}

export function nativeSemanticEqual(left: unknown, right: unknown): boolean {
  return exactEqual(normalizeTextPositions(left), normalizeTextPositions(right));
}

/**
 * Each page's elements in one order for where they are placed: an element placed under another (`layout.under`)
 * right after it, after the ones placed before it there, then the rest of the page as listed. Two orders that place
 * every element the same give the same order. The canvas writes an element right after what it sits under, so this
 * is how a form that lists it further down the page, as v1's buildFieldGroups allows, compares equal (#281).
 */
export function nativePlacementOrder(form: AnyFormDefinition): AnyFormDefinition {
  type Element = AnyFormStep["elements"][number];

  const under = (element: Element) => ("layout" in element ? element.layout?.under : undefined);

  return {
    ...form,
    steps: form.steps.map((step) => {
      const ids = new Set(step.elements.map(v2.effectiveId)),
        placed: Element[] = [];

      const host = (element: Element) => {
        const at = under(element);

        return at && ("block" in at ? at.block : at.question);
      };

      // Under one host, an option's elements stay together; which option comes first only has to be the same both sides
      const slot = (element: Element) => {
        const at = under(element);

        return at && "option" in at ? at.option : "";
      };

      const place = (element: Element) => {
        if (placed.includes(element)) return;
        placed.push(element);
        step.elements
          .filter((child) => host(child) === v2.effectiveId(element))
          .sort((a, b) => (slot(a) < slot(b) ? -1 : slot(a) > slot(b) ? 1 : 0))
          .forEach(place);
      };

      for (const element of step.elements) if (!ids.has(host(element) ?? "")) place(element);

      // Placed under itself, through others: the definition check refuses it, and it is still compared
      for (const element of step.elements) if (!placed.includes(element)) placed.push(element);

      return { ...step, elements: placed };
    }),
  };
}

/**
 * Where the form the canvas exports first differs from the one it imported, or undefined when it keeps everything.
 * Element order is compared by placement (nativePlacementOrder), and an element is named where the imported form
 * lists it.
 */
export function nativeRoundTripDifference(
  imported: AnyFormDefinition,
  exported: AnyFormDefinition,
): { path: NativePath; blockId?: string } | undefined {
  const before = nativePlacementOrder(imported);

  const path = difference(
    normalizeTextPositions(before),
    normalizeTextPositions(nativePlacementOrder(exported)),
  );

  if (!path) return undefined;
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

export function isDateOnly(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split("-").map(Number);

  if (!year || !month || !day || month > 12) return false;

  const days = [
    31,
    year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28,
    31,
    30,
    31,
    30,
    31,
    31,
    30,
    31,
    30,
    31,
  ];

  return day <= days[month - 1]!;
}

export function isTimeOnly(value: unknown): value is string {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value);
}

export function calendarMonthsBetween(start: string, end: string): number | undefined {
  if (!isDateOnly(start) || !isDateOnly(end)) return undefined;

  return (
    (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 +
    Number(end.slice(5, 7)) -
    Number(start.slice(5, 7))
  );
}

export function wholeCalendarYearsBetween(start: string, end: string): number | undefined {
  if (!isDateOnly(start) || !isDateOnly(end) || end < start) return undefined;
  const years = Number(end.slice(0, 4)) - Number(start.slice(0, 4));

  // Lexical month/day comparison places a non-leap February 28 before a February 29 anniversary.
  return years - (end.slice(5) < start.slice(5) ? 1 : 0);
}

export function calendarDaysBetween(start: string, end: string): number | undefined {
  if (!isDateOnly(start) || !isDateOnly(end)) return undefined;

  return (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000;
}
