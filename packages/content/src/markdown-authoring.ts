export {
  LANDING_COMPONENT_NAMES,
  escapeDirectiveAttribute,
  unescapeDirectiveAttribute,
  type LandingComponentName,
  type ActionVariant,
  type StartLinkMarker,
} from "@govtech-bb/govbbmarkd/legacy";
/** @deprecated Import the URL policy directly from @govtech-bb/govbbmarkd/content-url. */
export { isSafeContentUrl } from "@govtech-bb/govbbmarkd/content-url";

/** @deprecated Describes the old editor profiles, not the current Markdown grammar. */
export type MarkdownAuthoringProfile = "landing-page" | "form-content";

/** @deprecated Describes the old editor profiles, not the current Markdown grammar. */
export type MarkdownCompatibilityReasonCode =
  | "html-comment"
  | "specialist-component"
  | "unsupported-html"
  | "unsupported-directive"
  | "malformed-directive";

/** @deprecated Describes the old editor profiles, not the current Markdown grammar. */
export interface MarkdownCompatibilityReason {
  code: MarkdownCompatibilityReasonCode;
  message: string;
  token?: string;
}

/** @deprecated Describes the old editor profiles, not the current Markdown grammar. */
export type MarkdownCompatibility =
  | { mode: "visual"; reasons: [] }
  | { mode: "source-only"; reasons: MarkdownCompatibilityReason[] };
