import type { TelPrimitive } from "@govtech-bb/form-types";
import { TELEPHONE_HINT } from "../hints";

export const Telephone: TelPrimitive = {
  fieldId: "telephone",
  label: "Telephone number",
  htmlType: "tel",
  hint: TELEPHONE_HINT,
  validations: {
    required: {
      value: true,
      error: "Telephone number is required",
    },
    phone: {
      value: true,
      error: "Enter a valid telephone number",
    },
  },
};
