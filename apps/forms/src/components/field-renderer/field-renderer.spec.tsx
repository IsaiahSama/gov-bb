import type { MockedFunction } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import FieldRenderer from ".";
import type { ClientPrimitive } from "@forms/types";

// ---------------------------------------------------------------------------
// Mock @forms/lib so we can control checkConditionalOn's return value
// ---------------------------------------------------------------------------
vi.mock("@forms/lib", () => ({
  checkConditionalOn: vi.fn(),
  // Mirror the real helper: digits only, empty -> undefined, never NaN.
  parseDatePart: (raw: string) => {
    const digits = raw.replace(/\D/g, "");
    return digits === "" ? undefined : Number(digits);
  },
}));

import { checkConditionalOn } from "@forms/lib";

const mockCheckConditionalOn = checkConditionalOn as MockedFunction<
  typeof checkConditionalOn
>;

// ---------------------------------------------------------------------------
// Mutable field-api state — reassign mockState between tests
// ---------------------------------------------------------------------------
interface MockFieldState {
  value: unknown;
  meta: { isValid: boolean; errors: any[] };
}

let mockState: MockFieldState = {
  value: undefined,
  meta: { isValid: true, errors: [] },
};

const mockFieldApi = {
  get state() {
    return mockState;
  },
  handleBlur: vi.fn(),
  handleChange: vi.fn(),
  validate: vi.fn(),
};

const mockForm = {
  Field: ({
    children,
  }: {
    name: string;
    validators?: unknown;
    children: (f: typeof mockFieldApi) => React.ReactNode;
  }) => <>{children(mockFieldApi)}</>,
  getFieldValue: vi.fn().mockReturnValue(undefined),
};

function primitive(
  htmlType: ClientPrimitive["htmlType"],
  overrides: Partial<ClientPrimitive> = {},
): ClientPrimitive {
  return {
    id: `step-1.${htmlType}-field`,
    fieldId: `${htmlType}-field`,
    stepId: "step-1",
    name: `${htmlType}-field`,
    label: `${htmlType} label`,
    htmlType,
    disabled: false,
    hidden: false,
    behaviours: [],
    ...overrides,
  };
}

