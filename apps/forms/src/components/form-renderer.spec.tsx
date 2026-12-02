import type { Mock } from "vitest";
/**
 * form-renderer.spec.tsx
 *
 * Covers:
 * - Returns null when visibleSteps is empty
 * - Renders the form title on a normal step
 * - Renders the step title
 * - Hides the Previous button on the first step (currentIndex = 0)
 * - Shows the Previous button when not on the first step (currentIndex = 1)
 * - Shows "Continue" button on regular steps
 * - Shows "Submit" button on the declaration step
 * - Does NOT show navigation buttons on the submission-confirmation step
 * - Renders Review component on check-your-answers step
 * - Renders ApplicantNameDisplay on the declaration step
 * - Renders SubmissionConfirmation on the submission-confirmation step
 * - Renders a FieldRenderer for each plain field in the step
 * - show-hide group: nests controlled fields inside its toggle renderer
 * - radio-conditional: radio field with conditional child is grouped correctly
 */

import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useStore } from "@tanstack/react-form";
import { useStepGuard } from "../hooks/use-step-guard";

vi.mock("@tanstack/react-form", () => ({
  useStore: vi.fn(),
}));

vi.mock("../hooks/use-step-guard", () => ({
  useStepGuard: vi.fn(),
}));

// The mock surfaces enough of the props passed to FieldRenderer that wiring
// tests can verify the toggle/insetFieldsByOption arguments — without this
// extra metadata the spec could only assert which field IDs were rendered,
// not whether the right props were threaded through.
type MockInsetEntry = {
  field: { id: string };
  insetFieldsByOption?: Map<string, MockInsetEntry[]>;
};

/** A field id, or `{ id, nested }` when the entry hosts reveals of its own. */
function serializeInsetEntry(entry: MockInsetEntry) {
  if (!entry.insetFieldsByOption) return entry.field.id;
  return {
    id: entry.field.id,
    nested: Array.from(entry.insetFieldsByOption.entries()).map(
      ([value, entries]) => [value, entries.map(serializeInsetEntry)],
    ),
  };
}

vi.mock("./field-renderer", () => ({
  __esModule: true,
  default: (props: {
    field: { id: string; label?: string; hint?: string };
    children?: ReactNode;
    formVersion?: string;
    insetFieldsByOption?: Map<string, MockInsetEntry[]>;
  }) => (
    <div
      data-testid="field-renderer"
      data-field-id={props.field.id}
      data-label={props.field.label}
      data-hint={props.field.hint}
      data-form-version={props.formVersion}
      data-inset-options={
        props.insetFieldsByOption
          ? JSON.stringify(
              Array.from(props.insetFieldsByOption.entries()).map(
                ([value, entries]) => [value, entries.map(serializeInsetEntry)],
              ),
            )
          : ""
      }
    >
      {props.children}
    </div>
  ),
}));

vi.mock("./error-summary", () => ({
  __esModule: true,
  default: () => null,
}));

vi.mock("./review", () => ({
  __esModule: true,
  default: (props: { previewToken?: string; draftToken?: string }) => (
    <div
      data-testid="review"
      data-preview={props.previewToken}
      data-draft={props.draftToken}
    />
  ),
}));

vi.mock("./submission-confirmation", () => ({
  __esModule: true,
  default: (props: { markdownContent?: string; onPrint?: () => void }) => (
    <div data-testid="submission-confirmation">
      <span data-testid="confirmation-markdown">{props.markdownContent}</span>
      <button onClick={props.onPrint}>Print</button>
    </div>
  ),
}));

vi.mock("./applicant-name-display", () => ({
  __esModule: true,
  default: () => <div data-testid="applicant-name-display" />,
}));

vi.mock("../lib/analytics", () => ({ trackEvent: vi.fn() }));
import { trackEvent } from "../lib/analytics";
const mockTrackEvent = trackEvent as Mock;

import * as formsLibMock from "@forms/lib";
// The real collector, past the @forms/lib mock below, for the
// form-validation-error payload tests (#3929).
import { collectStepErrorCodes as realCollectStepErrorCodes } from "../lib/form-builder/validation-builder";

vi.mock("@forms/lib", async () => ({
  // The real one, so per-answer titles, labels and hints resolve from the
  // values each test feeds the store.
  getVisibleValues: (
    await vi.importActual<
      typeof import("../lib/form-builder/helpers/behavior-helper")
    >("../lib/form-builder/helpers/behavior-helper")
  ).getVisibleValues,
  getFullFieldId: (step: string, field: string) => `${step}_${field}`,
  addRepeatableStep: vi.fn(() => []),
  removeRepeatableStep: vi.fn(() => []),
  stepFieldIdConcactenator: "_",
  repeatStepConcactenator: "~",
  getRepeatStepCount: vi.fn(() => undefined),
  getInstanceMarker: vi.fn(() => undefined),
  buildFieldValidationProperties: vi.fn(() => ({
    onDynamic: vi.fn(),
    onBlur: vi.fn(),
  })),
  collectStepErrorCodes: vi.fn(() => []),
  stepPassesValidation: vi.fn(() => true),
}));

import FormRenderer from "./form-renderer";

const mockUseStore = useStore as Mock;
const mockUseStepGuard = useStepGuard as Mock;

const mockNavigateToStep = vi.fn();
const mockCompleteAndContinue = vi.fn();

function makeMeta(overrides: Record<string, unknown> = {}) {
  return {
    formId: "test-form",
    formTitle: "Test Form",
    steps: [],
    validationProperties: {},
    contactDetails: undefined,
    defaultValues: {},
    repeatSettings: {},
    ...overrides,
  };
}

function makeStep(stepId: string, fields: any[] = [], behaviours: any[] = []) {
  return { stepId, title: `Step ${stepId}`, fields, behaviours };
}

function makePlainField(id: string, fieldId: string, stepId: string) {
  return {
    id,
    fieldId,
    stepId,
    name: fieldId,
    label: fieldId,
    htmlType: "text" as const,
    disabled: false,
    hidden: false,
    behaviours: [],
  };
}

const mockForm = {
  store: {},
  state: {
    isValid: true,
    isSubmitting: false,
    isSubmitted: false,
    values: {},
    fieldMeta: {},
  },
  getFieldValue: vi.fn(),
  validateField: vi.fn().mockResolvedValue([]),
  handleSubmit: vi.fn(),
  deleteField: vi.fn(),
};

const mockRepeatableStepSettingsRef = { current: {} };

const mockSubmissionState = {
  hasPayment: false,
  serviceName: "Test Service",
  submissionSuccess: true,
  referenceNumber: "REF-001",
  date: "2026-05-22",
};

beforeEach(() => {
  // resetAllMocks clears both call history AND mock implementations / return
  // values set via mockReturnValue/mockResolvedValue. Without this, e.g.
  // `mockForm.getFieldValue.mockReturnValue("yes")` set in one test would
  // silently leak into subsequent tests under `clearAllMocks`.
  vi.resetAllMocks();
  // resetAllMocks doesn't touch plain object fields, so reset form.state too.
  mockForm.state = {
    isValid: true,
    isSubmitting: false,
    isSubmitted: false,
    values: {},
    fieldMeta: {},
  };
  mockForm.validateField.mockResolvedValue([]);
  mockUseStepGuard.mockReturnValue({
    navigateToStep: mockNavigateToStep,
    completeAndContinue: mockCompleteAndContinue,
    currentIndex: 0,
  });
  mockUseStore.mockImplementation(
    (_store: unknown, selector: (state: any) => any) => {
      if (!selector) return {};
      try {
        return selector({ values: {}, fieldMeta: {} });
      } catch {
        return {};
      }
    },
  );
});

