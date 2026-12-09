import type { Setting } from "../../../model/settings";
import type { RuleName } from "../../../model/validation-messages";

export { isFieldless, type ErrorMessage, type RuleName } from "../../../model/validation-messages";

export type Rule = { rule: RuleName; label: string; value?: Setting };
