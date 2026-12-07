/**
 * #2227 / #2714: the single definition of "this required field would show the
 * citizen a message that names nothing", read by the repo-side
 * `pnpm validate-recipes` guard.
 */
import type { Primitive } from "@govtech-bb/form-types";
import { requiredMessageDefect } from "./required-message";

function field(partial: Partial<Primitive>): Primitive {
  return {
    fieldId: "employer-name",
    label: "Employer name",
    htmlType: "text",
    ...partial,
  } as Primitive;
}

it("flags a required field with no message", () => {
  expect(
    requiredMessageDefect(
      field({ validations: { required: { value: true } } }),
    ),
  ).toBe("missing");
});

it("flags a required field whose message is blank, distinctly from missing", () => {
  // `config.error ?? default` treats "" as authored, so the applicant gets an
  // empty error rather than the fallback — worse than generic, not better.
  // The gates say so in their own words, hence a defect of its own.
  expect(
    requiredMessageDefect(
      field({ validations: { required: { value: true, error: "  " } } }),
    ),
  ).toBe("blank");
});

it("flags a required field whose rule omits `value`", () => {
  // The runtime counts `required` present-and-not-false as required
  // (validate-field.ts), so an omitted `value` is still required.
  expect(
    requiredMessageDefect(
      field({ validations: { required: { error: "This field is required" } } }),
    ),
  ).toBe("generic");
});

it("flags generic wording that differs only in punctuation or case", () => {
  // Trimming, casing and a trailing period change nothing for the applicant,
  // so they must not buy a way past the gate.
  for (const error of [
    "This field is required.",
    "this field is required",
    "  This field is required  ",
    "THIS FIELD IS REQUIRED!",
  ]) {
    expect(
      requiredMessageDefect(
        field({ validations: { required: { value: true, error } } }),
      ),
    ).toBe("generic");
  }
});

it("flags a required field carrying the generic default verbatim", () => {
  expect(
    requiredMessageDefect(
      field({
        validations: {
          required: { value: true, error: "This field is required" },
        },
      }),
    ),
  ).toBe("generic");
});

it("passes a required field whose message names it", () => {
  expect(
    requiredMessageDefect(
      field({
        validations: {
          required: { value: true, error: "Employer name is required" },
        },
      }),
    ),
  ).toBeNull();
});

it("passes a field that declares no required rule", () => {
  expect(requiredMessageDefect(field({ validations: { minLength: {} } }))).toBe(
    null,
  );
});

it("passes a field required:false, whatever its message", () => {
  expect(
    requiredMessageDefect(
      field({ validations: { required: { value: false, error: "" } } }),
    ),
  ).toBeNull();
});

it("passes a date field with no message", () => {
  // validateDateField never reaches the required runner — it composes its own
  // label-aware "Enter ${label}", so a bare date field already names itself.
  expect(
    requiredMessageDefect(
      field({ htmlType: "date", validations: { required: { value: true } } }),
    ),
  ).toBeNull();
});

it("passes a field with no validations at all", () => {
  expect(requiredMessageDefect(field({}))).toBeNull();
});

it.each([
  "Select an option",
  "Select an answer",
  "Select yes or no",
  "Select at least one option",
])("flags the stock choice-field wording %j", (error) => {
  // #2227 widened the set past the runtime default: these name no field
  // either, so two of them on one step give the summary identical links.
  expect(
    requiredMessageDefect(
      field({
        htmlType: "radio",
        validations: { required: { value: true, error } },
      }),
    ),
  ).toBe("generic");
});

it("flags a date field whose field-less message is authored", () => {
  // The date exemption only holds while nothing is authored: validate-date
  // reads `requiredConfig?.error ?? \`Enter ${asPhrase(label)}\``, so an
  // authored message is shown verbatim on a date like anywhere else.
  expect(
    requiredMessageDefect(
      field({
        htmlType: "date",
        validations: {
          required: { value: true, error: "This field is required" },
        },
      }),
    ),
  ).toBe("generic");
});

it("treats a non-string message as missing rather than throwing", () => {
  // A DB custom component's definition reaches the gate as
  // `Record<string, unknown>` cast through Primitive with no write-path
  // validation, so `error` is not ours to trust as a string.
  for (const error of [null, 42, {}]) {
    expect(
      requiredMessageDefect(
        field({
          validations: {
            required: { value: true, error },
          },
        } as unknown as Partial<Primitive>),
      ),
    ).toBe("missing");
  }
});