describe("FormRenderer", () => {
  it("returns null when visibleSteps is empty", () => {
    const { container } = render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("renders the form title on a normal step", () => {
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta({ formTitle: "My Form" }) as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByText(/My Form/)).toBeInTheDocument();
  });

  it("renders the step title", () => {
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.getByRole("heading", { name: /Step step-1/ }),
    ).toBeInTheDocument();
  });

  it("renders markdownContent and suppresses the title on a content-only step", () => {
    const step = {
      ...makeStep("about-this-camp"),
      markdownContent: "## Apply for camp\n\nIntro copy",
    };
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="about-this-camp"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    // react-markdown is mocked with a passthrough renderer, so this asserts the
    // step wires its copy through markdown.
    expect(screen.getByTestId("react-markdown")).toHaveTextContent(
      "Apply for camp",
    );
    // The step's own <h1> is suppressed — the markdown supplies its heading.
    expect(
      screen.queryByRole("heading", { name: /Step about-this-camp/ }),
    ).toBeNull();
  });

  it("renders a conditionalTitle when its condition matches the form values", () => {
    const step = {
      stepId: "birth-details",
      title: "Provide the person's birth details",
      conditionalTitle: [
        {
          targetStepId: "applying-for-yourself",
          targetFieldId: "applying-for-yourself",
          operator: "equal" as const,
          value: "yes",
          title: "Provide your birth details",
        },
      ],
      fields: [],
      behaviours: [],
    };
    // The watched answer ("yes") lives under its composite `stepId_fieldId` key.
    mockUseStore.mockImplementation(
      (_store: unknown, selector: (state: any) => any) =>
        selector({
          values: { "applying-for-yourself_applying-for-yourself": "yes" },
          fieldMeta: {},
        }),
    );
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="birth-details"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.getByRole("heading", { name: /Provide your birth details/ }),
    ).toBeInTheDocument();
  });

  it("falls back to the static title when no conditionalTitle matches", () => {
    const step = {
      stepId: "birth-details",
      title: "Provide the person's birth details",
      conditionalTitle: [
        {
          targetStepId: "applying-for-yourself",
          targetFieldId: "applying-for-yourself",
          operator: "equal" as const,
          value: "yes",
          title: "Provide your birth details",
        },
      ],
      fields: [],
      behaviours: [],
    };
    mockUseStore.mockImplementation(
      (_store: unknown, selector: (state: any) => any) =>
        selector({
          values: { "applying-for-yourself_applying-for-yourself": "no" },
          fieldMeta: {},
        }),
    );
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="birth-details"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.getByRole("heading", {
        name: /Provide the person's birth details/,
      }),
    ).toBeInTheDocument();
  });

  it("hides Previous button on first step (currentIndex = 0)", () => {
    mockUseStepGuard.mockReturnValue({
      navigateToStep: mockNavigateToStep,
      completeAndContinue: mockCompleteAndContinue,
      currentIndex: 0,
    });
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /previous/i }),
    ).not.toBeInTheDocument();
  });

  it("shows Previous button when not on first step (currentIndex = 1)", () => {
    mockUseStepGuard.mockReturnValue({
      navigateToStep: mockNavigateToStep,
      completeAndContinue: mockCompleteAndContinue,
      currentIndex: 1,
    });
    const step1 = makeStep("step-1");
    const step2 = makeStep("step-2");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-2"
        visibleSteps={[step1, step2]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.getByRole("button", { name: /previous/i }),
    ).toBeInTheDocument();
  });

  it("shows 'Continue' button on regular steps", () => {
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.getByRole("button", { name: /continue/i }),
    ).toBeInTheDocument();
  });

  it("shows 'Submit' button on the declaration step", () => {
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByRole("button", { name: /submit/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /continue/i }),
    ).not.toBeInTheDocument();
  });

  it("shows 'Submit' on the step before submission-confirmation even without a declaration step", () => {
    // Surveys like the exit survey carry no `declaration` step; build-form
    // injects check-your-answers immediately before submission-confirmation, so
    // that becomes the submit step. Without this the survey could never be
    // submitted (its Continue button would skip the submission entirely).
    const cya = makeStep("check-your-answers");
    const confirmation = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="check-your-answers"
        visibleSteps={[cya, confirmation]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByRole("button", { name: /submit/i })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /continue/i }),
    ).not.toBeInTheDocument();
  });

  it("does not show navigation buttons on submission-confirmation step", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(
      screen.queryByRole("button", { name: /continue/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /submit/i }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /previous/i }),
    ).not.toBeInTheDocument();
  });

  it("emits form-confirmation-view once on the confirmation step (#1955)", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const views = mockTrackEvent.mock.calls.filter(
      (c) => c[0] === "form-confirmation-view",
    );
    expect(views).toHaveLength(1);
    expect(views[0][1]).toMatchObject({
      form: "test-form",
      outcome: "success",
      hasPayment: false,
    });
    // no payment return → no payment-returned event
    expect(
      mockTrackEvent.mock.calls.some((c) => c[0] === "payment-returned"),
    ).toBe(false);
  });

  it("emits form-print when the confirmation is printed (#3514)", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Print" }));

    expect(
      mockTrackEvent.mock.calls.filter((c) => c[0] === "form-print"),
    ).toEqual([
      ["form-print", { form: "test-form", category: expect.any(String) }],
    ]);
  });

  it("also emits payment-returned when returning from EzPay (#1955)", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={
          {
            ...mockSubmissionState,
            hasPayment: true,
            paymentSuccess: true,
          } as any
        }
      />,
    );
    const returned = mockTrackEvent.mock.calls.filter(
      (c) => c[0] === "payment-returned",
    );
    expect(returned).toHaveLength(1);
    expect(returned[0][1]).toMatchObject({
      form: "test-form",
      outcome: "success",
    });
  });

  it("renders Review component on check-your-answers step", () => {
    const step = makeStep("check-your-answers");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="check-your-answers"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByTestId("review")).toBeInTheDocument();
  });

  it("hands the preview and draft tokens to Review for its Change links", () => {
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="check-your-answers"
        visibleSteps={[makeStep("check-your-answers")]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
        previewToken="prev-1"
        draftToken="draft-1"
      />,
    );
    const review = screen.getByTestId("review");
    expect(review).toHaveAttribute("data-preview", "prev-1");
    expect(review).toHaveAttribute("data-draft", "draft-1");
  });

  it("renders ApplicantNameDisplay on declaration step", () => {
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByTestId("applicant-name-display")).toBeInTheDocument();
  });

  it("renders SubmissionConfirmation on submission-confirmation step", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByTestId("submission-confirmation")).toBeInTheDocument();
  });

  it("redirects to check-your-answers when on submission-confirmation with no submissionState", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={undefined}
      />,
    );
    // Refreshing on the confirmation step loses the in-memory submissionState.
    // Rather than render an empty (or previously fake) confirmation, bounce the
    // user back to where they can re-submit.
    expect(mockNavigateToStep).toHaveBeenCalledWith("check-your-answers");
  });

  it("does NOT redirect away from submission-confirmation when submissionState exists", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(mockNavigateToStep).not.toHaveBeenCalledWith("check-your-answers");
  });

  describe("conditionalHint (#3637)", () => {
    const JOINT_HINT =
      "Include land or property you own on your own or with someone else.";
    const conditionalHint = [
      {
        targetStepId: "applying-with",
        targetFieldId: "applying-with",
        operator: "equal" as const,
        value: "with-another-person",
        hint: JOINT_HINT,
      },
    ];
    // The watched answer lives under its composite `stepId_fieldId` key.
    let values: Record<string, unknown> = {};
    beforeEach(() => {
      values = {};
      mockUseStore.mockImplementation(
        (_store: unknown, selector: (state: any) => any) =>
          selector({ values, fieldMeta: {} }),
      );
    });

    function renderHintStep(field: Record<string, unknown>) {
      const step = makeStep("property", [
        { ...makePlainField("property_land", "land", "property"), ...field },
      ]);
      const props = {
        form: mockForm,
        formMeta: makeMeta() as any,
        stepId: "property",
        visibleSteps: [step],
        repeatableStepSettingsRef: mockRepeatableStepSettingsRef as any,
        submissionState: mockSubmissionState as any,
      };
      const view = render(<FormRenderer {...props} />);
      return {
        renderer: () => screen.getByTestId("field-renderer"),
        rerender: () => view.rerender(<FormRenderer {...props} />),
      };
    }

    it("renders the conditional hint when its condition matches", () => {
      values = { "applying-with_applying-with": "with-another-person" };
      const { renderer } = renderHintStep({ conditionalHint });
      expect(renderer()).toHaveAttribute("data-hint", JOINT_HINT);
    });

    it("changes the hint when the watched answer changes", () => {
      values = { "applying-with_applying-with": "on-my-own" };
      const { renderer, rerender } = renderHintStep({
        hint: "Static hint",
        conditionalHint,
      });
      expect(renderer()).toHaveAttribute("data-hint", "Static hint");

      values = { "applying-with_applying-with": "with-another-person" };
      rerender();
      expect(renderer()).toHaveAttribute("data-hint", JOINT_HINT);
    });

    it("falls back to the static hint when no conditionalHint matches", () => {
      values = { "applying-with_applying-with": "on-my-own" };
      const { renderer } = renderHintStep({
        hint: "Static hint",
        conditionalHint,
      });
      expect(renderer()).toHaveAttribute("data-hint", "Static hint");
    });

    it("removes the hint when the watched answer stops matching and there is no static hint", () => {
      values = { "applying-with_applying-with": "with-another-person" };
      const { renderer, rerender } = renderHintStep({ conditionalHint });
      expect(renderer()).toHaveAttribute("data-hint", JOINT_HINT);

      values = { "applying-with_applying-with": "on-my-own" };
      rerender();
      expect(renderer()).not.toHaveAttribute("data-hint");
    });

    it("resolves a field's conditionalLabel and conditionalHint together", () => {
      values = { "applying-with_applying-with": "with-another-person" };
      const { renderer } = renderHintStep({
        label: "Land you own",
        conditionalLabel: [
          {
            targetStepId: "applying-with",
            targetFieldId: "applying-with",
            operator: "equal" as const,
            value: "with-another-person",
            label: "Land you own jointly",
          },
        ],
        conditionalHint,
      });
      expect(renderer()).toHaveAttribute("data-label", "Land you own jointly");
      expect(renderer()).toHaveAttribute("data-hint", JOINT_HINT);
    });

    it("renders no hint when there is no static hint and no match", () => {
      values = { "applying-with_applying-with": "on-my-own" };
      const { renderer } = renderHintStep({ conditionalHint });
      expect(renderer()).not.toHaveAttribute("data-hint");
    });
  });

  describe("an answer on a step that is now hidden (#3948)", () => {
    // The applicant said they own property, answered "with another person" on
    // the step that question opens, then went back and said they own none.
    // That step is now hidden, but form state keeps its answer (keep-but-hide),
    // so the label, hint and title must not resolve from it.
    const steps = [
      makeStep("owns-property", [
        makePlainField("owns-property_owns", "owns", "owns-property"),
      ]),
      makeStep(
        "applying-with",
        [
          makePlainField(
            "applying-with_applying-with",
            "applying-with",
            "applying-with",
          ),
        ],
        [
          {
            type: "stepConditionalOn",
            targetStepId: "owns-property",
            targetFieldId: "owns",
            operator: "equal",
            value: "yes",
          },
        ],
      ),
    ];
    const watchesApplyingWith = {
      targetStepId: "applying-with",
      targetFieldId: "applying-with",
      operator: "equal" as const,
      value: "with-another-person",
    };
    const propertyStep = {
      ...makeStep("property", [
        {
          ...makePlainField("property_land", "land", "property"),
          label: "Land you own",
          conditionalLabel: [
            { ...watchesApplyingWith, label: "Land you own jointly" },
          ],
          hint: "Static hint",
          conditionalHint: [
            { ...watchesApplyingWith, hint: "Include land you own jointly." },
          ],
        },
      ]),
      title: "Tell us about your land",
      conditionalTitle: [
        { ...watchesApplyingWith, title: "Tell us about your joint land" },
      ],
    };

    beforeEach(() => {
      mockUseStore.mockImplementation(
        (_store: unknown, selector: (state: any) => any) =>
          selector({
            values: {
              "owns-property_owns": "no",
              "applying-with_applying-with": "with-another-person", // stale
            },
            fieldMeta: {},
          }),
      );
      render(
        <FormRenderer
          form={mockForm}
          formMeta={makeMeta({ steps: [...steps, propertyStep] }) as any}
          stepId="property"
          visibleSteps={[propertyStep]}
          repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
          submissionState={mockSubmissionState as any}
        />,
      );
    });

    it("renders the field's default label", () => {
      expect(screen.getByTestId("field-renderer")).toHaveAttribute(
        "data-label",
        "Land you own",
      );
    });

    it("renders the field's static hint", () => {
      expect(screen.getByTestId("field-renderer")).toHaveAttribute(
        "data-hint",
        "Static hint",
      );
    });

    it("renders the step's default title", () => {
      expect(
        screen.getByRole("heading", { name: /Tell us about your land/ }),
      ).toBeInTheDocument();
    });
  });

  it("renders a FieldRenderer for each plain field in the step", () => {
    const fields = [
      makePlainField("step-1_field-a", "field-a", "step-1"),
      makePlainField("step-1_field-b", "field-b", "step-1"),
    ];
    const step = makeStep("step-1", fields);
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const renderers = screen.getAllByTestId("field-renderer");
    expect(renderers).toHaveLength(2);
  });

  it("builds validators from the field when it is missing from validationProperties (repeat instances, #432)", () => {
    const { buildFieldValidationProperties } = vi.mocked(formsLibMock);
    // A repeat-instance field (step~N_*) that buildValidation never saw, so it
    // has no entry in formMeta.validationProperties. Before the fix it would be
    // rendered with no validators and silently bypass validation.
    const repeatField = makePlainField("step-1~1_name", "name", "step-1~1");
    const presentField = makePlainField("step-1~1_age", "age", "step-1~1");
    const step = makeStep("step-1~1", [repeatField, presentField]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={
          makeMeta({
            steps: [step],
            // Only `age` has a pre-built validator entry; `name` does not.
            validationProperties: {
              "step-1~1_age": { onDynamic: vi.fn(), onBlur: vi.fn() },
            },
          }) as any
        }
        stepId="step-1~1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    // The missing field falls back to building validators from the field; the
    // present field uses its pre-built entry and is not rebuilt.
    expect(buildFieldValidationProperties).toHaveBeenCalledWith(repeatField);
    expect(buildFieldValidationProperties).not.toHaveBeenCalledWith(
      presentField,
    );
  });

  it("show-hide group: nests controlled fields inside its toggle renderer", () => {
    const toggleField = {
      id: "step1_toggle",
      fieldId: "toggle",
      stepId: "step1",
      name: "toggle",
      label: "Toggle",
      htmlType: "show-hide" as any,
      disabled: false,
      hidden: false,
      behaviours: [],
    };
    const controlledField = {
      id: "step1_detail",
      fieldId: "detail",
      stepId: "step1",
      name: "detail",
      label: "Detail",
      htmlType: "text" as const,
      disabled: false,
      hidden: false,
      behaviours: [{ type: "fieldConditionalOn", targetFieldId: "toggle" }],
    };
    const step = makeStep("step1", [toggleField, controlledField]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    const renderers = screen.getAllByTestId("field-renderer");
    const fieldIds = renderers.map((el) => el.getAttribute("data-field-id"));
    expect(fieldIds).toContain("step1_toggle");
    expect(fieldIds).toContain("step1_detail");
    expect(
      renderers.find((el) => el.dataset.fieldId === "step1_toggle"),
    ).toContainElement(
      renderers.find((el) => el.dataset.fieldId === "step1_detail")!,
    );
  });

  it("radio-conditional: radio field with conditional child is rendered as a FieldRenderer group", () => {
    const radioField = {
      id: "step1_choice",
      fieldId: "choice",
      stepId: "step1",
      name: "choice",
      label: "Choice",
      htmlType: "radio" as const,
      disabled: false,
      hidden: false,
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ],
      behaviours: [],
    };
    const conditionalChild = {
      id: "step1_extra",
      fieldId: "extra",
      stepId: "step1",
      name: "extra",
      label: "Extra",
      htmlType: "text" as const,
      disabled: false,
      hidden: false,
      behaviours: [
        {
          type: "fieldConditionalOn",
          targetFieldId: "choice",
          operator: "equal",
          value: "yes",
        },
      ],
    };
    const step = makeStep("step1", [radioField, conditionalChild]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    const renderers = screen.getAllByTestId("field-renderer");
    const fieldIds = renderers.map((el) => el.getAttribute("data-field-id"));
    expect(fieldIds).toContain("step1_choice");
    expect(fieldIds).not.toContain("step1_extra");

    // Verify the radio's `insetFieldsByOption` actually carries the
    // conditional child keyed by the option value the source wired it to.
    // Without this assertion the test only proves which field IDs render
    // outermost — it would not catch a regression that drops the
    // insetFieldsByOption prop or keys the entry under the wrong option.
    const radioEl = renderers.find(
      (el) => el.getAttribute("data-field-id") === "step1_choice",
    )!;
    const insetOptions = JSON.parse(
      radioEl.getAttribute("data-inset-options") || "[]",
    ) as Array<[string, string[]]>;
    expect(insetOptions).toEqual([["yes", ["step1_extra"]]]);
  });

  it("radio-conditional: a revealed radio keeps its OWN reveals, nested a level deeper", () => {
    const radio = (id: string, fieldId: string, behaviours: any[] = []) => ({
      id,
      fieldId,
      stepId: "step1",
      name: fieldId,
      label: fieldId,
      htmlType: "radio" as const,
      disabled: false,
      hidden: false,
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ],
      behaviours,
    });
    const revealedBy = (targetFieldId: string, value: string) => ({
      type: "fieldConditionalOn",
      targetFieldId,
      operator: "equal",
      value,
    });

    // outer=yes reveals inner; inner=yes reveals a notice, inner=no reveals a
    // detail field. The detail/notice ALSO carry the outer condition (the
    // stale-value guard authored in the recipe), so this asserts they nest
    // under the inner question rather than being claimed by the outer one.
    const outer = radio("step1_outer", "outer");
    const inner = radio("step1_inner", "inner", [revealedBy("outer", "yes")]);
    const notice = {
      ...makePlainField("step1_notice", "notice", "step1"),
      behaviours: [revealedBy("outer", "yes"), revealedBy("inner", "yes")],
    };
    const detail = {
      ...makePlainField("step1_detail", "detail", "step1"),
      behaviours: [revealedBy("outer", "yes"), revealedBy("inner", "no")],
    };
    const step = makeStep("step1", [outer, inner, notice, detail]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    // Only the outer radio renders page-level; everything else is an inset.
    const renderers = screen.getAllByTestId("field-renderer");
    const fieldIds = renderers.map((el) => el.getAttribute("data-field-id"));
    expect(fieldIds).toEqual(["step1_outer"]);

    const outerEl = renderers[0];
    const insetOptions = JSON.parse(
      outerEl.getAttribute("data-inset-options") || "[]",
    );
    expect(insetOptions).toEqual([
      [
        "yes",
        [
          {
            id: "step1_inner",
            nested: [
              ["yes", ["step1_notice"]],
              ["no", ["step1_detail"]],
            ],
          },
        ],
      ],
    ]);
  });

  it("select-conditional: select field with conditional child is grouped with insetFieldsByOption (#863)", () => {
    const selectField = {
      id: "step1_choice",
      fieldId: "choice",
      stepId: "step1",
      name: "choice",
      label: "Choice",
      htmlType: "select" as const,
      disabled: false,
      hidden: false,
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ],
      behaviours: [],
    };
    const conditionalChild = {
      id: "step1_extra",
      fieldId: "extra",
      stepId: "step1",
      name: "extra",
      label: "Extra",
      htmlType: "text" as const,
      disabled: false,
      hidden: false,
      behaviours: [
        {
          type: "fieldConditionalOn",
          targetFieldId: "choice",
          operator: "equal",
          value: "yes",
        },
      ],
    };
    const step = makeStep("step1", [selectField, conditionalChild]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    const renderers = screen.getAllByTestId("field-renderer");
    const fieldIds = renderers.map((el) => el.getAttribute("data-field-id"));
    expect(fieldIds).toContain("step1_choice");
    // The child is rendered inside the select's inset map, not page-level.
    expect(fieldIds).not.toContain("step1_extra");

    const selectEl = renderers.find(
      (el) => el.getAttribute("data-field-id") === "step1_choice",
    )!;
    const insetOptions = JSON.parse(
      selectEl.getAttribute("data-inset-options") || "[]",
    ) as Array<[string, string[]]>;
    expect(insetOptions).toEqual([["yes", ["step1_extra"]]]);
  });

  it("checkbox-conditional: a child revealed by one option is grouped with insetFieldsByOption", () => {
    const checkboxField = {
      id: "step1_choice",
      fieldId: "choice",
      stepId: "step1",
      name: "choice",
      label: "Choice",
      htmlType: "checkbox" as const,
      disabled: false,
      hidden: false,
      options: [
        { value: "yes", label: "Yes" },
        { value: "no", label: "No" },
      ],
      behaviours: [],
    };
    const conditionalChild = {
      id: "step1_extra",
      fieldId: "extra",
      stepId: "step1",
      name: "extra",
      label: "Extra",
      htmlType: "text" as const,
      disabled: false,
      hidden: false,
      behaviours: [
        {
          type: "fieldConditionalOn",
          targetFieldId: "choice",
          operator: "in",
          value: ["yes"],
        },
      ],
    };
    const step = makeStep("step1", [checkboxField, conditionalChild]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    const renderers = screen.getAllByTestId("field-renderer");
    const fieldIds = renderers.map((el) => el.getAttribute("data-field-id"));
    expect(fieldIds).toContain("step1_choice");
    expect(fieldIds).not.toContain("step1_extra");

    const checkboxEl = renderers.find(
      (el) => el.getAttribute("data-field-id") === "step1_choice",
    )!;
    const insetOptions = JSON.parse(
      checkboxEl.getAttribute("data-inset-options") || "[]",
    ) as Array<[string, string[]]>;
    expect(insetOptions).toEqual([["yes", ["step1_extra"]]]);
  });

  it("checkbox-conditional: a child revealed by several options keeps the page-level fallback", () => {
    const checkboxField = {
      id: "step1_choice",
      fieldId: "choice",
      stepId: "step1",
      name: "choice",
      label: "Choice",
      htmlType: "checkbox" as const,
      disabled: false,
      hidden: false,
      options: [
        { value: "yes", label: "Yes" },
        { value: "maybe", label: "Maybe" },
        { value: "no", label: "No" },
      ],
      behaviours: [],
    };
    const conditionalChild = {
      id: "step1_extra",
      fieldId: "extra",
      stepId: "step1",
      name: "extra",
      label: "Extra",
      htmlType: "text" as const,
      disabled: false,
      hidden: false,
      behaviours: [
        {
          type: "fieldConditionalOn",
          targetFieldId: "choice",
          operator: "in",
          value: ["yes", "maybe"],
        },
      ],
    };
    const step = makeStep("step1", [checkboxField, conditionalChild]);

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    // There is no single option to nest under, so both fields stay page-level.
    const renderers = screen.getAllByTestId("field-renderer");
    const fieldIds = renderers.map((el) => el.getAttribute("data-field-id"));
    expect(fieldIds).toContain("step1_choice");
    expect(fieldIds).toContain("step1_extra");

    const checkboxEl = renderers.find(
      (el) => el.getAttribute("data-field-id") === "step1_choice",
    )!;
    expect(checkboxEl.getAttribute("data-inset-options")).toBe("");
  });

  it("clicking Previous calls navigateToStep with the previous step's id", async () => {
    const user = userEvent.setup();
    mockUseStepGuard.mockReturnValue({
      navigateToStep: mockNavigateToStep,
      completeAndContinue: mockCompleteAndContinue,
      currentIndex: 1,
    });
    const step1 = makeStep("step-1");
    const step2 = makeStep("step-2");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-2"
        visibleSteps={[step1, step2]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /previous/i }));
    expect(mockNavigateToStep).toHaveBeenCalledWith("step-1");
  });

  it("clicking Continue calls form.validateField for each field and then completeAndContinue", async () => {
    const user = userEvent.setup();
    const field = makePlainField("step-1_name", "name", "step-1");
    const step = makeStep("step-1", [field]);
    mockForm.validateField.mockResolvedValue([]);
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(mockForm.validateField).toHaveBeenCalledWith(
      "step-1_name",
      "submit",
    );
    expect(mockCompleteAndContinue).toHaveBeenCalledWith("step-1");
  });

  it("clicking Submit calls form.handleSubmit and completeAndContinue when valid", async () => {
    const user = userEvent.setup();
    mockForm.state = { isValid: true, isSubmitting: false, values: {} };
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /submit/i }));
    expect(mockForm.handleSubmit).toHaveBeenCalled();
    expect(mockCompleteAndContinue).toHaveBeenCalledWith("declaration");
  });

  it("disables submission while a request is already in progress", async () => {
    const user = userEvent.setup();
    mockUseStore.mockImplementation((_store, selector) =>
      selector({ values: {}, fieldMeta: {}, isSubmitting: true }),
    );
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const submit = screen.getByRole("button", { name: "Submitting…" });
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(mockForm.handleSubmit).not.toHaveBeenCalled();
  });

  // #317: form.handleSubmit() resolves even when validation fails (it just
  // skips onSubmit). Before the fix, completeAndContinue ran unconditionally
  // after the await, advancing the user past their own errors. Now it's gated
  // on form.state.isValid. Run this against the pre-fix handleSubmit and it
  // fails — completeAndContinue is called despite isValid being false.
  it("clicking Submit does NOT call completeAndContinue when the form is invalid", async () => {
    const user = userEvent.setup();
    mockForm.state = { isValid: false, isSubmitting: false, values: {} };
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /submit/i }));
    // handleSubmit still ran (and resolved) — proving the premise — but the
    // invalid form must keep the user on the step.
    expect(mockForm.handleSubmit).toHaveBeenCalledTimes(1);
    expect(mockCompleteAndContinue).not.toHaveBeenCalled();
  });

  it("clicking Submit on the pre-confirmation step (no declaration) submits and advances", async () => {
    // The exit-survey path: the submit handler must fire from whichever step
    // precedes submission-confirmation, not only from a `declaration` step.
    const user = userEvent.setup();
    mockForm.state = { isValid: true, isSubmitting: false, values: {} };
    const cya = makeStep("check-your-answers");
    const confirmation = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="check-your-answers"
        visibleSteps={[cya, confirmation]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /submit/i }));
    expect(mockForm.handleSubmit).toHaveBeenCalled();
    expect(mockCompleteAndContinue).toHaveBeenCalledWith("check-your-answers");
  });

  // #3902: Submit reports the submit step's validation errors, as Continue
  // does for every other step, so the analytics see declaration-step errors.
  // #3929: both name only the fields that failed validation on screen.
  describe("form-validation-error (#3902, #3929)", () => {
    beforeEach(() => {
      // The real collector: it gives a code to a hidden, empty, required
      // field, so a payload built from all the step's fields would show it.
      vi.mocked(formsLibMock.collectStepErrorCodes).mockImplementation(
        realCollectStepErrorCodes,
      );
    });

    // Shown only to event organisers, as on the temporary restaurant permit.
    const organisersOnly = [
      {
        type: "fieldConditionalOn",
        targetStepId: "event-organiser",
        targetFieldId: "is-organiser",
        operator: "equal",
        value: "yes",
      },
    ];

    const validationErrorEvents = () =>
      mockTrackEvent.mock.calls.filter(
        ([event]) => event === "form-validation-error",
      );

    it("clicking Continue names only the fields that failed on screen", async () => {
      const user = userEvent.setup();
      Object.defineProperty(window, "scrollTo", {
        value: vi.fn(),
        writable: true,
      });
      const eventName = {
        ...makePlainField(
          "event-details_event-name",
          "event-name",
          "event-details",
        ),
        validations: { required: { value: true, error: "Enter the name" } },
      };
      const numPatrons = {
        ...makePlainField(
          "event-details_num-patrons",
          "num-patrons",
          "event-details",
        ),
        htmlType: "number" as const,
        validations: { required: { value: true, error: "Enter the number" } },
        behaviours: organisersOnly,
      };
      mockForm.state = {
        ...mockForm.state,
        values: {
          "event-organiser_is-organiser": "no",
          "event-details_event-name": "",
        },
      };
      // A hidden field is not mounted, so validateField finds no error on it.
      mockForm.validateField.mockImplementation(async (id: string) =>
        id === eventName.id ? ["Enter the name"] : [],
      );
      render(
        <FormRenderer
          form={mockForm}
          formMeta={makeMeta() as any}
          stepId="event-details"
          visibleSteps={[makeStep("event-details", [eventName, numPatrons])]}
          repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
          submissionState={mockSubmissionState as any}
        />,
      );

      await user.click(screen.getByRole("button", { name: /continue/i }));

      expect(validationErrorEvents()).toEqual([
        [
          "form-validation-error",
          {
            form: "test-form",
            category: expect.any(String),
            step: "event-details",
            errorCount: 1,
            fieldErrors: "event-name:required",
          },
        ],
      ]);
    });

    describe("from the submit step", () => {
      // The declaration step of the temporary restaurant permit.
      const confirmation = (fieldId: string, behaviours: unknown[] = []) => ({
        ...makePlainField(`declaration_${fieldId}`, fieldId, "declaration"),
        htmlType: "checkbox" as const,
        options: [{ label: fieldId, value: "yes" }],
        validations: { required: { value: true, error: `Tick ${fieldId}` } },
        behaviours,
      });
      const declarationConfirmed = confirmation("declaration-confirmed");
      const regulations = confirmation("regulations-acknowledged");
      const overtime = confirmation(
        "overtime-costs-acknowledged",
        organisersOnly,
      );

      // A non-organiser who ticked both boxes. The overtime box is hidden, so
      // it is empty.
      const nonOrganiser = {
        "event-organiser_is-organiser": "no",
        [declarationConfirmed.id]: ["yes"],
        [regulations.id]: ["yes"],
        [overtime.id]: [],
      };

      function renderDeclaration() {
        render(
          <FormRenderer
            form={mockForm}
            formMeta={makeMeta() as any}
            stepId="declaration"
            visibleSteps={[
              makeStep("declaration", [
                declarationConfirmed,
                regulations,
                overtime,
              ]),
            ]}
            repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
            submissionState={mockSubmissionState as any}
          />,
        );
      }

      // The real form.handleSubmit validates the fields, and runs onSubmit
      // when they pass. So the state that Submit reads exists only after it.
      // isSubmitted is true only when the attempt reached the API. In
      // form-core 1.33.0, isSubmitSuccessful is reset and set at the same
      // points, so it has the same value when handleSubmit returns.
      const nextSubmitLeaves = (state: { isSubmitted: boolean } & object) =>
        mockForm.handleSubmit.mockImplementationOnce(async () => {
          mockForm.state = {
            isSubmitting: false,
            isSubmitSuccessful: state.isSubmitted,
            ...state,
          };
        });

      // Field meta as TanStack Form keeps it: errors lists each errorMap entry.
      const meta = (errorMap: Record<string, string | string[]>) => ({
        errorMap,
        errors: Object.values(errorMap).flat(),
      });

      const submit = () =>
        userEvent
          .setup()
          .click(screen.getByRole("button", { name: /submit/i }));

      it("names only the fields that failed on screen when the browser stops Submit", async () => {
        // The reviewer's case: declaration ticked, regulations not ticked.
        nextSubmitLeaves({
          isSubmitted: false,
          isValid: false,
          values: { ...nonOrganiser, [regulations.id]: [] },
          fieldMeta: {
            [declarationConfirmed.id]: meta({}),
            [regulations.id]: meta({ onDynamic: ["Tick it"] }),
          },
        });
        renderDeclaration();

        await submit();

        expect(validationErrorEvents()).toEqual([
          [
            "form-validation-error",
            {
              form: "test-form",
              category: expect.any(String),
              step: "declaration",
              errorCount: 1,
              fieldErrors: "regulations-acknowledged:required",
            },
          ],
        ]);
        expect(mockCompleteAndContinue).not.toHaveBeenCalled();
      });

      it("sends nothing when the submit step has no errors", async () => {
        nextSubmitLeaves({
          isSubmitted: true,
          isValid: true,
          values: nonOrganiser,
          fieldMeta: {
            [declarationConfirmed.id]: meta({}),
            [regulations.id]: meta({}),
          },
        });
        renderDeclaration();

        await submit();

        expect(validationErrorEvents()).toEqual([]);
        expect(mockCompleteAndContinue).toHaveBeenCalledWith("declaration");
      });

      it("sends nothing when only another step's fields have errors", async () => {
        // isValid alone would send an event. The codes of all the step's
        // fields would name the hidden overtime box.
        nextSubmitLeaves({
          isSubmitted: false,
          isValid: false,
          values: nonOrganiser,
          fieldMeta: {
            [declarationConfirmed.id]: meta({}),
            [regulations.id]: meta({}),
            "applicant-details_email": meta({ onDynamic: ["Enter an email"] }),
          },
        });
        renderDeclaration();

        await submit();

        expect(validationErrorEvents()).toEqual([]);
        expect(mockCompleteAndContinue).not.toHaveBeenCalled();
      });

      it("sends nothing when the attempt reached the API, even if a box changed while the request was pending", async () => {
        nextSubmitLeaves({
          isSubmitted: true,
          isValid: false,
          values: { ...nonOrganiser, [regulations.id]: [] },
          fieldMeta: {
            [declarationConfirmed.id]: meta({}),
            [regulations.id]: meta({ onDynamic: ["Tick it"] }),
          },
        });
        renderDeclaration();

        await submit();

        expect(validationErrorEvents()).toEqual([]);
      });

      it("sends nothing for an error that the API put on the step after a 422", async () => {
        // onSubmit puts the API's message on the field (#2573). While it
        // stays, the browser stops each new attempt, but the message breaks
        // no client rule, and form-submit-error reports the 422.
        nextSubmitLeaves({
          isSubmitted: false,
          isValid: false,
          values: nonOrganiser,
          fieldMeta: {
            [declarationConfirmed.id]: meta({}),
            [regulations.id]: meta({ onServer: "Tick it" }),
          },
        });
        renderDeclaration();

        await submit();

        expect(validationErrorEvents()).toEqual([]);
        expect(mockCompleteAndContinue).not.toHaveBeenCalled();
      });

      it("reports an attempt that the browser stops after one that reached the API", async () => {
        // Attempt 1 reaches the API, which refuses the regulations box (422).
        nextSubmitLeaves({
          isSubmitted: true,
          isValid: false,
          values: nonOrganiser,
          fieldMeta: {
            [declarationConfirmed.id]: meta({}),
            [regulations.id]: meta({ onServer: "Tick it" }),
          },
        });
        // Attempt 2: the applicant removed the declaration tick, so the
        // browser stops it. isSubmitted resets for each attempt.
        nextSubmitLeaves({
          isSubmitted: false,
          isValid: false,
          values: { ...nonOrganiser, [declarationConfirmed.id]: [] },
          fieldMeta: {
            [declarationConfirmed.id]: meta({ onDynamic: ["Tick it"] }),
            [regulations.id]: meta({ onServer: "Tick it" }),
          },
        });
        renderDeclaration();

        await submit();
        expect(validationErrorEvents()).toEqual([]);

        await submit();
        expect(validationErrorEvents()).toEqual([
          [
            "form-validation-error",
            expect.objectContaining({
              step: "declaration",
              errorCount: 1,
              fieldErrors: "declaration-confirmed:required",
            }),
          ],
        ]);
      });
    });
  });

  it("clicking Continue with validation errors does NOT call completeAndContinue", async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, "scrollTo", {
      value: vi.fn(),
      writable: true,
    });
    const field = makePlainField("step-1_name", "name", "step-1");
    const step = makeStep("step-1", [field]);
    mockForm.validateField.mockResolvedValue(["This field is required"]);
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(mockCompleteAndContinue).not.toHaveBeenCalled();
  });

  it("clicking Continue on a repeatable step with addAnother=yes calls addRepeatableStep", async () => {
    const user = userEvent.setup();
    const { addRepeatableStep } = vi.mocked(formsLibMock);
    (addRepeatableStep as Mock).mockReturnValue([]);
    const repeatableBehaviour = { type: "repeatable", min: 1, max: 3 };
    const step = makeStep("step-1", [], [repeatableBehaviour]);
    mockForm.validateField.mockResolvedValue([]);
    mockForm.getFieldValue.mockReturnValue("yes");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(addRepeatableStep).toHaveBeenCalled();
    expect(mockCompleteAndContinue).toHaveBeenCalledWith("step-1", []);
  });

  it("clicking Continue on a repeatable step with addAnother=no calls removeRepeatableStep", async () => {
    const user = userEvent.setup();
    const { removeRepeatableStep } = vi.mocked(formsLibMock);
    (removeRepeatableStep as Mock).mockReturnValue([]);
    const repeatableBehaviour = { type: "repeatable", min: 1, max: 3 };
    const step = makeStep("step-1", [], [repeatableBehaviour]);
    mockForm.validateField.mockResolvedValue([]);
    mockForm.getFieldValue.mockReturnValue("no");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));
    expect(removeRepeatableStep).toHaveBeenCalled();
    expect(mockCompleteAndContinue).toHaveBeenCalledWith("step-1", []);
  });

  it("purges removed instances' field values from the form store on 'No' (#432)", async () => {
    const user = userEvent.setup();
    const { removeRepeatableStep } = vi.mocked(formsLibMock);
    const repeatableBehaviour = { type: "repeatable", min: 1, max: 3 };
    const baseStep = makeStep("step-1", [], [repeatableBehaviour]);
    const removedField = makePlainField("step-1~1_name", "name", "step-1~1");
    const removedStep = makeStep(
      "step-1~1",
      [removedField],
      [repeatableBehaviour],
    );
    // removeRepeatableStep prunes ~1, returning only the surviving base step.
    (removeRepeatableStep as Mock).mockReturnValue([baseStep]);
    mockForm.validateField.mockResolvedValue([]);
    mockForm.getFieldValue.mockReturnValue("no");

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[baseStep, removedStep]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));

    // The declined instance's field is deleted so it is not re-persisted and
    // resurrected on refresh.
    expect(mockForm.deleteField).toHaveBeenCalledWith("step-1~1_name");
  });

  it("forgets removed instances' completion on 'No', so a re-added one is not treated as done (#2812)", async () => {
    // Instance ids are reused by count: a later "Yes" re-creates step-1~1.
    // A stale completion record would let a return-from-Change skip it.
    const user = userEvent.setup();
    const { removeRepeatableStep } = vi.mocked(formsLibMock);
    const repeatableBehaviour = { type: "repeatable", min: 1, max: 3 };
    const baseStep = makeStep("step-1", [], [repeatableBehaviour]);
    const removedStep = makeStep("step-1~1", [], [repeatableBehaviour]);
    (removeRepeatableStep as Mock).mockReturnValue([baseStep]);
    mockForm.getFieldValue.mockReturnValue("no");
    sessionStorage.setItem(
      "completedSteps_test-form",
      JSON.stringify(["step-1", "step-1~1"]),
    );

    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[baseStep, removedStep]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    await user.click(screen.getByRole("button", { name: /continue/i }));

    expect(
      JSON.parse(sessionStorage.getItem("completedSteps_test-form") ?? "[]"),
    ).toEqual(["step-1"]);
  });

  it("renders step description when present", () => {
    const step = { ...makeStep("step-1"), description: "Fill in your details" };
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.getByText("Fill in your details")).toBeInTheDocument();
  });

  it("useEffect: assigns repeatableStepValues to stepData when settings are present", async () => {
    const { getRepeatStepCount } = vi.mocked(formsLibMock);
    (getRepeatStepCount as Mock).mockReturnValue(0);

    // Start stepData EMPTY so the assertion can only pass if the useEffect
    // actually populates it. A pre-populated `{ "step-1": {} }` would make
    // the toBeDefined assertion tautologically true regardless of whether
    // the effect ran.
    const stepData: Record<string, Record<string, string>> = {};
    const repeatableSettings = {
      "step-1": {
        minRepeats: 1,
        maxRepeats: 3,
        orderedStepIds: ["step-1"],
        stepData,
        sharedData: { field: undefined },
      },
    };

    mockUseStore.mockImplementation(
      (_store: unknown, selector: (state: any) => any) => {
        if (!selector) return {};
        try {
          return selector({
            values: { "step-1_field": "hello" },
            fieldMeta: {},
          });
        } catch {
          return {};
        }
      },
    );

    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={{ current: repeatableSettings } as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    expect(stepData["step-1"]).toEqual({ "step-1_field": "hello" });
  });

  // #801: distinguish repeatable-step instances beyond the first.
  it("repeat instance marker: a non-repeat step renders the plain title with no caption", () => {
    const { getInstanceMarker } = vi.mocked(formsLibMock);
    (getInstanceMarker as Mock).mockReturnValue(undefined);
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const heading = screen.getByRole("heading", { name: /Step step-1/ });
    expect(heading).toHaveTextContent("Step step-1");
    expect(heading.textContent).not.toContain("—");
    expect(
      screen.queryByTestId("repeat-instance-marker"),
    ).not.toBeInTheDocument();
  });

  it("repeat instance marker: an auto-numbered instance suffixes the title with ' — N' and renders no caption", () => {
    const { getInstanceMarker } = vi.mocked(formsLibMock);
    (getInstanceMarker as Mock).mockReturnValue({
      text: "2",
      hasLabel: false,
    });
    const repeatableBehaviour = { type: "repeatable", min: 1 };
    const step = makeStep("step-1~1", [], [repeatableBehaviour]);
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1~1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const heading = screen.getByRole("heading", { name: /Step step-1~1/ });
    expect(heading).toHaveTextContent("Step step-1~1 — 2");
    expect(
      screen.queryByTestId("repeat-instance-marker"),
    ).not.toBeInTheDocument();
  });

  it("shows the draft banner on a normal step when isDraft is true", () => {
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
        isDraft
      />,
    );
    const banner = screen.getByTestId("draft-banner");
    expect(banner).toBeInTheDocument();
    expect(banner).toHaveTextContent(
      /unpublished draft and cannot be submitted/i,
    );
  });

  it("does NOT show the draft banner when isDraft is omitted (incl. preview mode)", () => {
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    expect(screen.queryByTestId("draft-banner")).not.toBeInTheDocument();
  });

  it("disables and relabels the submit button on the declaration step in draft, and shows the hint", () => {
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
        isDraft
      />,
    );
    const submit = screen.getByRole("button", { name: /submit \(draft\)/i });
    expect(submit).toBeDisabled();
    expect(screen.getByTestId("draft-submit-hint")).toBeInTheDocument();
  });

  it("keeps the submit button enabled and labelled 'Submit' on the declaration step without draft (e.g. preview)", () => {
    const step = makeStep("declaration");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="declaration"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const submit = screen.getByRole("button", { name: /submit/i });
    expect(submit).toBeEnabled();
    expect(submit).toHaveTextContent("Submit");
    expect(screen.queryByTestId("draft-submit-hint")).not.toBeInTheDocument();
  });

  it("does NOT show the draft banner on the submission-confirmation step even when isDraft is true", () => {
    const step = makeStep("submission-confirmation");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
        isDraft
      />,
    );
    expect(screen.queryByTestId("draft-banner")).not.toBeInTheDocument();
  });

  it("repeat instance marker: a labelled instance renders the caption inside the h1 (GOV.UK pattern)", () => {
    const { getInstanceMarker } = vi.mocked(formsLibMock);
    (getInstanceMarker as Mock).mockReturnValue({
      text: "Dependent 2",
      hasLabel: true,
    });
    const repeatableBehaviour = {
      type: "repeatable",
      min: 1,
      instanceLabel: "Dependent",
    };
    const step = makeStep("step-1~1", [], [repeatableBehaviour]);
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1~1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );
    const caption = screen.getByTestId("repeat-instance-marker");
    expect(caption).toHaveTextContent("Dependent 2");
    // The caption lives INSIDE the h1 so the accessible name distinguishes
    // instances for screen-reader heading navigation ("Dependent 2 Step …"),
    // matching the GOV.UK caption-in-heading pattern.
    const heading = screen.getByRole("heading", {
      // jsdom computes the name without the space the span's `block` class
      // produces in real browsers — match with or without it.
      name: /Dependent 2 ?Step step-1~1/,
    });
    expect(heading).toContainElement(caption);
    // No em-dash suffix in the labelled case — the caption carries the marker.
    expect(heading.textContent).not.toContain("—");
  });
});

