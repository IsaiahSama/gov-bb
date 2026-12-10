import type { TelPrimitive } from "@govtech-bb/form-types";
import { TELEPHONE_HINT } from "../hints";

export const MobileTelephone: TelPrimitive = {
  fieldId: "mobile-telephone",
  label: "Mobile telephone",
  htmlType: "tel",
  hint: TELEPHONE_HINT,
  validations: {
    phone: {
      value: true,
      error: "Enter a valid telephone number",
    },
  },
};
