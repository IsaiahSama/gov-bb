import type React from "react";
import { render, screen } from "@testing-library/react";
import FieldRenderer from ".";
import type { ClientPrimitive } from "@forms/types";

// The `required` and `aria-required` attributes follow the validator's meaning
// of required, the same as the "(optional)" suffix: a bare rule is required.
const fieldApi = {
  state: { value: "", meta: { isValid: true, errors: [] } },
  handleBlur: vi.fn(),
  handleChange: vi.fn(),
  validate: vi.fn(),
};
const form = {
  Field: ({
    children,
  }: {
    children: (f: typeof fieldApi) => React.ReactNode;
  }) => <>{children(fieldApi)}</>,
};

function renderText(validations: ClientPrimitive["validations"]) {
  const field: ClientPrimitive = {
    id: "contact_email",
    fieldId: "email",
    stepId: "contact",
    name: "email",
    label: "Email address",
    htmlType: "text",
    disabled: false,
    hidden: false,
    validations,
  };
  render(
    <FieldRenderer
      form={form}
      field={field}
      steps={[]}
      validationProperties={{}}
    />,
  );
  return screen.getByRole("textbox", { name: /^Email address/ });
}

it("marks a field with a bare required rule as required", () => {
  const input = renderText({ required: { error: "Enter your email" } });
  expect(input).toBeRequired();
  expect(input).toHaveAttribute("aria-required", "true");
});

it("does not mark a field whose required rule is false", () => {
  const input = renderText({ required: { value: false } });
  expect(input).not.toBeRequired();
  expect(input).not.toHaveAttribute("aria-required");
});