describe("FormRenderer — conditional confirmation markdown (#2068)", () => {
  const confirmationStep = () => ({
    ...makeStep("submission-confirmation"),
    markdownContent: "Lead.\n\n{inspection}",
    conditionalMarkdown: [
      {
        token: "inspection",
        default: "An officer may arrange an inspection.",
        variants: [
          {
            targetStepId: "food-safety",
            targetFieldId: "has-food-licence",
            operator: "equal" as const,
            value: "no",
            content: "An officer will inspect your set-up.",
          },
        ],
      },
    ],
  });

  const renderConfirmation = (submissionState: Record<string, unknown>) => {
    const step = confirmationStep();
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta({ steps: [step] }) as any}
        stepId="submission-confirmation"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={submissionState as any}
      />,
    );
    return screen.getByTestId("confirmation-markdown");
  };

  it("renders the branch resolved at submit", () => {
    const node = renderConfirmation({
      ...mockSubmissionState,
      resolvedMarkdown: "Lead.\n\nAn officer will inspect your set-up.",
    });
    expect(node).toHaveTextContent("An officer will inspect your set-up.");
  });

  it("falls back to the default passage rather than a literal token", () => {
    // A state persisted before this shipped, or an error path that commits no
    // resolution. Rendering `{inspection}` at a citizen would be the failure.
    const node = renderConfirmation(mockSubmissionState);
    expect(node).toHaveTextContent("An officer may arrange an inspection.");
    expect(node).not.toHaveTextContent("{inspection}");
  });
});