const noValidation = {};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function renderField(
  field: ClientPrimitive,
  extra: Partial<React.ComponentProps<typeof FieldRenderer>> = {},
) {
  return render(
    <FieldRenderer
      form={mockForm}
      field={field}
      validationProperties={noValidation}
      {...extra}
    />,
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("FieldRenderer", () => {
  beforeEach(() => {
    mockState = { value: undefined, meta: { isValid: true, errors: [] } };
    vi.clearAllMocks();
    // Default: the field's conditions hold (field is shown)
    mockCheckConditionalOn.mockReturnValue(true);
  });

  // -------------------------------------------------------------------------
  // Existing tests (preserved unchanged)
  // -------------------------------------------------------------------------
  it("text → renders an input element", () => {
    const { container } = renderField(primitive("text"));
    expect(container.querySelector("input")).toBeTruthy();
  });

  it("time with step → passes the native step to the input", () => {
    const { container } = renderField(primitive("time", { step: 1800 }));
    const input = container.querySelector('input[type="time"]');
    expect(input?.getAttribute("step")).toBe("1800");
  });

  it("ui.hidden → renders a hidden input (no visible control)", () => {
    mockState = {
      value: "13.1,-59.6",
      meta: { isValid: true, errors: [] },
    };
    const { container } = renderField(
      primitive("text", { ui: { hidden: true } }),
    );
    const input = container.querySelector("input");
    expect(input?.getAttribute("type")).toBe("hidden");
    expect(input?.getAttribute("value")).toBe("13.1,-59.6");
    // No visible label rendered for a hidden field.
    expect(container.querySelector("label")).toBeNull();
  });

  it("textarea → renders a textarea element", () => {
    const { container } = renderField(primitive("textarea"));
    expect(container.querySelector("textarea")).toBeTruthy();
  });

  it("select → renders a select element", () => {
    const { container } = renderField(
      primitive("select", { options: [{ value: "a", label: "A" }] }),
    );
    expect(container.querySelector("select")).toBeTruthy();
  });

  it("select selection emits one option value", async () => {
    const user = userEvent.setup();
    renderField(primitive("select", { options: [{ value: "a", label: "A" }] }));
    await user.selectOptions(screen.getByRole("combobox"), "a");
    expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith("a");
  });

  it("radio → renders radio inputs", () => {
    const { container } = renderField(
      primitive("radio", {
        options: [
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ],
      }),
    );
    const inputs = container.querySelectorAll("input");
    expect(inputs.length).toBeGreaterThanOrEqual(2);
  });

  it("radio selection emits one option value", async () => {
    const user = userEvent.setup();
    renderField(
      primitive("radio", {
        options: [
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ],
      }),
    );
    expect(screen.getByRole("radio", { name: "Yes" })).toHaveAttribute(
      "value",
      "yes",
    );
    await user.click(screen.getByRole("radio", { name: "Yes" }));
    expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith("yes");
  });

  it("checkbox → renders checkbox inputs with their option values", () => {
    const { container } = renderField(
      primitive("checkbox", {
        options: [
          { value: "a", label: "A" },
          { value: "b", label: "B" },
        ],
      }),
    );
    const inputs = container.querySelectorAll("input");
    expect(inputs.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("checkbox", { name: "A" })).toHaveAttribute(
      "value",
      "a",
    );
    expect(screen.getByRole("checkbox", { name: "B" })).toHaveAttribute(
      "value",
      "b",
    );
  });

  it("time → renders a native time input", () => {
    const { container } = renderField(primitive("time"));
    expect(container.querySelector('input[type="time"]')).toBeTruthy();
  });

  it("ui.indent → wraps the field in the inset rail", () => {
    const { container } = renderField(
      primitive("text", { ui: { indent: true } }),
    );
    const rail = container.querySelector(".govbb-field--indented");
    expect(rail).toBeTruthy();
    // The rail wraps the real control rather than replacing it.
    expect(rail?.querySelector("input")).toBeTruthy();
  });

  it("ui.indent absent → no inset rail", () => {
    const { container } = renderField(primitive("text"));
    expect(container.querySelector(".govbb-field--indented")).toBeNull();
  });

  const accordionGroups = [
    {
      label: "Meat and poultry",
      higherRisk: true,
      options: [
        { value: "chicken", label: "Chicken" },
        { value: "beef", label: "Beef" },
      ],
    },
    {
      label: "Snacks and sweets",
      options: [
        { value: "popcorn", label: "Popcorn" },
        { value: "cotton-candy", label: "Cotton candy" },
      ],
    },
    // A single-option group is NOT an expander — see the two tests below.
    {
      label: "Other food",
      options: [{ value: "other", label: "Other food" }],
    },
  ];

  it("checkbox-accordion → one category checkbox per group, collapsed by default, with a higher-risk badge", () => {
    const { container } = renderField(
      primitive("checkbox-accordion", { groups: accordionGroups }),
    );
    // One checkbox per group; the multi-option ones are collapsed, so none of
    // their items render yet.
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(
      3,
    );
    expect(screen.queryByLabelText("Chicken")).toBeNull();
    // Higher-risk badge only on the flagged category.
    const badges = container.querySelectorAll(".govbb-tag");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent(/higher-risk/i);
  });

  it("checkbox-accordion → a single-option group is one plain checkbox that selects the value directly", async () => {
    const user = userEvent.setup();
    renderField(primitive("checkbox-accordion", { groups: accordionGroups }));
    // It carries the GROUP's label, and ticking it selects the option value
    // rather than expanding a category — so a lone "Other food" escape hatch
    // costs one tick, not two.
    await user.click(screen.getByLabelText("Other food"));
    expect(mockFieldApi.handleChange).toHaveBeenCalledWith(["other"]);
  });

  it("checkbox-accordion → a single-option group reflects and clears an existing selection", async () => {
    const user = userEvent.setup();
    mockState = { value: ["other"], meta: { isValid: true, errors: [] } };
    renderField(primitive("checkbox-accordion", { groups: accordionGroups }));
    expect(screen.getByLabelText("Other food")).toBeChecked();
    await user.click(screen.getByLabelText("Other food"));
    expect(mockFieldApi.handleChange).toHaveBeenCalledWith([]);
  });

  it("checkbox-accordion → ticking a category expands it to reveal its items", async () => {
    const user = userEvent.setup();
    renderField(primitive("checkbox-accordion", { groups: accordionGroups }));
    expect(screen.queryByLabelText("Popcorn")).toBeNull();
    await user.click(screen.getByLabelText("Snacks and sweets"));
    expect(mockFieldApi.handleChange).not.toHaveBeenCalled();
    const category = screen.getByLabelText("Snacks and sweets");
    expect(category).toHaveAttribute("aria-expanded", "true");
    expect(
      document.getElementById(category.getAttribute("aria-controls")!),
    ).toContainElement(screen.getByLabelText("Popcorn"));
    expect(screen.getByLabelText("Popcorn")).toBeInTheDocument();
    await user.click(screen.getByLabelText("Popcorn"));
    expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith([
      "popcorn",
    ]);
  });

  it("checkbox-accordion → a category with an existing selection opens expanded and accumulates", async () => {
    const user = userEvent.setup();
    mockState = { value: ["beef"], meta: { isValid: true, errors: [] } };
    renderField(primitive("checkbox-accordion", { groups: accordionGroups }));
    // Meat holds "beef", so it renders expanded and its items are visible.
    await user.click(screen.getByLabelText("Chicken"));
    expect(mockFieldApi.handleChange).toHaveBeenCalledWith(["beef", "chicken"]);
  });

  it("checkbox-accordion → closing and reopening a category preserves its selection", async () => {
    const user = userEvent.setup();
    mockState = { value: ["beef"], meta: { isValid: true, errors: [] } };
    renderField(primitive("checkbox-accordion", { groups: accordionGroups }));
    const category = screen.getByLabelText(/Meat and poultry/);
    await user.click(category);
    expect(category).toHaveAttribute("aria-expanded", "false");
    expect(category).not.toHaveAttribute("aria-controls");
    expect(screen.queryByLabelText("Beef")).toBeNull();
    await user.click(category);
    expect(screen.getByLabelText("Beef")).toBeChecked();
    expect(mockFieldApi.handleChange).not.toHaveBeenCalled();
  });

  it("checkbox-accordion → disabled fields prevent category and item changes", async () => {
    const user = userEvent.setup();
    mockState = { value: ["beef"], meta: { isValid: true, errors: [] } };
    renderField(
      primitive("checkbox-accordion", {
        groups: accordionGroups,
        disabled: true,
      }),
    );
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox).toBeDisabled();
      await user.click(checkbox);
    }
    expect(screen.getByLabelText("Beef")).toBeChecked();
    expect(mockFieldApi.handleChange).not.toHaveBeenCalled();
  });

  it("checkbox-accordion → associates group hints and errors and marks invalid choices", () => {
    mockState = {
      value: [],
      meta: { isValid: false, errors: ["Choose a food"] },
    };
    const field = primitive("checkbox-accordion", {
      groups: accordionGroups,
      hint: "Select the foods you serve",
    });
    const { container } = renderField(field);
    expect(container.querySelector("fieldset")).toHaveAttribute(
      "aria-describedby",
      `${field.id}-hint ${field.id}-error`,
    );
    for (const checkbox of screen.getAllByRole("checkbox")) {
      expect(checkbox).toHaveAttribute("aria-invalid", "true");
    }
  });

  it("date → renders three text inputs with numeric inputmode (day/month/year)", () => {
    const { container } = renderField(primitive("date"));
    const inputs = container.querySelectorAll('input[type="text"]');
    expect(inputs).toHaveLength(3);
    inputs.forEach((input) => {
      expect(input).toHaveAttribute("inputmode", "numeric");
    });
  });

  it("file → renders a file input", () => {
    const { container } = renderField(primitive("file"));
    expect(container.querySelector('input[type="file"]')).toBeTruthy();
  });

  it("hidden field → renders nothing", () => {
    const { container } = renderField(primitive("text", { hidden: true }));
    expect(container).toBeEmptyDOMElement();
  });

  it("unsupported htmlType → renders fallback without throwing", () => {
    expect(() =>
      renderField(primitive("unknown-xyz" as ClientPrimitive["htmlType"])),
    ).not.toThrow();
  });

  // -------------------------------------------------------------------------
  // show-hide — native <details>/<summary> disclosure (#341)
  // -------------------------------------------------------------------------
  describe("show-hide htmlType", () => {
    const showHideSummary = (container: HTMLElement) =>
      container.querySelector(
        "details.govbb-show-hide > summary.govbb-show-hide__summary",
      ) as HTMLElement | null;

    it("renders a native <details> disclosure, collapsed by default", () => {
      const { container } = renderField(primitive("show-hide"));
      const details = container.querySelector("details.govbb-show-hide");
      expect(details).toBeTruthy();
      // Collapsed by default — no `open` attribute.
      expect(details).not.toHaveAttribute("open");
    });

    it("the summary carries the field label", () => {
      const { container } = renderField(
        primitive("show-hide", { label: "More details" }),
      );
      const summary = showHideSummary(container);
      expect(summary).toBeTruthy();
      expect(summary?.textContent).toContain("More details");
    });

    it.each([false, true])(
      "mounts its hint and fields only when open=%s",
      (open) => {
        mockState = { value: open, meta: { isValid: true, errors: [] } };
        const { container } = renderField(
          primitive("show-hide", { hint: "Enter your passport details" }),
          { children: <input aria-label="Passport number" /> },
        );
        const details = container.querySelector("details")!;
        if (open) {
          expect(details).toContainElement(
            screen.getByText("Enter your passport details"),
          );
          expect(details).toContainElement(
            screen.getByRole("textbox", { name: "Passport number" }),
          );
        } else {
          expect(screen.queryByText("Enter your passport details")).toBeNull();
          expect(
            screen.queryByRole("textbox", { name: "Passport number" }),
          ).toBeNull();
        }
      },
    );

    it("toggling the summary open commits true", async () => {
      const user = userEvent.setup();
      const { container } = renderField(primitive("show-hide"));
      await user.click(showHideSummary(container)!);
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith(true);
    });

    it("when value is true, the <details> is open", () => {
      mockState = { value: true, meta: { isValid: true, errors: [] } };
      const { container } = renderField(primitive("show-hide"));
      expect(
        container.querySelector("details.govbb-show-hide"),
      ).toHaveAttribute("open");
    });

    it("toggling the summary closed (when open) commits false", async () => {
      const user = userEvent.setup();
      mockState = { value: true, meta: { isValid: true, errors: [] } };
      const { container } = renderField(primitive("show-hide"));
      await user.click(showHideSummary(container)!);
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith(false);
    });

    it("has no axe-detectable accessibility violations", async () => {
      const { container } = renderField(
        primitive("show-hide", { label: "More details" }),
      );
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  // -------------------------------------------------------------------------
  // fieldArray behaviour
  // -------------------------------------------------------------------------
  describe("fieldArray behaviour (type=text)", () => {
    const fieldArrayBehaviour = { type: "fieldArray" as const, min: 1, max: 3 };

    it("shows 'Add Another' when count < max", () => {
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      renderField(primitive("text", { behaviours: [fieldArrayBehaviour] }));
      expect(screen.getByText(/Add Another/i)).toBeTruthy();
    });

    it("clicking 'Add Another' calls handleChange with a new empty trailing entry", async () => {
      const user = userEvent.setup();
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      renderField(primitive("text", { behaviours: [fieldArrayBehaviour] }));
      await user.click(screen.getByText(/Add Another/i));
      // Asserting the exact new array catches regressions where the handler
      // is called with the wrong shape (e.g. undefined, a non-extended array,
      // or a stale snapshot).
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith(["first", ""]);
    });

    it("with 2 values shows a 'Remove' button on the last entry", () => {
      mockState = {
        value: ["first", "second"],
        meta: { isValid: true, errors: [] },
      };
      renderField(primitive("text", { behaviours: [fieldArrayBehaviour] }));
      expect(screen.getByText(/Remove/i)).toBeTruthy();
    });

    it("clicking 'Remove' calls handleChange with the trailing entry dropped", async () => {
      const user = userEvent.setup();
      mockState = {
        value: ["first", "second"],
        meta: { isValid: true, errors: [] },
      };
      renderField(primitive("text", { behaviours: [fieldArrayBehaviour] }));
      await user.click(screen.getByText(/Remove/i));
      // Pin the exact post-remove value so a regression that drops the
      // wrong entry, clears the array, or passes undefined is caught.
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith(["first"]);
    });

    it("at max count, 'Add Another' is not shown", () => {
      mockState = {
        value: ["a", "b", "c"],
        meta: { isValid: true, errors: [] },
      };
      renderField(primitive("text", { behaviours: [fieldArrayBehaviour] }));
      expect(screen.queryByText(/Add Another/i)).toBeNull();
    });

    it("typing in an array input calls handleChange", async () => {
      const user = userEvent.setup();
      mockState = { value: [""], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("text", { behaviours: [fieldArrayBehaviour] }),
      );
      const input = container.querySelector("input") as HTMLInputElement;
      await user.type(input, "hello");
      expect(mockFieldApi.handleChange).toHaveBeenCalled();
    });

    it("when value is undefined, renders exactly min inputs using defaultValue", () => {
      mockState = { value: undefined, meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("text", {
          behaviours: [fieldArrayBehaviour],
          defaultValue: "default",
        }),
      );
      const inputs = container.querySelectorAll("input");
      // fieldArrayBehaviour has min: 1 — assert the exact count so a
      // regression that rendered max or every defaultValue entry is caught.
      expect(inputs.length).toBe(1);
    });

    it("'Add Another' button exposes the field label to assistive tech", () => {
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      renderField(
        primitive("text", {
          label: "Address line",
          behaviours: [fieldArrayBehaviour],
        }),
      );
      // Sighted users see "Add Another"; the field label is appended via a
      // visually-hidden span so screen readers know what is being added.
      expect(
        screen.getByRole("button", { name: "Add Another Address line" }),
      ).toBeInTheDocument();
    });

    it("'Remove' button exposes the field label to assistive tech", () => {
      mockState = {
        value: ["first", "second"],
        meta: { isValid: true, errors: [] },
      };
      renderField(
        primitive("text", {
          label: "Address line",
          behaviours: [fieldArrayBehaviour],
        }),
      );
      expect(
        screen.getByRole("button", { name: "Remove Address line" }),
      ).toBeInTheDocument();
    });

    it("with addAnotherLabel set, the button renders that label verbatim with no 'Add Another' text", () => {
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      renderField(
        primitive("text", {
          label: "Middle name",
          behaviours: [
            {
              ...fieldArrayBehaviour,
              addAnotherLabel: "Add another middle name",
            },
          ],
        }),
      );
      const button = screen.getByRole("button", {
        name: "Add another middle name",
      });
      expect(button).toBeInTheDocument();
      expect(button.textContent).toBe("Add another middle name");
      expect(button.querySelector(".govbb-visually-hidden")).toBeNull();
    });

    it("without addAnotherLabel, the button still renders 'Add Another' with the field label visually hidden", () => {
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("text", {
          label: "Address line",
          behaviours: [fieldArrayBehaviour],
        }),
      );
      expect(
        screen.getByRole("button", { name: "Add Another Address line" }),
      ).toBeInTheDocument();
      expect(container.querySelector(".govbb-visually-hidden")).not.toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // fieldArray unique ids + per-row labels (#1024) — every repeated row used
  // to render with the same `id` (duplicate DOM ids); for number fields that
  // made every stepper's `aria-controls` point at row 0. The first row keeps
  // `field.id` (error-summary anchor + group label); later rows are suffixed.
  // -------------------------------------------------------------------------
  describe("fieldArray unique ids + per-row labels (#1024)", () => {
    const fieldArrayBehaviour = { type: "fieldArray" as const, min: 1, max: 3 };

    it("text array → each row input has a unique id; first row keeps field.id", () => {
      mockState = {
        value: ["a", "b", "c"],
        meta: { isValid: true, errors: [] },
      };
      const { container } = renderField(
        primitive("text", { behaviours: [fieldArrayBehaviour] }),
      );
      const ids = Array.from(container.querySelectorAll("input")).map(
        (el) => el.id,
      );
      expect(ids).toEqual([
        "step-1.text-field",
        "step-1.text-field-1",
        "step-1.text-field-2",
      ]);
      // No duplicates — the original bug.
      expect(new Set(ids).size).toBe(ids.length);
    });

    it("text array → rows after the first carry a numbered aria-label", () => {
      mockState = { value: ["a", "b"], meta: { isValid: true, errors: [] } };
      renderField(
        primitive("text", {
          label: "Address line",
          behaviours: [fieldArrayBehaviour],
        }),
      );
      // Row 0 is named by the group <label>; row 1 by its own aria-label.
      expect(screen.getByLabelText("Address line 2")).toBeInTheDocument();
    });

    it("textarea array → each row has a unique id", () => {
      mockState = { value: ["a", "b"], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("textarea", { behaviours: [fieldArrayBehaviour] }),
      );
      const ids = Array.from(container.querySelectorAll("textarea")).map(
        (el) => el.id,
      );
      expect(ids).toEqual(["step-1.textarea-field", "step-1.textarea-field-1"]);
    });

    it("number array → each stepper's aria-controls targets its own row input", () => {
      mockState = { value: ["1", "2"], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("number", { behaviours: [fieldArrayBehaviour] }),
      );
      const ids = Array.from(container.querySelectorAll("input")).map(
        (el) => el.id,
      );
      expect(ids).toEqual(["step-1.number-field", "step-1.number-field-1"]);
      // Steppers, in DOM (row) order, point at the matching row id — the #1024
      // regression had every aria-controls equal to row 0.
      const incs = screen.getAllByRole("button", { name: "Increment" });
      expect(incs.map((b) => b.getAttribute("aria-controls"))).toEqual(ids);
      const decs = screen.getAllByRole("button", { name: "Decrement" });
      expect(decs.map((b) => b.getAttribute("aria-controls"))).toEqual(ids);
    });

    it("single (non-array) field keeps id = field.id and no aria-label", () => {
      mockState = { value: "x", meta: { isValid: true, errors: [] } };
      const { container } = renderField(primitive("text"));
      const input = container.querySelector("input") as HTMLInputElement;
      expect(input.id).toBe("step-1.text-field");
      expect(input.getAttribute("aria-label")).toBeNull();
    });

    it("multi-row number array has no axe-detectable accessibility violations", async () => {
      mockState = {
        value: ["1", "2", "3"],
        meta: { isValid: true, errors: [] },
      };
      const { container } = renderField(
        primitive("number", {
          label: "Quantity",
          behaviours: [fieldArrayBehaviour],
        }),
      );
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  // -------------------------------------------------------------------------
  // fieldArray legacy-config hardening (#2317 Phase 2): configs authored
  // before the builder seeded sane defaults can carry {min: 0, max: 0},
  // which used to render ZERO inputs — the field vanished from the form.
  // The renderer clamps min >= 1 and max >= min so a degenerate config
  // degrades to one plain input instead of deleting the field.
  // -------------------------------------------------------------------------
  describe("fieldArray legacy {min: 0, max: 0} config", () => {
    const degenerate = { type: "fieldArray" as const, min: 0, max: 0 };

    it("renders exactly one input and no 'Add Another' link", () => {
      mockState = { value: [""], meta: { isValid: true, errors: [] } };
      renderField(primitive("text", { behaviours: [degenerate] }));
      expect(screen.getAllByRole("textbox")).toHaveLength(1);
      expect(screen.queryByText(/Add Another/i)).toBeNull();
    });

    it("min: 0 with an empty array value still renders one input", () => {
      mockState = { value: [], meta: { isValid: true, errors: [] } };
      renderField(
        primitive("text", {
          behaviours: [{ type: "fieldArray" as const, min: 0, max: 3 }],
        }),
      );
      expect(screen.getAllByRole("textbox")).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // fieldArray behaviour (type=textarea) — #341 regression: a repeatable
  // textarea used to fall through into `case "text"` and render <input>.
  // -------------------------------------------------------------------------
  describe("fieldArray behaviour (type=textarea)", () => {
    const fieldArrayBehaviour = { type: "fieldArray" as const, min: 1, max: 3 };

    it("renders <textarea> elements, never <input>, in the array path", () => {
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("textarea", { behaviours: [fieldArrayBehaviour] }),
      );
      expect(container.querySelector("textarea")).toBeTruthy();
      // The regression rendered a masked <input>; assert it never reappears.
      expect(container.querySelector("input")).toBeNull();
    });

    it("shows 'Add Another' when count < max", () => {
      mockState = { value: ["first"], meta: { isValid: true, errors: [] } };
      renderField(primitive("textarea", { behaviours: [fieldArrayBehaviour] }));
      expect(screen.getByText(/Add Another/i)).toBeTruthy();
    });

    it("clicking 'Add Another' appends a new empty trailing entry (immutably)", async () => {
      const user = userEvent.setup();
      const original = ["first"];
      mockState = { value: original, meta: { isValid: true, errors: [] } };
      renderField(primitive("textarea", { behaviours: [fieldArrayBehaviour] }));
      await user.click(screen.getByText(/Add Another/i));
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith(["first", ""]);
      // TanStack dedupes by reference: a mutated-in-place array would be
      // dropped as "unchanged". Assert a fresh array is committed and the
      // stored value is left untouched.
      expect(mockFieldApi.handleChange.mock.calls[0][0]).not.toBe(original);
      expect(original).toEqual(["first"]);
    });

    it("clicking 'Remove' drops the trailing entry (immutably)", async () => {
      const user = userEvent.setup();
      const original = ["first", "second"];
      mockState = { value: original, meta: { isValid: true, errors: [] } };
      renderField(primitive("textarea", { behaviours: [fieldArrayBehaviour] }));
      await user.click(screen.getByText(/Remove/i));
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith(["first"]);
      expect(mockFieldApi.handleChange.mock.calls[0][0]).not.toBe(original);
      expect(original).toEqual(["first", "second"]);
    });

    it("when value is undefined, renders exactly min textareas", () => {
      mockState = { value: undefined, meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("textarea", { behaviours: [fieldArrayBehaviour] }),
      );
      expect(container.querySelectorAll("textarea")).toHaveLength(1);
    });

    it("typing in an array textarea calls handleChange", async () => {
      const user = userEvent.setup();
      mockState = { value: [""], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("textarea", { behaviours: [fieldArrayBehaviour] }),
      );
      const textarea = container.querySelector(
        "textarea",
      ) as HTMLTextAreaElement;
      await user.type(textarea, "hello");
      expect(mockFieldApi.handleChange).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // tel / email htmlType (same code path as text)
  // -------------------------------------------------------------------------
  describe("tel, email htmlType", () => {
    it.each(["tel", "email"] as ClientPrimitive["htmlType"][])(
      "%s → renders an input element",
      (htmlType) => {
        const { container } = renderField(primitive(htmlType));
        expect(container.querySelector("input")).toBeTruthy();
      },
    );
  });

  // -------------------------------------------------------------------------
  // number htmlType — design-system number input with custom steppers
  // -------------------------------------------------------------------------
  describe("number htmlType", () => {
    it("renders a design-system number input with two custom steppers", () => {
      const { container } = renderField(primitive("number"));
      const input = container.querySelector("input.govbb-number-input");
      expect(input).toBeTruthy();
      expect(input).toHaveAttribute("type", "number");
      expect(
        container.querySelectorAll(".govbb-number-input__step"),
      ).toHaveLength(2);
    });

    it("Increment steps the value up by 1", async () => {
      const user = userEvent.setup();
      mockState = { value: "5", meta: { isValid: true, errors: [] } };
      renderField(primitive("number"));
      await user.click(screen.getByRole("button", { name: "Increment" }));
      expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith("6");
    });

    it("Decrement steps the value down by 1", async () => {
      const user = userEvent.setup();
      mockState = { value: "5", meta: { isValid: true, errors: [] } };
      renderField(primitive("number"));
      await user.click(screen.getByRole("button", { name: "Decrement" }));
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith("4");
    });

    it("steps from a blank value without going below zero", async () => {
      const user = userEvent.setup();
      renderField(primitive("number")); // value is undefined
      await user.click(screen.getByRole("button", { name: "Increment" }));
      expect(mockFieldApi.handleChange).toHaveBeenLastCalledWith("1");
      await user.click(screen.getByRole("button", { name: "Decrement" }));
      // Can't go below zero! Clamping
      expect(mockFieldApi.handleChange).toHaveBeenLastCalledWith("0");
    });

    it("uses the configured step and emits one string value", async () => {
      const user = userEvent.setup();
      mockState = { value: "1.5", meta: { isValid: true, errors: [] } };
      renderField(primitive("number", { step: 0.5 }));
      await user.click(screen.getByRole("button", { name: "Increment" }));
      expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith("2");
    });

    it("disables decrement at zero without changing the value", async () => {
      const user = userEvent.setup();
      mockState = { value: "0", meta: { isValid: true, errors: [] } };
      renderField(primitive("number"));
      const decrement = screen.getByRole("button", { name: "Decrement" });
      expect(decrement).toBeDisabled();
      await user.click(decrement);
      expect(mockFieldApi.handleChange).not.toHaveBeenCalled();
    });

    it("renders the number input and steppers in the Add-another array path", () => {
      const { container } = renderField(
        primitive("number", {
          behaviours: [{ type: "fieldArray", min: 1, max: 3 } as any],
        }),
      );
      expect(container.querySelector("input.govbb-number-input")).toBeTruthy();
      expect(
        container.querySelectorAll(".govbb-number-input__step").length,
      ).toBeGreaterThanOrEqual(2);
    });
  });

  // -------------------------------------------------------------------------
  // ui.prefix — design-system input adornment, e.g. "BDS $" (#3638)
  // -------------------------------------------------------------------------
  describe("ui.prefix", () => {
    const money = (overrides: Partial<ClientPrimitive> = {}) =>
      primitive("number", {
        label: "Monthly rent",
        hint: "In BDS dollars",
        step: 0.01,
        ui: { prefix: "BDS $", width: "short" },
        validations: {
          required: { value: true, error: "Enter the monthly rent" },
        },
        ...overrides,
      });

    it("renders the prefix before the input, hidden from screen readers", () => {
      const { container } = renderField(money());
      const prefix = container.querySelector(".govbb-input__prefix");
      expect(prefix).toHaveTextContent("BDS $");
      expect(prefix).toHaveAttribute("aria-hidden", "true");
      expect(prefix?.nextElementSibling).toBe(
        screen.getByRole("textbox", { name: "Monthly rent" }),
      );
    });

    it("renders a prefixed number as a text input with a decimal keyboard", () => {
      renderField(money());
      const input = screen.getByRole("textbox", { name: "Monthly rent" });
      expect(input).toHaveAttribute("type", "text");
      expect(input).toHaveAttribute("inputmode", "decimal");
      expect(input).toHaveAccessibleDescription("In BDS dollars");
      expect(
        document.querySelector(".govbb-number-input__step"),
      ).not.toBeInTheDocument();
    });

    it("offers a numeric keyboard when the step is whole", () => {
      renderField(money({ step: undefined }));
      expect(
        screen.getByRole("textbox", { name: "Monthly rent" }),
      ).toHaveAttribute("inputmode", "numeric");
    });

    it("emits the typed decimal value as a string", async () => {
      const user = userEvent.setup();
      renderField(money());
      await user.type(
        screen.getByRole("textbox", { name: "Monthly rent" }),
        "1250.50",
      );
      // The mock field state never updates, so each keystroke arrives alone.
      expect(
        mockFieldApi.handleChange.mock.calls.map(([v]) => v).join(""),
      ).toBe("1250.50");
    });

    it("marks the input invalid inside the prefix wrapper on error", () => {
      mockState = {
        value: "-1",
        meta: { isValid: false, errors: ["Enter the monthly rent"] },
      };
      const { container } = renderField(money());
      const input = screen.getByRole("textbox", { name: "Monthly rent" });
      expect(input).toHaveAttribute("aria-invalid", "true");
      expect(input.closest(".govbb-input-wrapper")).toBe(
        container.querySelector(".govbb-input-wrapper"),
      );
    });

    it("prefixes a text field too", () => {
      const { container } = renderField(
        primitive("text", { ui: { prefix: "#" } }),
      );
      expect(container.querySelector(".govbb-input__prefix")).toHaveTextContent(
        "#",
      );
      expect(screen.getByRole("textbox")).toHaveAttribute("type", "text");
    });

    it("renders no prefix or wrapper when ui.prefix is unset", () => {
      const { container } = renderField(primitive("text"));
      expect(container.querySelector(".govbb-input__prefix")).toBeNull();
      expect(container.querySelector(".govbb-input-wrapper")).toBeNull();
    });

    it("does not put the number step on the text input", () => {
      renderField(money());
      expect(
        screen.getByRole("textbox", { name: "Monthly rent" }),
      ).not.toHaveAttribute("step");
    });

    it("prefixes every row in the Add-another array path", () => {
      mockState = { value: ["10", "20"], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        money({ behaviours: [{ type: "fieldArray", min: 1, max: 3 } as any] }),
      );
      const inputs = container.querySelectorAll(
        ".govbb-input-wrapper > input.govbb-input",
      );
      expect(Array.from(inputs, (i) => i.id)).toEqual([
        "step-1.number-field",
        "step-1.number-field-1",
      ]);
      expect(
        container.querySelectorAll('.govbb-input__prefix[aria-hidden="true"]'),
      ).toHaveLength(2);
    });

    it("offers a decimal keyboard on an unprefixed number with a fractional step", () => {
      const { container } = renderField(primitive("number", { step: 0.01 }));
      expect(
        container.querySelector("input.govbb-number-input"),
      ).toHaveAttribute("inputmode", "decimal");
    });

    it("leaves an unprefixed number field as the stepper input", () => {
      const { container } = renderField(primitive("number"));
      const input = container.querySelector("input.govbb-number-input");
      expect(input).toHaveAttribute("type", "number");
      expect(input).toHaveAttribute("inputmode", "numeric");
      expect(container.querySelector(".govbb-input__prefix")).toBeNull();
    });

    it("has no axe-detectable accessibility violations", async () => {
      const { container } = renderField(money());
      expect(await axe(container)).toHaveNoViolations();
    });
  });

  // -------------------------------------------------------------------------
  // fieldConditionalOn behaviour
  // -------------------------------------------------------------------------
  describe("fieldConditionalOn behaviour", () => {
    const conditionalBehaviour = { type: "fieldConditionalOn" as any };

    it("returns null when its conditions do not hold", () => {
      mockCheckConditionalOn.mockReturnValue(false);
      const { container } = renderField(
        primitive("text", { behaviours: [conditionalBehaviour] }),
      );
      expect(container).toBeEmptyDOMElement();
    });

    it("renders normally when its conditions hold", () => {
      mockCheckConditionalOn.mockReturnValue(true);
      const { container } = renderField(
        primitive("text", { behaviours: [conditionalBehaviour] }),
      );
      expect(container.querySelector("input")).toBeTruthy();
    });
  });

  // -------------------------------------------------------------------------
  // Error state
  // -------------------------------------------------------------------------
  describe("error state", () => {
    it("shows error message when isValid=false", () => {
      mockState = {
        value: undefined,
        meta: { isValid: false, errors: ["required"] },
      };
      const { container } = renderField(primitive("text"));
      // ErrorMessage component is rendered; check it contains the error text
      expect(container.textContent).toContain("required");
    });

    it("shows no error message when isValid=true", () => {
      mockState = { value: undefined, meta: { isValid: true, errors: [] } };
      const { container } = renderField(primitive("text"));
      // No error class/content from ErrorMessage for valid state
      expect(container.textContent).not.toContain("required");
    });
  });

  // -------------------------------------------------------------------------
  // Hint text
  // -------------------------------------------------------------------------
  describe("hint text", () => {
    it.each([
      "text",
      "textarea",
      "select",
      "radio",
      "checkbox",
      "date",
    ] as ClientPrimitive["htmlType"][])(
      "%s → shows hint paragraph when hint is provided",
      (htmlType) => {
        const field = primitive(htmlType, {
          hint: "This is a hint",
          options:
            htmlType === "select" ||
            htmlType === "radio" ||
            htmlType === "checkbox"
              ? [{ value: "a", label: "A" }]
              : undefined,
        });
        const { container } = renderField(field);
        const hint = container.querySelector(".govbb-hint");
        expect(hint).toBeTruthy();
        expect(hint?.textContent).toBe("This is a hint");
      },
    );
  });

  // -------------------------------------------------------------------------
  // Single-option checkbox (toggle behaviour)
  // -------------------------------------------------------------------------
  describe("checkbox with a single option", () => {
    const singleOption = [{ value: "agree", label: "I agree" }];

    it("renders a single checkbox input", () => {
      const { container } = renderField(
        primitive("checkbox", { options: singleOption }),
      );
      const inputs = container.querySelectorAll('input[type="checkbox"]');
      expect(inputs).toHaveLength(1);
    });

    it("clicking unchecked checkbox calls handleChange with the option value", async () => {
      const user = userEvent.setup();
      mockState = { value: "", meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("checkbox", { options: singleOption }),
      );
      const input = container.querySelector("input") as HTMLInputElement;
      await user.click(input);
      expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith(
        "agree",
      );
    });

    it("clicking checked checkbox calls handleChange with empty string", async () => {
      const user = userEvent.setup();
      mockState = { value: "agree", meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("checkbox", { options: singleOption }),
      );
      const input = container.querySelector("input") as HTMLInputElement;
      await user.click(input);
      expect(mockFieldApi.handleChange).toHaveBeenCalledWith("");
    });

    // react-markdown is mocked with a passthrough renderer (see
    // test/__mocks__/react-markdown.tsx), so this asserts the label wires its
    // copy through markdown rather than the rendered bullets/bold themselves.
    it("renders the option label through markdown", () => {
      const declaration =
        "I confirm that:\n\n- it is correct\n\n**This is true.**";
      const { container } = renderField(
        primitive("checkbox", {
          options: [{ value: "confirmed", label: declaration }],
        }),
      );
      const label = container.querySelector(".govbb-checkbox-item__label");
      const md = label?.querySelector('[data-testid="react-markdown"]');
      expect(md).toBeTruthy();
      expect(md?.textContent).toBe(declaration);
    });
  });

  // -------------------------------------------------------------------------
  // Multi-option checkbox (toggle function)
  // -------------------------------------------------------------------------
  describe("checkbox with multiple options", () => {
    const multiOptions = [
      { value: "a", label: "Option A" },
      { value: "b", label: "Option B" },
    ];

    it("clicking an unchecked option adds it to the selection", async () => {
      const user = userEvent.setup();
      mockState = { value: [], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("checkbox", { options: multiOptions }),
      );
      const inputs = container.querySelectorAll("input");
      await user.click(inputs[0]);
      expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith(["a"]);
    });

    it("clicking a checked option removes it from the selection", async () => {
      const user = userEvent.setup();
      mockState = { value: ["a", "b"], meta: { isValid: true, errors: [] } };
      const { container } = renderField(
        primitive("checkbox", { options: multiOptions }),
      );
      const inputs = container.querySelectorAll("input");
      await user.click(inputs[0]);
      expect(mockFieldApi.handleChange).toHaveBeenCalledExactlyOnceWith(["b"]);
    });
  });

  // -------------------------------------------------------------------------
  // Checkbox with inset fields — the reveal sits directly under the ticked
  // option, the same conditional-reveal pattern radios use.
  // -------------------------------------------------------------------------
  describe("checkbox with insetFieldsByOption", () => {
    const multiOptions = [
      { value: "a", label: "Option A" },
      { value: "b", label: "Option B" },
    ];

    function insetEntriesFor(value: string) {
      const insetField = primitive("text", {
        id: "step-1.inset-field",
        fieldId: "inset-field",
        name: "inset-field",
        label: "Inset field label",
        htmlType: "text",
      });
      return new Map([
        [value, [{ field: insetField, validationProperties: noValidation }]],
      ]);
    }

    it("shows the inset fields under a ticked option", () => {
      mockState = { value: ["a"], meta: { isValid: true, errors: [] } };

      const { container } = renderField(
        primitive("checkbox", { options: multiOptions }),
        { insetFieldsByOption: insetEntriesFor("a") },
      );

      const inset = container.querySelector(
        ".govbb-checkbox-item__conditional",
      );
      expect(inset).toBeTruthy();
      expect(inset?.querySelector("input")).toBeTruthy();
      expect(
        screen.getByRole("checkbox", { name: "Option A" }),
      ).toHaveAttribute("aria-controls", inset?.id);
      // The reveal must sit between the two options, not after the group —
      // the CSS reveal rule and the reading order both depend on it.
      expect(inset?.previousElementSibling?.querySelector("input")).toBe(
        screen.getByRole("checkbox", { name: "Option A" }),
      );
      expect(inset?.nextElementSibling?.querySelector("input")).toBe(
        screen.getByRole("checkbox", { name: "Option B" }),
      );
    });

    it("does not show the inset fields while its option is unticked", () => {
      mockState = { value: ["b"], meta: { isValid: true, errors: [] } };

      const { container } = renderField(
        primitive("checkbox", { options: multiOptions }),
        { insetFieldsByOption: insetEntriesFor("a") },
      );

      expect(
        container.querySelector(".govbb-checkbox-item__conditional"),
      ).toBeNull();
    });
  });

  it.each([
    ["radio", "other", { options: [{ value: "other", label: "Other" }] }],
    ["checkbox", "other", { options: [{ value: "other", label: "Other" }] }],
    [
      "checkbox",
      ["other"],
      {
        options: [
          { value: "other", label: "Other" },
          { value: "yes", label: "Yes" },
        ],
      },
    ],
    [
      "checkbox-accordion",
      ["other"],
      {
        groups: [
          { label: "Other", options: [{ value: "other", label: "Other" }] },
        ],
      },
    ],
    [
      "checkbox-accordion",
      ["other"],
      {
        groups: [
          {
            label: "Sources",
            options: [
              { value: "other", label: "Other" },
              { value: "yes", label: "Yes" },
            ],
          },
        ],
      },
    ],
  ] as const)(
    "%s option labels stay separate from similarly named fields (%j)",
    async (htmlType, value, config) => {
      mockState = { value, meta: { isValid: true, errors: [] } };
      const choice = primitive(htmlType, {
        id: "step-1_source",
        ...structuredClone(config),
      } as Partial<ClientPrimitive>);
      const detail = primitive("text", {
        id: "step-1_source-other",
        label: "Specify other",
      });
      const { container } = render(
        <>
          <FieldRenderer
            form={mockForm}
            field={choice}
            validationProperties={noValidation}
          />
          <FieldRenderer
            form={mockForm}
            field={detail}
            validationProperties={noValidation}
          />
        </>,
      );

      expect(
        screen.getByRole(htmlType === "radio" ? "radio" : "checkbox", {
          name: "Other",
          exact: true,
        }),
      ).toBeChecked();
      const text = screen.getByRole("textbox", {
        name: "Specify other (optional)",
        exact: true,
      });
      await userEvent
        .setup()
        .click(screen.getByText("Specify other", { selector: "label" }));
      expect(text).toHaveFocus();
      const ids = [...container.querySelectorAll("[id]")].map(
        (element) => element.id,
      );
      expect(new Set(ids).size).toBe(ids.length);
    },
  );

  // -------------------------------------------------------------------------
  // Date onChange handlers
  // -------------------------------------------------------------------------
  describe("date field onChange handlers", () => {
    it("changing the day input calls handleChange with updated day", async () => {
      const user = userEvent.setup();
      mockState = {
        value: { day: "1", month: "6", year: "2024" },
        meta: { isValid: true, errors: [] },
      };
      const { container } = renderField(primitive("date"));
      const dateParts = container.querySelectorAll(".govbb-date-input__part");
      const dayInput = dateParts[0].querySelector("input") as HTMLInputElement;
      await user.clear(dayInput);
      await user.type(dayInput, "15");
      expect(mockFieldApi.handleChange).toHaveBeenCalled();
    });

    it("typing a non-numeric character never stores NaN", async () => {
      const user = userEvent.setup();
      mockState = {
        value: { day: "1", month: "6", year: "2024" },
        meta: { isValid: true, errors: [] },
      };
      const { container } = renderField(primitive("date"));
      const dateParts = container.querySelectorAll(".govbb-date-input__part");
      const dayInput = dateParts[0].querySelector("input") as HTMLInputElement;
      await user.clear(dayInput);
      await user.type(dayInput, "a");
      // Regression: non-numeric input must never be stored (#815 keeps parts as
      // digit-strings, so a stray "a" yields `undefined`, never "NaN").
      for (const [arg] of mockFieldApi.handleChange.mock.calls) {
        const day = (arg as { day?: string }).day;
        expect(day === undefined || /^\d+$/.test(day)).toBe(true);
      }
    });

    it("changing the month input calls handleChange with updated month", async () => {
      const user = userEvent.setup();
      mockState = {
        value: { day: "1", month: "6", year: "2024" },
        meta: { isValid: true, errors: [] },
      };
      const { container } = renderField(primitive("date"));
      const dateParts = container.querySelectorAll(".govbb-date-input__part");
      const monthInput = dateParts[1].querySelector(
        "input",
      ) as HTMLInputElement;
      await user.clear(monthInput);
      await user.type(monthInput, "3");
      expect(mockFieldApi.handleChange).toHaveBeenCalled();
    });

    it("changing the year input calls handleChange with updated year", async () => {
      const user = userEvent.setup();
      mockState = {
        value: { day: "1", month: "6", year: "2024" },
        meta: { isValid: true, errors: [] },
      };
      const { container } = renderField(primitive("date"));
      const dateParts = container.querySelectorAll(".govbb-date-input__part");
      const yearInput = dateParts[2].querySelector("input") as HTMLInputElement;
      await user.clear(yearInput);
      await user.type(yearInput, "2025");
      expect(mockFieldApi.handleChange).toHaveBeenCalled();
    });

    it("renders with empty inputs when value is undefined", () => {
      mockState = { value: undefined, meta: { isValid: true, errors: [] } };
      const { container } = renderField(primitive("date"));
      const inputs = container.querySelectorAll('input[type="text"]');
      inputs.forEach((input) => {
        expect((input as HTMLInputElement).value).toBe("");
      });
    });
  });

  // -------------------------------------------------------------------------
  // Date field error highlighting (GOV.UK guidance: highlight failing parts)
  // -------------------------------------------------------------------------
  describe("date field error highlighting", () => {
    const partInputs = (container: HTMLElement) =>
      Array.from(
        container.querySelectorAll(".govbb-date-input__field"),
      ) as HTMLInputElement[];

    it("renders the structured error's message and highlights only its parts", () => {
      mockState = {
        value: { day: "5", year: "1990" },
        meta: {
          isValid: false,
          errors: [
            { message: "Date of birth must include a month", parts: ["month"] },
          ],
        },
      };
      const { container } = renderField(primitive("date"));

      expect(
        screen.getByText("Date of birth must include a month"),
      ).toBeTruthy();
      const [day, month, year] = partInputs(container);
      expect(day.getAttribute("aria-invalid")).toBeNull();
      expect(month.getAttribute("aria-invalid")).toBe("true");
      expect(year.getAttribute("aria-invalid")).toBeNull();
    });

    it("highlights the whole input when all parts are listed", () => {
      mockState = {
        value: undefined,
        meta: {
          isValid: false,
          errors: [
            {
              message: "Enter date of birth",
              parts: ["day", "month", "year"],
            },
          ],
        },
      };
      const { container } = renderField(primitive("date"));
      partInputs(container).forEach((input) => {
        expect(input.getAttribute("aria-invalid")).toBe("true");
      });
    });

    it("falls back to highlighting every part for a plain string error", () => {
      mockState = {
        value: undefined,
        meta: { isValid: false, errors: ["Some error"] },
      };
      const { container } = renderField(primitive("date"));
      expect(screen.getByText("Some error")).toBeTruthy();
      partInputs(container).forEach((input) => {
        expect(input.getAttribute("aria-invalid")).toBe("true");
      });
    });

    it("anchors the fieldset with the field id and describes errors at group level", () => {
      mockState = {
        value: undefined,
        meta: {
          isValid: false,
          errors: [
            { message: "Enter date of birth", parts: ["day", "month", "year"] },
          ],
        },
      };
      const field = primitive("date");
      const { container } = renderField(field);

      // The ErrorSummary links to #field.id — the fieldset must carry it.
      const fieldset = container.querySelector(`[id="${field.id}"]`);
      expect(fieldset?.tagName).toBe("FIELDSET");
      expect(fieldset?.getAttribute("role")).toBe("group");
      expect(fieldset?.getAttribute("aria-describedby")).toBe(
        `${field.id}-error`,
      );
      // Inputs are described at the group level, not individually.
      partInputs(container as HTMLElement).forEach((input) => {
        expect(input.getAttribute("aria-describedby")).toBeNull();
      });
    });
  });

  // -------------------------------------------------------------------------
  // Radio with inset fields
  // -------------------------------------------------------------------------
  describe("radio with insetFieldsByOption", () => {
    it("shows inset fields when the option matching the selection has inset entries", () => {
      mockState = { value: "yes", meta: { isValid: true, errors: [] } };

      const insetField = primitive("text", {
        id: "step-1.inset-field",
        fieldId: "inset-field",
        name: "inset-field",
        label: "Inset field label",
        htmlType: "text",
      });

      const insetFieldsByOption = new Map([
        ["yes", [{ field: insetField, validationProperties: noValidation }]],
      ]);

      const { container } = renderField(
        primitive("radio", {
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
        }),
        { insetFieldsByOption },
      );

      expect(
        container.querySelector(".govbb-radio-item__conditional"),
      ).toBeTruthy();
    });

    it("does not show inset fields when a different option is selected", () => {
      mockState = { value: "no", meta: { isValid: true, errors: [] } };

      const insetField = primitive("text", {
        id: "step-1.inset-field",
        fieldId: "inset-field",
        name: "inset-field",
        label: "Inset field label",
        htmlType: "text",
      });

      const insetFieldsByOption = new Map([
        ["yes", [{ field: insetField, validationProperties: noValidation }]],
      ]);

      const { container } = renderField(
        primitive("radio", {
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
        }),
        { insetFieldsByOption },
      );

      expect(
        container.querySelector(".govbb-radio-item__conditional"),
      ).toBeNull();
    });

    it("renders a revealed radio's OWN inset fields nested inside it", () => {
      mockState = { value: "yes", meta: { isValid: true, errors: [] } };

      const deepField = primitive("text", {
        id: "step-1.deep-field",
        fieldId: "deep-field",
        name: "deep-field",
        label: "Deep field label",
      });
      const nestedRadio = primitive("radio", {
        id: "step-1.nested-radio",
        fieldId: "nested-radio",
        name: "nested-radio",
        label: "Nested radio label",
        options: [
          { value: "yes", label: "Yes" },
          { value: "no", label: "No" },
        ],
      });

      const insetFieldsByOption = new Map([
        [
          "yes",
          [
            {
              field: nestedRadio,
              validationProperties: noValidation,
              insetFieldsByOption: new Map([
                [
                  "yes",
                  [{ field: deepField, validationProperties: noValidation }],
                ],
              ]),
            },
          ],
        ],
      ]);

      const { container } = renderField(
        primitive("radio", {
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
        }),
        { insetFieldsByOption },
      );

      // The deep field sits inside the NESTED radio's reveal, which itself
      // sits inside the outer radio's reveal — two levels, not one flat list.
      const outerReveal = container.querySelector(
        ".govbb-radio-item__conditional",
      );
      expect(outerReveal).toBeTruthy();
      const innerReveal = outerReveal!.querySelector(
        ".govbb-radio-item__conditional",
      );
      expect(innerReveal).toBeTruthy();
      expect(innerReveal!.querySelector("#step-1\\.deep-field")).toBeTruthy();
    });
  });

  // -------------------------------------------------------------------------
  // Select with inset fields (#863) — same conditional-reveal pattern as
  // radio, but the inset renders below the whole control since a <select>
  // has no per-option DOM position.
  // -------------------------------------------------------------------------
  describe("select with insetFieldsByOption", () => {
    const selectOptions = [
      { value: "yes", label: "Yes" },
      { value: "no", label: "No" },
    ];

    function insetEntriesFor(value: string) {
      const insetField = primitive("text", {
        id: "step-1.inset-field",
        fieldId: "inset-field",
        name: "inset-field",
        label: "Inset field label",
        htmlType: "text",
      });
      return new Map([
        [value, [{ field: insetField, validationProperties: noValidation }]],
      ]);
    }

    it("shows inset fields when the selected value has inset entries", () => {
      mockState = { value: "yes", meta: { isValid: true, errors: [] } };

      const { container } = renderField(
        primitive("select", { options: selectOptions }),
        { insetFieldsByOption: insetEntriesFor("yes") },
      );

      const inset = container.querySelector(".govbb-select__conditional");
      expect(inset).toBeTruthy();
      // The inset field itself renders inside the conditional wrapper.
      expect(inset?.querySelector("input")).toBeTruthy();
    });

    it("does not show inset fields when a different value is selected", () => {
      mockState = { value: "no", meta: { isValid: true, errors: [] } };

      const { container } = renderField(
        primitive("select", { options: selectOptions }),
        { insetFieldsByOption: insetEntriesFor("yes") },
      );

      expect(container.querySelector(".govbb-select__conditional")).toBeNull();
    });

    it("does not show inset fields when nothing is selected", () => {
      mockState = { value: undefined, meta: { isValid: true, errors: [] } };

      const { container } = renderField(
        primitive("select", { options: selectOptions }),
        { insetFieldsByOption: insetEntriesFor("yes") },
      );

      expect(container.querySelector(".govbb-select__conditional")).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // "(optional)" label suffix — derived from the resolved required rule, using
  // the validator's definition of required (a bare rule counts as required).
  // Required fields carry no mark. optionalIf fields are statically required,
  // so they never carry it and the label never rewrites itself mid-form.
  // -------------------------------------------------------------------------
  describe("optional label suffix", () => {
    it("required: {value: false} → muted (optional) inside the label", () => {
      const { container } = renderField(
        primitive("text", { validations: { required: { value: false } } }),
      );
      const suffix = container.querySelector("label .govbb-label__optional");
      expect(suffix?.textContent).toBe("(optional)");
    });

    it("no required rule at all → optional, suffix shown", () => {
      const { container } = renderField(primitive("text"));
      expect(container.querySelector(".govbb-label__optional")).toBeTruthy();
    });

    it("required: {value: true} → no suffix", () => {
      const { container } = renderField(
        primitive("text", { validations: { required: { value: true } } }),
      );
      expect(container.querySelector(".govbb-label__optional")).toBeNull();
    });

    it("bare required rule (no value key) → required, no suffix", () => {
      const { container } = renderField(
        primitive("text", {
          validations: { required: { error: "Needed" } },
        }),
      );
      expect(container.querySelector(".govbb-label__optional")).toBeNull();
    });

    it("radio → suffix renders inside the legend", () => {
      const { container } = renderField(
        primitive("radio", {
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
          validations: { required: { value: false } },
        }),
      );
      const suffix = container.querySelector(
        ".govbb-fieldset__legend .govbb-label__optional",
      );
      expect(suffix?.textContent).toBe("(optional)");
    });

    it("option labels never carry the suffix, only the field legend", () => {
      const { container } = renderField(
        primitive("radio", {
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
          validations: { required: { value: false } },
        }),
      );
      expect(container.querySelectorAll(".govbb-label__optional")).toHaveLength(
        1,
      );
    });

    it("ui.hideLabel → suffix stays inside the visually-hidden label", () => {
      const { container } = renderField(
        primitive("text", {
          ui: { hideLabel: true },
          validations: { required: { value: false } },
        }),
      );
      const label = container.querySelector(".govbb-label");
      expect(label).toHaveClass("govbb-visually-hidden");
      expect(label?.querySelector(".govbb-label__optional")).toBeTruthy();
      // Nothing visible leaks outside the hidden label.
      expect(container.querySelectorAll(".govbb-label__optional")).toHaveLength(
        1,
      );
    });
  });

  // -------------------------------------------------------------------------
  // ui.hideLabel — visually hides the label/legend while keeping it in the DOM
  // so the accessible name (htmlFor / <legend> grouping) is preserved.
  // -------------------------------------------------------------------------
  describe("ui.hideLabel", () => {
    it("text → label is present and carries govbb-visually-hidden when set", () => {
      const { container } = renderField(
        primitive("text", {
          label: "Email address",
          ui: { hideLabel: true },
          validations: { required: { value: true } },
        }),
      );
      const label = container.querySelector(".govbb-label");
      expect(label).toBeTruthy();
      expect(label?.textContent).toBe("Email address");
      expect(label).toHaveClass("govbb-visually-hidden");
    });

    it("text → label has no govbb-visually-hidden when flag is unset", () => {
      const { container } = renderField(primitive("text"));
      const label = container.querySelector(".govbb-label");
      expect(label).toBeTruthy();
      expect(label).not.toHaveClass("govbb-visually-hidden");
    });

    it("radio → legend is present and carries govbb-visually-hidden when set", () => {
      const { container } = renderField(
        primitive("radio", {
          label: "Pick one",
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
          ui: { hideLabel: true },
          validations: { required: { value: true } },
        }),
      );
      const legend = container.querySelector(".govbb-fieldset__legend");
      expect(legend).toBeTruthy();
      expect(legend?.textContent).toBe("Pick one");
      expect(legend).toHaveClass("govbb-visually-hidden");
    });

    it("radio → legend has no govbb-visually-hidden when flag is unset", () => {
      const { container } = renderField(
        primitive("radio", {
          options: [
            { value: "yes", label: "Yes" },
            { value: "no", label: "No" },
          ],
        }),
      );
      const legend = container.querySelector(".govbb-fieldset__legend");
      expect(legend).toBeTruthy();
      expect(legend).not.toHaveClass("govbb-visually-hidden");
    });
  });

  // The upload widget reports when its Continue block changes; a field already
  // showing an error is re-judged so "Wait for your file…" clears (#2940).
  describe("file field re-judging its error as uploads change", () => {
    const fileField = primitive("file", {
      validations: { fileTypes: { value: [".pdf"], error: "Upload a PDF" } },
    });

    // Picking a file starts an upload, which changes the block.
    const pickFile = async (container: HTMLElement) => {
      vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
      const input = container.querySelector(
        ".govbb-file-upload__input",
      ) as HTMLInputElement;
      await userEvent.upload(
        input,
        new File(["x"], "a.pdf", { type: "application/pdf" }),
      );
    };

    afterEach(() => vi.restoreAllMocks());

    it("re-validates a field that is showing an error", async () => {
      mockState = { value: null, meta: { isValid: false, errors: ["x"] } };
      const { container } = renderField(fileField);
      await pickFile(container);
      expect(mockFieldApi.validate).toHaveBeenCalledWith("submit");
    });

    // The form sends the person back here with the server's refusal (an unsafe
    // file) on the field; re-judging on arrival would wipe it.
    it("doesn't re-validate an error on arrival, before any upload changes", () => {
      mockState = { value: null, meta: { isValid: false, errors: ["x"] } };
      mockFieldApi.validate.mockClear();
      renderField(fileField);
      expect(mockFieldApi.validate).not.toHaveBeenCalled();
    });

    it("leaves a field with no error alone, so nothing shows before Continue", async () => {
      mockState = { value: null, meta: { isValid: true, errors: [] } };
      mockFieldApi.validate.mockClear();
      const { container } = renderField(fileField);
      await pickFile(container);
      expect(mockFieldApi.validate).not.toHaveBeenCalled();
    });
  });
});
