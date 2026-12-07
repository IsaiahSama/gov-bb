/** @deprecated Retained for legacy authoring; use parseContentMarkdown and parsePageComponent for the current dialect. */
export const LANDING_COMPONENT_NAMES = [
  "notice",
  "actions",
  "details",
] as const;

/** @deprecated Retained for legacy authoring; use parseContentMarkdown and parsePageComponent for the current dialect. */
export type LandingComponentName = (typeof LANDING_COMPONENT_NAMES)[number];
/** @deprecated Retained for legacy authoring; use parseContentMarkdown and parsePageComponent for the current dialect. */
export type ActionVariant = "primary" | "secondary";

/** @deprecated Retained for legacy authoring; use parseContentMarkdown and parsePageComponent for the current dialect. */
export interface StartLinkMarker {
  label: string;
  href: string;
}

/** @deprecated Retained for legacy authoring; use stringifyContentMarkdown for the current dialect. */
export function escapeDirectiveAttribute(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/** @deprecated Retained for legacy authoring; use stringifyContentMarkdown for the current dialect. */
export function unescapeDirectiveAttribute(value: string): string {
  let result = "";
  for (let cursor = 0; cursor < value.length; cursor += 1) {
    const character = value[cursor];
    const next = value[cursor + 1];
    if (character === "\\" && (next === "\\" || next === '"')) {
      result += next;
      cursor += 1;
    } else {
      result += character;
    }
  }
  return result;
}

export {
  parseLegacyPageStartLink,
  serializeLegacyPageStartLink,
} from "#govbbmarkd/legacy-start-link";
export {
  parseLegacyHighlights,
  serializeLegacyHighlights,
  type LegacyHighlight,
} from "#govbbmarkd/legacy-highlights-html";
export { isHtmlBreak } from "#govbbmarkd/html-break";
