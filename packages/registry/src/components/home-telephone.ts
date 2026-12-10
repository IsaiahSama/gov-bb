import type { TelPrimitive } from "@govtech-bb/form-types";
import { TELEPHONE_HINT } from "../hints";

export const HomeTelephone: TelPrimitive = {
  fieldId: "home-telephone",
  htmlType: "tel",
  label: "Home telephone",
  hint: TELEPHONE_HINT,
  validations: {
    phone: {
      value: true,
      error: "Enter a valid telephone number",
    },
  },
};
