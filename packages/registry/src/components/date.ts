import type { DatePrimitive } from "@govtech-bb/form-types";
import { DATE_HINT } from "../hints";

export const GenericDate: DatePrimitive = {
  fieldId: "date",
  label: "Date",
  hint: DATE_HINT,
  htmlType: "date",
};
