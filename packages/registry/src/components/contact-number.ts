import type { TelPrimitive } from "@govtech-bb/form-types";
import { TELEPHONE_HINT } from "../hints";

export const ContactTelephone: TelPrimitive = {
  fieldId: "contact-telephone",
  htmlType: "tel",
  label: "Telephone number",
  hint: TELEPHONE_HINT,
  validations: {
    phone: {
      value: true,
      error: "Enter a valid telephone number",
    },
  },
};
