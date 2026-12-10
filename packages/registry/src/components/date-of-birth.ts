import type { DatePrimitive } from "@govtech-bb/form-types";
import { DATE_HINT } from "../hints";

export const DateOfBirth: DatePrimitive = {
  fieldId: "date-of-birth",
  htmlType: "date",
  label: "Date of birth",
  hint: DATE_HINT,
  validations: {
    past: {
      value: true,
      error: "Date of birth must be in the past",
    },
  },
};
