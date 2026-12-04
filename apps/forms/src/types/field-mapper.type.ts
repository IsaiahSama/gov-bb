import type {
  Behaviour,
  ConditionalHint,
  ConditionalLabel,
  ConditionalTitle,
  ContactDetails,
  DateTimeFormat,
  GeocodeTargets,
  HtmlTypes,
  Option,
  OptionGroup,
  PrimitiveUI,
  SubmissionValues,
  ValidationRule,
} from "@govtech-bb/form-types";
import { fieldValueSchema } from "@govtech-bb/form-types";
import z from "zod";

export interface ClientPrimitive {
  id: string; // Step ID + field ID
  fieldId: string;
  stepId: string;
  name: string;
  label: string;
  /** Per-answer label overrides (#2521); the renderer and check-your-answers
   * resolve the effective label from live form values via `resolveFieldLabel`. */
  conditionalLabel?: ConditionalLabel[];
  htmlType: HtmlTypes;
  placeholder?: string;
  hint?: string;
  /** Per-answer hint overrides (#3637); the renderer resolves the effective
   * hint from live form values via `resolveFieldHint`. */
  conditionalHint?: ConditionalHint[];
  defaultValue?: unknown;
  disabled: boolean;
  hidden: boolean;
  options?: Option[];
  groups?: OptionGroup[];
  multiple?: boolean;
  mask?: string;
  /** HTML `step` for time/number inputs (time is in seconds). */
  step?: number;
  validations?: ValidationRule;
  behaviours?: Behaviour[];
  ui?: PrimitiveUI;
  /** For `address-lookup`: sibling fields to populate when a suggestion is
   * picked (see {@link GeocodeTargets}). */
  geocodeTargets?: GeocodeTargets;
  /**
   * Set on the parish an `address-lookup` on the same step fills from a located
   * address (one that writes a routing coordinate). Its value comes from the
   * location, so it renders read-only and is not validated on its own — the
   * address field requires the address to be located.
   */
  filledByAddressLookup?: boolean;
  /** Content element (`htmlType: "content"`) markdown body. */
  content?: string;
  /** Content element presentation: "inset" | "text" | "details" | "warning". */
  variant?: "inset" | "text" | "details" | "warning";
  /** Content element `details`-variant disclosure summary. */
  summary?: string;
}

export interface ClientFormStep {
  stepId: string;
  title: string;
  /** Per-answer title overrides (#871); the renderer resolves the effective
   * title from live form values via `resolveStepTitle`. */
  conditionalTitle?: ConditionalTitle[];
  description?: string;
  fields: ClientPrimitive[];
  behaviours?: Behaviour[];
  /** Raw markdown rendered on the submission-confirmation page. */
  markdownContent?: string;
  /** Suppress the "Submission ID" on the confirmation page (anonymous forms). */
  hideReferenceNumber?: boolean;
}

export interface ClientServiceContract {
  formId: string;
  title: string;
  description?: string;
  contactDetails?: ContactDetails;
  closingDateTime?: DateTimeFormat;
  /** Category slug of the service page that links the form (#3250). */
  category?: string;
  steps: ClientFormStep[];
  createdAt: DateTimeFormat;
  updatedAt: DateTimeFormat;
}

const fieldId = z.string();
export const formValuesSchema = z.record(fieldId, fieldValueSchema);
export type FormValues = z.infer<typeof formValuesSchema>;

// The browser↔backend wire shape, single-sourced in @govtech-bb/form-types
// (#1399). Kept under this load-bearing local name.
export type FormValuesByStep = SubmissionValues;