// Funnel-emission guard (#2682). Two live forms recorded a Start but zero
// step-views, so their funnels were empty and nobody knew until a dashboard was
// read. The per-step funnel is driven entirely by a `form-step-view` event that
// carries the step's id in its `step` property (see form-renderer.tsx). If that
// event stops firing, or stops carrying the real stepId, every numbered step
// silently drops to zero. These tests fail loudly if that regresses, for any
// form — so it's caught by the suite rather than by someone reading analytics.
describe("form-step-view funnel emission (#2682)", () => {
  it("emits form-step-view carrying the mounted step's stepId (not a positional label)", () => {
    render(
      <FormRenderer
        form={mockForm}
        formMeta={
          makeMeta({ formId: "request-an-environmental-health-officer" }) as any
        }
        stepId="operating-restaurant"
        visibleSteps={[
          makeStep("operating-restaurant"),
          makeStep("applicant-details"),
        ]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    // The `step` property MUST be the recipe stepId — the dashboard funnel
    // matches these values against the live recipe's step ids.
    expect(mockTrackEvent).toHaveBeenCalledWith(
      "form-step-view",
      expect.objectContaining({
        form: "request-an-environmental-health-officer",
        step: "operating-restaurant",
      }),
    );
  });

  it("keys the event to the current step so each step in the funnel is recorded", () => {
    // currentIndex drives which visible step is active; a later step must emit
    // its own stepId, not the first step's.
    mockUseStepGuard.mockReturnValue({
      navigateToStep: mockNavigateToStep,
      completeAndContinue: mockCompleteAndContinue,
      currentIndex: 1,
    });

    render(
      <FormRenderer
        form={mockForm}
        formMeta={
          makeMeta({ formId: "apply-for-temporary-restaurant-permit" }) as any
        }
        stepId="food-safety"
        visibleSteps={[makeStep("documents"), makeStep("food-safety")]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        submissionState={mockSubmissionState as any}
      />,
    );

    const stepViews = mockTrackEvent.mock.calls.filter(
      ([event]) => event === "form-step-view",
    );
    expect(stepViews).toHaveLength(1);
    expect(stepViews[0][1]).toMatchObject({
      form: "apply-for-temporary-restaurant-permit",
      step: "food-safety",
    });
  });
});

describe("FormRenderer — returning from a Change (#2812)", () => {
  function renderAt(returnToReview?: boolean) {
    const step = makeStep("step-1");
    render(
      <FormRenderer
        form={mockForm}
        formMeta={makeMeta() as any}
        stepId="step-1"
        visibleSteps={[step]}
        repeatableStepSettingsRef={mockRepeatableStepSettingsRef as any}
        returnToReview={returnToReview}
      />,
    );
    return mockUseStepGuard.mock.calls.at(-1)?.[0];
  }

  it("forwards returnToReview to the step guard", () => {
    expect(renderAt(true).returnToReview).toBe(true);
    expect(renderAt(undefined).returnToReview).toBeFalsy();
  });

  it("judges a step with stepPassesValidation against the live form", () => {
    // The visibility and repeatable rules are tested against the real
    // library in validation-builder.spec.ts; here, only the wiring.
    const { stepPassesValidation } = vi.mocked(formsLibMock);
    stepPassesValidation.mockReturnValue(false);
    const target = makeStep("s2");

    expect(renderAt(true).isStepValid(target)).toBe(false);
    expect(stepPassesValidation).toHaveBeenCalledWith(target, mockForm, []);
  });
});
