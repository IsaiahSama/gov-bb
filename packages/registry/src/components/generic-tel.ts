import type { TelPrimitive } from "@govtech-bb/form-types";
import { TELEPHONE_HINT } from "../hints";

export const GenericTel: TelPrimitive = {
  fieldId: "generic-tel",
  htmlType: "tel",
  label: "Telephone number",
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
