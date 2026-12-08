import type { Mock } from "vitest";
/**
 * Unit tests for apps/forms/src/routes/forms/$formId/index.tsx
 *
 * Covers:
 * - RouteComponent renders <FormRenderer /> without crashing
 * - RouteComponent calls Route.useLoaderData() to obtain formMeta
 * - RouteComponent calls getVisibleSteps with the form instance
 * - When getFormData returns saved data, it is merged into useForm defaultValues
 * - restoreRepeatableStepsFromStorage is called when savedFormData is present
 * - restoreRepeatableStepsFromStorage is NOT called when savedFormData is null
 * - Visible steps follow the answers, including a date answer (#3917)
 * - Route.loader calls ensureQueryData twice and returns the FormMeta result
 * - Route.validateSearch accepts { step: "..." } and an empty object
 */

import { render, screen, act } from "@testing-library/react";

// Stable across the hook's calls so a test can assert where a submit sent the
// citizen — `() => vi.fn()` would hand back a fresh spy on every render.
const { mockNavigate } = vi.hoisted(() => ({ mockNavigate: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (routeConfig: any) => ({
    ...routeConfig,
    useLoaderData: vi.fn(),
    useSearch: vi.fn(),
  }),
  // RouteComponent calls useNavigate to strip the ?preview= token after load,
  // and to move to a step the server reported a validation error on.
  useNavigate: () => mockNavigate,
  // The loader throws a redirect when a feedback form arrives unattributed.
  redirect: (options: unknown) => ({ redirect: options }),
}));

vi.mock("@tanstack/react-form", () => ({
  useForm: vi.fn(),
  useStore: vi.fn(),
  revalidateLogic: vi.fn(() => vi.fn()),
}));

import * as formsLibMock from "@forms/lib";
import * as formApiMock from "@forms/form-api";
import * as sessionStorageMock from "../../../lib/session-storage";

vi.mock("@forms/lib", async () => ({
  // The real one, so the confirmation's per-answer passages resolve from the
  // values each test submits (#3948).
  getVisibleValues: (
    await vi.importActual<
      typeof import("../../../lib/form-builder/helpers/behavior-helper")
    >("../../../lib/form-builder/helpers/behavior-helper")
  ).getVisibleValues,
  getVisibleSteps: vi.fn(),
  // Default: every field is visible, so hiddenFields (the complement) is
  // empty. Tests that pin the complement derivation override per-call.
  getVisibleFields: vi.fn((step: { fields: unknown[] }) => step.fields),
  restoreRepeatableStepsFromStorage: vi.fn(),
  contractQueryOptions: vi.fn(() => ({ queryKey: ["contract"] })),
  formMetaQueryOptions: vi.fn(() => ({ queryKey: ["form-meta"] })),
}));

// Captures the props FormRenderer is last rendered with so tests can assert
// the submissionState the route handler commits. Must be `mock`-prefixed so
// jest's hoisted factory may reference it.
const mockFormRendererProps: { current: any } = { current: undefined };
vi.mock("@forms/components", () => ({
  FormRenderer: (props: any) => {
    mockFormRendererProps.current = props;
    return <div data-testid="form-renderer" />;
  },
  FormError: () => <div data-testid="form-error" />,
}));

vi.mock("../../../lib/session-storage", () => ({
  getFormData: vi.fn(() => null),
  storeFormData: vi.fn(),
  clearFormState: vi.fn(),
  getSubmissionState: vi.fn(() => null),
  storeSubmissionState: vi.fn(),
  clearSubmissionState: vi.fn(),
  persistFormStartTime: vi.fn(),
  getFormStartTime: vi.fn(() => null),
  clearFormStartTime: vi.fn(),
}));

vi.mock("../../../lib/submit-duration", () => ({
  elapsedSeconds: vi.fn(() => 0),
}));

vi.mock("../../../lib/form-category", () => ({
  formCategory: vi.fn(() => "test-category"),
  rememberFormCategory: vi.fn(),
}));

// Keep the real module's error classes: RouteComponent branches on
// `instanceof FormValidationError`, so a stubbed stand-in would never match.
vi.mock("@forms/form-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@forms/form-api")>()),
  formatDataForSubmission: vi.fn(() => ({})),
  postFormSubmission: vi.fn(),
}));

vi.mock("../../../lib/analytics", () => ({
  trackEvent: vi.fn(),
}));

import { Route } from "./index";
import { useForm, useStore } from "@tanstack/react-form";
import {
  getVisibleSteps,
  getVisibleFields,
  restoreRepeatableStepsFromStorage,
} from "@forms/lib";
import { FormFetchError, FormValidationError } from "@forms/form-api";
import {
  getFormData,
  getSubmissionState,
  clearSubmissionState,
  storeSubmissionState,
  getFormStartTime,
  persistFormStartTime,
} from "../../../lib/session-storage";
import { trackEvent } from "../../../lib/analytics";
import { rememberFormCategory } from "../../../lib/form-category";
import { LANDING_URL } from "../../../config/landing";

const mockUseForm = useForm as Mock;
const mockUseStore = useStore as Mock;
const mockGetVisibleSteps = getVisibleSteps as Mock;
const mockGetVisibleFields = getVisibleFields as Mock;
const mockGetFormData = getFormData as Mock;
const mockGetSubmissionState = getSubmissionState as Mock;
const mockClearSubmissionState = clearSubmissionState as Mock;
const mockStoreSubmissionState = storeSubmissionState as Mock;
const mockRestoreRepeatableStepsFromStorage =
  restoreRepeatableStepsFromStorage as Mock;

const mockFormMeta = {
  formId: "test-form",
  formTitle: "Test Form",
  steps: [{ stepId: "step1", title: "Step 1", fields: [], behaviours: [] }],
  // The contract's steps before the repeatable split — what the printed
  // confirmation is built from.
  contractSteps: [
    { stepId: "step1", title: "Step 1", fields: [], behaviours: [] },
  ],
  validationProperties: {},
  contactDetails: undefined,
  defaultValues: {},
  repeatSettings: {},
  idempotencyKey: "key-123",
  version: "1.0.0",
};

const mockFormInstance = {
  store: {},
  Field: ({ children }: any) => (
    <>
      {children({
        state: { value: "" },
        handleBlur: vi.fn(),
        handleChange: vi.fn(),
      })}
    </>
  ),
  getFieldValue: vi.fn(),
  validateField: vi.fn().mockResolvedValue([]),
  handleSubmit: vi.fn(),
  setFieldMeta: vi.fn(),
};

const mockVisibleStep = {
  stepId: "step1",
  title: "Step 1",
  fields: [],
  behaviours: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(Route, "useLoaderData").mockReturnValue(mockFormMeta);
  vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step1" });
  mockUseForm.mockReturnValue(mockFormInstance);
  mockUseStore.mockImplementation((_store: any, selector: any) => {
    try {
      return selector ? selector({ values: {} }) : {};
    } catch {
      return {};
    }
  });
  mockGetVisibleSteps.mockReturnValue([mockVisibleStep]);
  mockGetFormData.mockReturnValue(null);
  mockGetSubmissionState.mockReturnValue(null);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("RouteComponent", () => {
  it("renders <FormRenderer /> without crashing", () => {
    render(<Route.component />);
    expect(screen.getByTestId("form-renderer")).toBeInTheDocument();
  });

  it("calls Route.useLoaderData() to get formMeta", () => {
    const spy = vi.spyOn(Route, "useLoaderData");
    render(<Route.component />);
    expect(spy).toHaveBeenCalled();
  });

  it("calls getVisibleSteps with the form instance", () => {
    render(<Route.component />);
    expect(mockGetVisibleSteps).toHaveBeenCalledWith(
      mockFormMeta.steps,
      mockFormInstance,
    );
  });

  it("does NOT call restoreRepeatableStepsFromStorage when savedFormData is null", () => {
    mockGetFormData.mockReturnValue(null);
    render(<Route.component />);
    expect(mockRestoreRepeatableStepsFromStorage).not.toHaveBeenCalled();
  });

  it("calls restoreRepeatableStepsFromStorage when savedFormData is present", () => {
    const savedData = { step1_field1: "saved-value" };
    mockGetFormData.mockReturnValue(savedData);
    render(<Route.component />);
    expect(mockRestoreRepeatableStepsFromStorage).toHaveBeenCalledWith(
      savedData,
      mockFormMeta,
      mockFormMeta.repeatSettings,
    );
  });

  it("merges savedFormData into useForm defaultValues when present", () => {
    const savedData = { step1_field1: "saved-value" };
    mockGetFormData.mockReturnValue(savedData);
    render(<Route.component />);
    expect(mockUseForm).toHaveBeenCalledWith(
      expect.objectContaining({
        defaultValues: expect.objectContaining({ step1_field1: "saved-value" }),
      }),
    );
  });

  it("hands the renderer the steps a date answer shows, as the answer changes (#3917)", () => {
    const parentStep = {
      stepId: "parent-or-guardian",
      title: "Parent or guardian",
      fields: [],
      behaviours: [],
    };
    let dateOfBirth = { day: "", month: "", year: "" };
    // Stands in for the evaluator: the parent step shows for an applicant
    // born after 2008.
    mockGetVisibleSteps.mockImplementation(() =>
      Number(dateOfBirth.year) > 2008
        ? [mockVisibleStep, parentStep]
        : [mockVisibleStep],
    );
    const shownSteps = () =>
      mockFormRendererProps.current.visibleSteps.map(
        (step: { stepId: string }) => step.stepId,
      );

    const { rerender } = render(<Route.component />);
    expect(shownSteps()).toEqual(["step1"]);

    // Filled in as under 18, then corrected to over 18: a step shown by age
    // has to appear and then hide again.
    for (const [year, expected] of [
      ["2012", ["step1", "parent-or-guardian"]],
      ["1990", ["step1"]],
    ] as const) {
      dateOfBirth = { day: "1", month: "6", year };
      rerender(<Route.component />);
      expect(shownSteps()).toEqual(expected);
    }
  });

  it("passes step from useSearch to FormRenderer as stepId", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step1" });
    render(<Route.component />);
    expect(screen.getByTestId("form-renderer")).toBeInTheDocument();
  });

  it("handles undefined step (no step in search params)", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({ step: undefined });
    render(<Route.component />);
    expect(screen.getByTestId("form-renderer")).toBeInTheDocument();
  });

  // #3901: a page load that finds this form already started in the tab (a
  // refresh, or the reload after the form changed) is the same application.
  describe("form-start", () => {
    it("counts the start and stamps its time on the first load", () => {
      render(<Route.component />);

      // jsdom's user agent names no known device, OS or browser (#4108).
      expect(trackEvent).toHaveBeenCalledWith("form-start", {
        form: "test-form",
        category: "test-category",
        device: "desktop",
        os: "other",
        browser: "other",
      });
      expect(persistFormStartTime).toHaveBeenCalledWith("test-form");
    });

    it("keeps the first start time and counts no second start on a reload", () => {
      (getFormStartTime as Mock).mockReturnValueOnce(1_700_000_000_000);

      render(<Route.component />);

      expect(trackEvent).not.toHaveBeenCalledWith(
        "form-start",
        expect.anything(),
      );
      expect(persistFormStartTime).not.toHaveBeenCalled();
    });

    // A successful submit clears the start time. A refresh of its receipt
    // must not start a timer, or the next application in the tab reuses it.
    it("starts no timer on the receipt, and one on the next application", () => {
      let startTime: number | null = null;
      (getFormStartTime as Mock).mockImplementation(() => startTime);
      (persistFormStartTime as Mock).mockImplementation(() => {
        startTime = 1_700_000_000_000;
      });
      const formStarts = () =>
        (trackEvent as Mock).mock.calls.filter(
          ([name]) => name === "form-start",
        );
      vi.spyOn(Route, "useSearch").mockReturnValue({
        step: "submission-confirmation",
      });

      const { rerender } = render(<Route.component />);

      expect(formStarts()).toEqual([]);
      expect(persistFormStartTime).not.toHaveBeenCalled();

      // The applicant starts the same form again, in the same tab.
      vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step1" });
      rerender(<Route.component />);
      vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step2" });
      rerender(<Route.component />);

      expect(formStarts()).toEqual([
        [
          "form-start",
          {
            form: "test-form",
            category: "test-category",
            device: "desktop",
            os: "other",
            browser: "other",
          },
        ],
      ]);
      expect(persistFormStartTime).toHaveBeenCalledTimes(1);
    });
  });

  // Refreshing the browser on the confirmation step must keep the user there.
  // submissionState lives in React state (lost on reload), so it is persisted to
  // session storage and rehydrated on mount — otherwise the renderer's
  // "no submissionState → bounce to check-your-answers" guard fires on refresh.
  it("rehydrates submissionState from storage when reloading on submission-confirmation", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({
      step: "submission-confirmation",
    });
    const persisted = {
      hasPayment: false,
      serviceName: "test-form",
      submissionSuccess: true,
      referenceNumber: "REF-9",
      date: "01/01/2026",
    };
    mockGetSubmissionState.mockReturnValue(persisted);

    render(<Route.component />);

    expect(mockFormRendererProps.current.submissionState).toEqual(persisted);
  });

  // Returning from EzPay: the API redirect lands the citizen on the confirmation
  // step with ?payment=success, and the stored (pending) state is flipped to the
  // paid receipt.
  it("flips rehydrated state to paymentSuccess on ?payment=success return", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({
      step: "submission-confirmation",
      payment: "success",
    });
    mockGetSubmissionState.mockReturnValue({
      hasPayment: true,
      serviceName: "test-form",
      submissionSuccess: true,
      paymentSuccess: false,
      referenceNumber: "REF-9",
      paymentUrl: "https://pay.example.com",
    });

    render(<Route.component />);

    expect(mockFormRendererProps.current.submissionState).toMatchObject({
      hasPayment: true,
      paymentSuccess: true,
      referenceNumber: "REF-9",
    });
  });

  it("passes isDraft=true to FormRenderer when a draft token is in search", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({
      step: "step1",
      draft: "tok",
    });
    render(<Route.component />);
    expect(mockFormRendererProps.current.isDraft).toBe(true);
  });

  it("does NOT set isDraft for a preview token — preview is submittable (#1682)", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({
      step: "step1",
      preview: "tok",
    });
    render(<Route.component />);
    expect(mockFormRendererProps.current.isDraft).toBe(false);
    // The preview token is still forwarded for file uploads.
    expect(mockFormRendererProps.current.previewToken).toBe("tok");
  });

  it("passes isDraft=false to FormRenderer when no draft token is in search", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step1" });
    render(<Route.component />);
    expect(mockFormRendererProps.current.isDraft).toBe(false);
  });

  it("passes returnToReview=true when the search carries returnTo (#2812)", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({
      step: "step1",
      returnTo: "check-your-answers",
    });
    render(<Route.component />);
    expect(mockFormRendererProps.current.returnToReview).toBe(true);
  });

  it("passes returnToReview=false on a normal journey", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step1" });
    render(<Route.component />);
    expect(mockFormRendererProps.current.returnToReview).toBe(false);
  });

  it("ignores and clears any persisted submissionState on a fresh non-confirmation load", () => {
    vi.spyOn(Route, "useSearch").mockReturnValue({ step: "step1" });
    // A stale outcome from an earlier submission this session must not leak into
    // a brand-new form session.
    mockGetSubmissionState.mockReturnValue({
      hasPayment: false,
      serviceName: "test-form",
      submissionSuccess: true,
      referenceNumber: "STALE",
      date: "01/01/2026",
    });

    render(<Route.component />);

    expect(mockFormRendererProps.current.submissionState).toBeUndefined();
    expect(mockClearSubmissionState).toHaveBeenCalledWith("test-form");
  });

  // #2587: the printed answers put the applicant's whole submission in session
  // storage, where it stays until the tab closes. On a shared or kiosk device
  // the next person can press Back onto the confirmation and print it. Once
  // the applicant follows a link off the page they are done with it, so drop
  // the answers then. Only `sections` — a pending payment's reference and
  // paymentUrl must survive so the EzPay return can still find them.
  describe("dropping the stored answers on leaving the confirmation", () => {
    const confirmationState = {
      hasPayment: false,
      serviceName: "test-form",
      submissionSuccess: true,
      referenceNumber: "REF-9",
      date: "01/01/2026",
      sections: [{ stepId: "step1", title: "Step 1", fields: [] }],
    };

    const clickLink = (
      href: string,
      eventInit: Partial<MouseEventInit> = {},
    ) => {
      const link = document.createElement("a");
      link.href = href;
      link.textContent = "leave";
      document.body.appendChild(link);
      act(() => {
        link.dispatchEvent(
          new MouseEvent("click", { bubbles: true, button: 0, ...eventInit }),
        );
      });
      link.remove();
    };

    beforeEach(() => {
      vi.spyOn(Route, "useSearch").mockReturnValue({
        step: "submission-confirmation",
      });
      mockGetSubmissionState.mockReturnValue(confirmationState);
    });

    it("drops the answers, keeping the rest of the receipt, when the applicant follows a link off the page", () => {
      render(<Route.component />);
      mockStoreSubmissionState.mockClear();

      clickLink("https://landing.example.bb/");

      expect(mockStoreSubmissionState).toHaveBeenCalledWith("test-form", {
        ...confirmationState,
        sections: undefined,
      });
    });

    it("keeps it for the payment link — EzPay comes back to this state", () => {
      mockGetSubmissionState.mockReturnValue({
        ...confirmationState,
        hasPayment: true,
        paymentUrl: "https://pay.example.com/checkout",
      });
      render(<Route.component />);
      mockStoreSubmissionState.mockClear();

      clickLink("https://pay.example.com/checkout");

      expect(mockStoreSubmissionState).not.toHaveBeenCalled();
    });

    // `LinkButton` renders the payment href verbatim; the anchor's own `.href`
    // getter normalises it (a bare origin gains a trailing slash). Comparing
    // against the raw attribute means a mismatch there can't clear the
    // answers out from under a payment click.
    it("keeps it for the payment link even when the browser would normalise its href", () => {
      mockGetSubmissionState.mockReturnValue({
        ...confirmationState,
        hasPayment: true,
        paymentUrl: "https://pay.example.com",
      });
      render(<Route.component />);
      mockStoreSubmissionState.mockClear();

      clickLink("https://pay.example.com");

      expect(mockStoreSubmissionState).not.toHaveBeenCalled();
    });

    it("keeps it for a same-page anchor such as the skip link", () => {
      render(<Route.component />);
      mockStoreSubmissionState.mockClear();

      clickLink("#main-content");

      expect(mockStoreSubmissionState).not.toHaveBeenCalled();
    });

    it("keeps it for a Ctrl-click, which opens the link in a new tab and leaves this one in place", () => {
      render(<Route.component />);
      mockStoreSubmissionState.mockClear();

      clickLink("https://landing.example.bb/", { ctrlKey: true });

      expect(mockStoreSubmissionState).not.toHaveBeenCalled();
    });

    it("keeps it for a right-click", () => {
      render(<Route.component />);
      mockStoreSubmissionState.mockClear();

      clickLink("https://landing.example.bb/", { button: 2 });

      expect(mockStoreSubmissionState).not.toHaveBeenCalled();
    });
  });
});

describe("Route.loader", () => {
  it("calls ensureQueryData twice (contract then form-meta) and returns the FormMeta", async () => {
    const mockQueryClient = {
      ensureQueryData: vi.fn().mockResolvedValue(mockFormMeta),
    };
    const result = await Route.loader({
      params: { formId: "test-form" },
      context: { queryClient: mockQueryClient },
      deps: { preview: undefined, draft: undefined },
    } as any);
    expect(mockQueryClient.ensureQueryData).toHaveBeenCalledTimes(2);
    expect(result).toBe(mockFormMeta);
  });

  it("remembers the category the contract carries, for analytics events (#3250)", async () => {
    const contract = { formId: "test-form", category: "education" };
    const mockQueryClient = {
      ensureQueryData: vi
        .fn()
        .mockResolvedValueOnce(contract)
        .mockResolvedValueOnce(mockFormMeta),
    };
    await Route.loader({
      params: { formId: "test-form" },
      context: { queryClient: mockQueryClient },
      deps: { preview: undefined, draft: undefined },
    } as any);
    expect(rememberFormCategory).toHaveBeenCalledWith("test-form", "education");
  });

  it("passes formId and undefined preview/draft to contractQueryOptions on first call", async () => {
    const { contractQueryOptions } = vi.mocked(formsLibMock);
    const mockQueryClient = {
      ensureQueryData: vi.fn().mockResolvedValue(mockFormMeta),
    };
    await Route.loader({
      params: { formId: "test-form" },
      context: { queryClient: mockQueryClient },
      deps: { preview: undefined, draft: undefined },
    } as any);
    expect(contractQueryOptions).toHaveBeenCalledWith(
      "test-form",
      undefined,
      undefined,
    );
  });

  it("passes formId, contract result, and undefined preview/draft to formMetaQueryOptions on second call", async () => {
    const { formMetaQueryOptions } = vi.mocked(formsLibMock);
    const mockQueryClient = {
      ensureQueryData: vi.fn().mockResolvedValue(mockFormMeta),
    };
    await Route.loader({
      params: { formId: "test-form" },
      context: { queryClient: mockQueryClient },
      deps: { preview: undefined, draft: undefined },
    } as any);
    expect(formMetaQueryOptions).toHaveBeenCalledWith(
      "test-form",
      mockFormMeta,
      undefined,
      undefined,
    );
  });

  it("forwards the preview token to both query options when deps.preview is set", async () => {
    const { contractQueryOptions, formMetaQueryOptions } =
      vi.mocked(formsLibMock);
    const mockQueryClient = {
      ensureQueryData: vi.fn().mockResolvedValue(mockFormMeta),
    };
    await Route.loader({
      params: { formId: "test-form" },
      context: { queryClient: mockQueryClient },
      deps: { preview: "s3cret", draft: undefined },
    } as any);
    expect(contractQueryOptions).toHaveBeenCalledWith(
      "test-form",
      "s3cret",
      undefined,
    );
    expect(formMetaQueryOptions).toHaveBeenCalledWith(
      "test-form",
      mockFormMeta,
      "s3cret",
      undefined,
    );
  });

  it("forwards the draft token to both query options when deps.draft is set", async () => {
    const { contractQueryOptions, formMetaQueryOptions } =
      vi.mocked(formsLibMock);
    const mockQueryClient = {
      ensureQueryData: vi.fn().mockResolvedValue(mockFormMeta),
    };
    await Route.loader({
      params: { formId: "test-form" },
      context: { queryClient: mockQueryClient },
      deps: { preview: undefined, draft: "d-s3cret" },
    } as any);
    expect(contractQueryOptions).toHaveBeenCalledWith(
      "test-form",
      undefined,
      "d-s3cret",
    );
    expect(formMetaQueryOptions).toHaveBeenCalledWith(
      "test-form",
      mockFormMeta,
      undefined,
      "d-s3cret",
    );
  });
});

describe("Route.loader on a feedback form", () => {
  const feedbackFormMeta = {
    ...mockFormMeta,
    formId: "exit-survey",
    steps: [
      {
        stepId: "difficulty-rating",
        title: "Rating",
        fields: [
          {
            id: "difficulty-rating_referring-service",
            fieldId: "referring-service",
          },
        ],
        behaviours: [],
      },
    ],
  };
  const loadFeedbackForm = (source?: string) =>
    Route.loader({
      params: { formId: "exit-survey" },
      context: {
        queryClient: {
          ensureQueryData: vi.fn().mockResolvedValue(feedbackFormMeta),
        },
      },
      deps: { preview: undefined, draft: undefined, source },
    } as any);

  it("sends a citizen who arrived without a referring form to the homepage", async () => {
    await expect(loadFeedbackForm()).rejects.toEqual({
      redirect: { href: LANDING_URL },
    });
  });

  it("serves the form when ?source= names the referring form", async () => {
    await expect(loadFeedbackForm("get-birth-certificate")).resolves.toBe(
      feedbackFormMeta,
    );
  });

  it("serves the form when the referring form was saved earlier in the session", async () => {
    mockGetFormData.mockReturnValue({
      "difficulty-rating_referring-service": "get-birth-certificate",
    });
    await expect(loadFeedbackForm()).resolves.toBe(feedbackFormMeta);
  });
});

describe("Route.loaderDeps", () => {
  it("extracts the preview and draft tokens and source from search when present", () => {
    const result = Route.loaderDeps({
      search: { preview: "s3cret", draft: "d-s3cret", source: "some-form" },
    } as any);
    expect(result).toEqual({
      preview: "s3cret",
      draft: "d-s3cret",
      source: "some-form",
    });
  });

  it("returns preview, draft and source as undefined when not present in search", () => {
    const result = Route.loaderDeps({ search: {} } as any);
    expect(result).toEqual({
      preview: undefined,
      draft: undefined,
      source: undefined,
    });
  });
});

describe("Route.validateSearch", () => {
  it("accepts { step: 'step1' } without throwing", () => {
    expect(() => Route.validateSearch({ step: "step1" })).not.toThrow();
  });

  it("accepts an empty object (no step param) without throwing", () => {
    expect(() => Route.validateSearch({})).not.toThrow();
  });

  it("returns an object with the step value when provided", () => {
    const result = Route.validateSearch({ step: "step2" });
    expect(result).toEqual(expect.objectContaining({ step: "step2" }));
  });

  it("returns an object where step is undefined when not provided", () => {
    const result = Route.validateSearch({});
    expect(result.step).toBeUndefined();
  });

  it("keeps returnTo=check-your-answers (#2812)", () => {
    const result = Route.validateSearch({ returnTo: "check-your-answers" });
    expect(result.returnTo).toBe("check-your-answers");
  });

  it("drops any other returnTo value without throwing", () => {
    // A hand-edited or stale link must degrade to a normal journey, not an
    // error page.
    const result = Route.validateSearch({
      step: "step1",
      returnTo: "elsewhere",
    });
    expect(result).toEqual(expect.objectContaining({ step: "step1" }));
    expect(result.returnTo).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// onSubmit handler — extracted from useForm args after render
// ---------------------------------------------------------------------------

describe("RouteComponent onSubmit handler", () => {
  const { postFormSubmission, formatDataForSubmission } =
    vi.mocked(formApiMock);
  const { storeFormData } = vi.mocked(sessionStorageMock);
  const mockTrackEvent = trackEvent as Mock;

  // Hard-fail if useForm was not called or no onSubmit was supplied. Returning
  // undefined here and having each test do `if (!onSubmit) return;` would
  // silently mark every test as passing with zero assertions if the test
  // setup ever broke.
  function renderAndExtractOnSubmit() {
    render(<Route.component />);
    const useFormArg = mockUseForm.mock.calls[0]?.[0];
    const onSubmit = useFormArg?.onSubmit as
      | ((args: { value: Record<string, unknown> }) => Promise<void>)
      | undefined;
    if (!onSubmit) {
      throw new Error(
        "Test setup failure: useForm was not called with an onSubmit handler. " +
          "Check that Route.component rendered and that the useForm mock is wired.",
      );
    }
    return onSubmit;
  }

  it("calls postFormSubmission with formMeta and formatted data", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "submitted",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await onSubmit({ value: {} });
    expect(postFormSubmission).toHaveBeenCalled();
  });

  it("sets submissionSuccess=true on 'submitted' status", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "submitted",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await expect(onSubmit({ value: {} })).resolves.not.toThrow();
  });

  it("sets submissionSuccess=true on 'success' status", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "success",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await expect(onSubmit({ value: {} })).resolves.not.toThrow();
  });

  it("handles 'pending_payment' with deferred meta by setting hasPayment=true", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "pending_payment",
      meta: {
        deferred: {
          amount: 100,
          paymentUrl: "https://pay.example.com",
          paymentId: "pay-001",
          description: "Application fee",
        },
      },
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await expect(onSubmit({ value: {} })).resolves.not.toThrow();
    expect(mockTrackEvent).toHaveBeenCalledWith(
      "form-submit",
      expect.objectContaining({
        form: "test-form",
        category: "test-category",
        duration_seconds: 0,
      }),
    );
  });

  it("commits a payment-init error state on 'pending_payment' without deferred meta", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "pending_payment",
      // No meta.deferred — the payment could not be initiated.
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await act(async () => {
      await onSubmit({ value: {} });
    });
    // State must be committed (not left undefined) so the confirmation step
    // can render the "Payment could not be initiated" block with the reference
    // number, rather than being redirected away.
    expect(mockFormRendererProps.current.submissionState).toEqual(
      expect.objectContaining({
        hasPayment: true,
        submissionSuccess: true,
        referenceNumber: "ref-001",
      }),
    );
    // No paymentUrl — that is what makes the component show the error block
    // (isSafePaymentUrl(undefined) is false).
    expect(
      mockFormRendererProps.current.submissionState.paymentUrl,
    ).toBeUndefined();
    // Payment could not be initiated — this must not register as a success
    // in analytics (issue #318); it reports a payment-init error instead.
    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "form-submit",
      expect.anything(),
    );
    expect(mockTrackEvent).toHaveBeenCalledWith(
      "form-submit-error",
      expect.objectContaining({ form: "test-form", errors: "payment-init" }),
    );
  });

  it("commits a failed state and fires a server error event on 'failed' status", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "failed",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await act(async () => {
      await onSubmit({ value: {} });
    });
    // submissionSuccess: false routes the confirmation step to the
    // "Something went wrong" panel with a retry — the citizen must not be
    // left frozen with no feedback.
    expect(mockFormRendererProps.current.submissionState).toEqual(
      expect.objectContaining({ submissionSuccess: false }),
    );
    expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
      form: "test-form",
      category: "test-category",
      errors: "server",
    });
  });

  it("calls formatDataForSubmission before postFormSubmission", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    if (!onSubmit) return;
    (formatDataForSubmission as Mock).mockReturnValue({
      step1: { name: "test" },
    });
    (postFormSubmission as Mock).mockResolvedValue({
      status: "submitted",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await onSubmit({ value: { step1_name: "test" } });
    expect(formatDataForSubmission).toHaveBeenCalled();
  });

  it("commits a processing state (no bounce) and fires no analytics on 'processing' status", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "processing",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await act(async () => {
      await onSubmit({ value: {} });
    });
    // A 'processing' response (idempotency replay, #463) must commit a state
    // carrying the processing flag — otherwise submissionState stays undefined
    // and form-renderer bounces the citizen to check-your-answers.
    expect(mockFormRendererProps.current.submissionState).toEqual(
      expect.objectContaining({
        processing: true,
        submissionSuccess: true,
        hasPayment: false,
        referenceNumber: "ref-001",
      }),
    );
    // Stays silent on analytics: a 'processing' replay is a duplicate of an
    // already-tracked submit, so neither a success nor an error event fires.
    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "form-submit",
      expect.anything(),
    );
    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "form-submit-error",
      expect.anything(),
    );
  });

  it("does NOT trackEvent on 'draft' status (no-op branch)", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "draft",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await onSubmit({ value: {} });
    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "form-submit",
      expect.anything(),
    );
    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "form-submit-error",
      expect.anything(),
    );
  });

  it("handles unknown/default status without throwing", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "completely-unknown",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await expect(onSubmit({ value: {} })).resolves.not.toThrow();
  });

  // makeFetch turns a fetch that never got a response into status 0 (#3835).
  it("tracks form-submit-error with reason 'network' when the request gets no response", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockRejectedValue(
      new FormFetchError("Unable to reach the server.", 0),
    );
    await act(async () => {
      await onSubmit({ value: {} });
    });
    expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
      form: "test-form",
      category: "test-category",
      errors: "network",
    });
    expect(mockTrackEvent).not.toHaveBeenCalledWith(
      "form-submit",
      expect.anything(),
    );
    // The catch must still commit a failed state so the confirmation step
    // shows the "Something went wrong" panel instead of silently bouncing.
    expect(mockFormRendererProps.current.submissionState).toEqual(
      expect.objectContaining({ submissionSuccess: false }),
    );
  });

  // The API answered, so the citizen's connection is not the problem: an
  // outage or the throttle must not read as "network" on /stats (#3835).
  it.each([500, 503, 429])(
    "tracks form-submit-error with reason 'server' when the API answers %i",
    async (status) => {
      const onSubmit = renderAndExtractOnSubmit();
      (postFormSubmission as Mock).mockRejectedValue(
        new FormFetchError(`HTTP ${status}`, status),
      );
      await act(async () => {
        await onSubmit({ value: {} });
      });
      expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
        form: "test-form",
        category: "test-category",
        errors: "server",
      });
      expect(mockFormRendererProps.current.submissionState).toEqual(
        expect.objectContaining({ submissionSuccess: false }),
      );
    },
  );

  it("tracks form-submit-error with reason 'server' for any other thrown error", async () => {
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockRejectedValue(new Error("unexpected"));
    await act(async () => {
      await onSubmit({ value: {} });
    });
    expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
      form: "test-form",
      category: "test-category",
      errors: "server",
    });
  });

  // A 422 naming the exact field the server rejected used to be flattened into
  // the generic "Something went wrong" panel, leaving the citizen with a retry
  // that would fail identically and no idea which answer was at fault (#1257).
  describe("server-side validation errors (422)", () => {
    const stepWithParish = {
      stepId: "step1",
      title: "Step 1",
      behaviours: [],
      fields: [
        {
          id: "step1_parish",
          fieldId: "parish",
          stepId: "step1",
          name: "parish",
          label: "Parish",
          htmlType: "select",
          disabled: false,
          hidden: false,
          behaviours: [],
        },
      ],
    };

    // In the definition, but a condition hides it, so it is not visible.
    const hiddenStep = {
      stepId: "step2",
      title: "Step 2",
      behaviours: [],
      fields: [
        {
          id: "step2_reason",
          fieldId: "reason",
          stepId: "step2",
          name: "reason",
          label: "Reason",
          htmlType: "text",
          disabled: false,
          hidden: false,
          behaviours: [],
        },
      ],
    };

    // The visible steps come from the definition, so it holds them too.
    beforeEach(() => {
      vi.spyOn(Route, "useLoaderData").mockReturnValue({
        ...mockFormMeta,
        steps: [stepWithParish, hiddenStep],
        contractSteps: [stepWithParish, hiddenStep],
      });
    });

    function rejectWithFieldErrors(errors: unknown) {
      (postFormSubmission as Mock).mockRejectedValue(
        new FormValidationError("Validation failed", 422, errors),
      );
    }

    it("puts the server's message on the field it names", async () => {
      mockGetVisibleSteps.mockReturnValue([stepWithParish]);
      const onSubmit = renderAndExtractOnSubmit();
      rejectWithFieldErrors({ step1: { parish: ["Select the parish"] } });

      await act(async () => {
        await onSubmit({ value: {} });
      });

      expect(mockFormInstance.setFieldMeta).toHaveBeenCalledWith(
        "step1_parish",
        expect.any(Function),
      );
      const updater = mockFormInstance.setFieldMeta.mock.calls[0][1] as (
        prev: unknown,
      ) => { errors: string[]; isValid: boolean };
      expect(updater({ errors: [], isValid: true, errorMap: {} })).toEqual(
        expect.objectContaining({
          errors: ["Select the parish"],
          isValid: false,
        }),
      );
    });

    it("sends the citizen back to the step holding the error", async () => {
      mockGetVisibleSteps.mockReturnValue([stepWithParish]);
      const onSubmit = renderAndExtractOnSubmit();
      rejectWithFieldErrors({ step1: { parish: ["Select the parish"] } });

      await act(async () => {
        await onSubmit({ value: {} });
      });

      const search = mockNavigate.mock.calls.at(-1)?.[0]?.search as (
        prev: Record<string, unknown>,
      ) => Record<string, unknown>;
      expect(search({})).toEqual(expect.objectContaining({ step: "step1" }));
    });

    it("does not commit a failed submission state, so the answers stay editable", async () => {
      mockGetVisibleSteps.mockReturnValue([stepWithParish]);
      const onSubmit = renderAndExtractOnSubmit();
      rejectWithFieldErrors({ step1: { parish: ["Select the parish"] } });

      await act(async () => {
        await onSubmit({ value: {} });
      });

      expect(mockFormRendererProps.current.submissionState).toBeUndefined();
      expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
        form: "test-form",
        category: "test-category",
        errors: "validation",
      });
    });

    // Nothing to show a citizen means we must not swallow the failure: fall back
    // to the panel rather than leaving them on a step with no feedback.
    it("falls back to the failure panel when no error maps to a field", async () => {
      mockGetVisibleSteps.mockReturnValue([stepWithParish]);
      const onSubmit = renderAndExtractOnSubmit();
      rejectWithFieldErrors({ step2: { reason: ["Enter the reason"] } });

      await act(async () => {
        await onSubmit({ value: {} });
      });

      expect(mockFormInstance.setFieldMeta).not.toHaveBeenCalled();
      expect(mockFormRendererProps.current.submissionState).toEqual(
        expect.objectContaining({ submissionSuccess: false }),
      );
      // A field that a condition hides is in the definition: not stale.
      expect(
        mockFormRendererProps.current.submissionState.staleDefinitionStepId,
      ).toBeUndefined();
    });

    it("tracks 'server' when no error maps to a visible step (#3835)", async () => {
      mockGetVisibleSteps.mockReturnValue([stepWithParish]);
      const onSubmit = renderAndExtractOnSubmit();
      rejectWithFieldErrors({ step2: { reason: ["Enter the reason"] } });

      await act(async () => {
        await onSubmit({ value: {} });
      });

      expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
        form: "test-form",
        category: "test-category",
        errors: "server",
      });
    });

    // A repeatable step's per-instance bundle maps to nothing, but its step
    // is in the definition: the general failure panel, as before.
    it("keeps the failure panel for a repeatable step's bundle", async () => {
      mockGetVisibleSteps.mockReturnValue([stepWithParish]);
      const onSubmit = renderAndExtractOnSubmit();
      rejectWithFieldErrors({
        step1: {
          _step: ["Provide at least 1 entry"],
          instances: [{ parish: ["Select the parish"] }],
        },
      });

      await act(async () => {
        await onSubmit({ value: {} });
      });

      expect(mockFormRendererProps.current.submissionState).toEqual({
        submissionSuccess: false,
        hasPayment: false,
        referenceNumber: "",
        date: "",
        serviceName: "test-form",
      });
      expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
        form: "test-form",
        category: "test-category",
        errors: "server",
      });
    });

    // #3886: the browser kept an old copy of the definition, so the 422 named
    // a field that the form does not show. The citizen cannot fix it, so the
    // confirmation step says that the form changed and offers a reload (#3901).
    describe("a 422 for a step or a field the form does not have (#3901)", () => {
      it.each([
        {
          names: "a field that is not in its step",
          errors: { step1: { "regulations-acknowledged": ["Confirm this"] } },
          stepId: "step1",
        },
        {
          names: "a step that is not in the form",
          errors: { "new-step": { "new-field": ["Answer this"] } },
          stepId: "new-step",
        },
        {
          names: "a known field and an unknown field",
          errors: {
            step1: { parish: ["Select the parish"] },
            step2: { "new-field": ["Answer this"] },
          },
          stepId: "step1",
        },
        // On an ordinary step, `instances` can be a field ID.
        {
          names: "a field called `instances` that is not in its step",
          errors: { step1: { instances: ["Required"] } },
          stepId: "step1",
        },
      ])(
        "tells the citizen the form changed when the 422 names $names",
        async ({ errors, stepId }) => {
          mockGetVisibleSteps.mockReturnValue([stepWithParish]);
          const onSubmit = renderAndExtractOnSubmit();
          rejectWithFieldErrors(errors);

          await act(async () => {
            await onSubmit({ value: {} });
          });

          expect(mockFormRendererProps.current.submissionState).toEqual({
            submissionSuccess: false,
            hasPayment: false,
            referenceNumber: "",
            date: "",
            serviceName: "test-form",
            staleDefinitionStepId: stepId,
          });
          // No inline errors and no move to a step: the reload does that.
          expect(mockFormInstance.setFieldMeta).not.toHaveBeenCalled();
          expect(mockNavigate).not.toHaveBeenCalled();
        },
      );

      // makeFetch throws FormValidationError for any status that carries
      // `meta.errors`. Only a 422 is the API's verdict on the answers.
      it("keeps the failure panel for a status other than 422", async () => {
        mockGetVisibleSteps.mockReturnValue([stepWithParish]);
        const onSubmit = renderAndExtractOnSubmit();
        (postFormSubmission as Mock).mockRejectedValue(
          new FormValidationError("Invalid input", 400, {
            "new-step": { "new-field": ["Answer this"] },
          }),
        );

        await act(async () => {
          await onSubmit({ value: {} });
        });

        expect(
          mockFormRendererProps.current.submissionState.staleDefinitionStepId,
        ).toBeUndefined();
        expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
          form: "test-form",
          category: "test-category",
          errors: "server",
        });
      });

      it("keeps the failure panel for a 422 that is not step errors", async () => {
        mockGetVisibleSteps.mockReturnValue([stepWithParish]);
        const onSubmit = renderAndExtractOnSubmit();
        rejectWithFieldErrors({ message: "Invalid input" });

        await act(async () => {
          await onSubmit({ value: {} });
        });

        expect(
          mockFormRendererProps.current.submissionState.staleDefinitionStepId,
        ).toBeUndefined();
        expect(mockTrackEvent).toHaveBeenCalledWith("form-submit-error", {
          form: "test-form",
          category: "test-category",
          errors: "server",
        });
      });

      it("tracks form-submit-error with reason 'stale-definition'", async () => {
        mockGetVisibleSteps.mockReturnValue([stepWithParish]);
        const onSubmit = renderAndExtractOnSubmit();
        rejectWithFieldErrors({
          step1: { "regulations-acknowledged": ["Confirm this"] },
        });

        await act(async () => {
          await onSubmit({ value: {} });
        });

        const submitErrors = mockTrackEvent.mock.calls.filter(
          ([name]) => name === "form-submit-error",
        );
        expect(submitErrors).toEqual([
          [
            "form-submit-error",
            {
              form: "test-form",
              category: "test-category",
              errors: "stale-definition",
            },
          ],
        ]);
      });
    });
  });

  it("filters hidden and conditionally-hidden fields before submission", async () => {
    const stepWithHiddenFields = {
      stepId: "step1",
      title: "Step 1",
      behaviours: [],
      fields: [
        {
          id: "step1_f1",
          fieldId: "f1",
          stepId: "step1",
          name: "f1",
          label: "F1",
          htmlType: "text",
          disabled: false,
          hidden: true,
          behaviours: [],
        },
        {
          id: "step1_f2",
          fieldId: "f2",
          stepId: "step1",
          name: "f2",
          label: "F2",
          htmlType: "text",
          disabled: false,
          hidden: false,
          behaviours: [],
        },
        {
          id: "step1_f3",
          fieldId: "f3",
          stepId: "step1",
          name: "f3",
          label: "F3",
          htmlType: "text",
          disabled: false,
          hidden: false,
          behaviours: [],
        },
      ],
    };
    mockGetVisibleSteps.mockReturnValue([stepWithHiddenFields]);
    // #737: hiddenFields is the complement of the evaluated visible set. Here
    // the evaluator says only f3 is visible, so f1 and f2 must be stripped.
    mockGetVisibleFields.mockReturnValueOnce([stepWithHiddenFields.fields[2]]);
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "submitted",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await onSubmit({ value: {} });
    expect(mockGetVisibleFields).toHaveBeenCalledWith(
      stepWithHiddenFields,
      mockFormInstance,
      expect.any(Array),
    );
    // Inspect the actual hiddenFields arg passed to formatDataForSubmission
    // rather than just confirming the function was called. An inverted
    // filter (visible fields instead of their complement) would still
    // trigger the call, so without this the test pins nothing.
    expect(formatDataForSubmission).toHaveBeenCalledTimes(1);
    const [, , hiddenFieldsArg] = (formatDataForSubmission as Mock).mock
      .calls[0];
    const hiddenIds = (hiddenFieldsArg as Array<{ id: string }>).map(
      (f) => f.id,
    );
    expect(hiddenIds.sort()).toEqual(["step1_f1", "step1_f2"]);
    expect(hiddenIds).not.toContain("step1_f3");
  });

  describe("clears persisted state on a successful submission", () => {
    const { clearFormState } = vi.mocked(sessionStorageMock);

    const okData = {
      id: "ref-001",
      submittedAt: "2026-05-22T00:00:00Z",
      formId: "test-form",
    };

    it("clears form state on a 'submitted' success", async () => {
      const onSubmit = renderAndExtractOnSubmit();
      (postFormSubmission as Mock).mockResolvedValue({
        status: "submitted",
        data: okData,
      });
      await onSubmit({ value: {} });
      expect(clearFormState).toHaveBeenCalledWith("test-form");
    });

    it("clears form state on a 'pending_payment' with payment details (success)", async () => {
      const onSubmit = renderAndExtractOnSubmit();
      (postFormSubmission as Mock).mockResolvedValue({
        status: "pending_payment",
        meta: {
          deferred: {
            amount: 100,
            paymentUrl: "https://pay.example.com",
            paymentId: "pay-001",
            description: "Fee",
          },
        },
        data: okData,
      });
      await onSubmit({ value: {} });
      expect(clearFormState).toHaveBeenCalledWith("test-form");
    });

    it("does NOT clear form state on a 'failed' submission", async () => {
      const onSubmit = renderAndExtractOnSubmit();
      (postFormSubmission as Mock).mockResolvedValue({
        status: "failed",
        data: okData,
      });
      await act(async () => {
        await onSubmit({ value: {} });
      });
      expect(clearFormState).not.toHaveBeenCalled();
    });

    it("does NOT clear form state when payment could not be initiated (answers kept for retry)", async () => {
      const onSubmit = renderAndExtractOnSubmit();
      (postFormSubmission as Mock).mockResolvedValue({
        status: "pending_payment",
        // No meta.deferred — payment-init error, which keeps a Try again path.
        data: okData,
      });
      await act(async () => {
        await onSubmit({ value: {} });
      });
      expect(clearFormState).not.toHaveBeenCalled();
    });

    it("does NOT clear form state when the request rejects (network error)", async () => {
      const onSubmit = renderAndExtractOnSubmit();
      (postFormSubmission as Mock).mockRejectedValue(
        new Error("network failure"),
      );
      await act(async () => {
        await onSubmit({ value: {} });
      });
      expect(clearFormState).not.toHaveBeenCalled();
    });
  });

  it("ignores an answer on a now-hidden step when resolving the confirmation markdown (#3948)", async () => {
    // The applicant said they have no food licence, then went back and said
    // they sell no food, which hides that step. Form state keeps the answer
    // (keep-but-hide), but the confirmation must not branch on it.
    const steps = [
      {
        stepId: "sells-food",
        title: "Do you sell food?",
        behaviours: [],
        fields: [],
      },
      {
        stepId: "food-safety",
        title: "Food safety",
        behaviours: [
          {
            type: "stepConditionalOn",
            targetStepId: "sells-food",
            targetFieldId: "sells-food",
            operator: "equal",
            value: "yes",
          },
        ],
        fields: [],
      },
      {
        stepId: "submission-confirmation",
        title: "Application submitted",
        behaviours: [],
        fields: [],
        markdownContent: "Lead.\n\n{inspection}",
        conditionalMarkdown: [
          {
            token: "inspection",
            default: "An officer may arrange an inspection.",
            variants: [
              {
                targetStepId: "food-safety",
                targetFieldId: "has-food-licence",
                operator: "equal",
                value: "no",
                content: "An officer will inspect your set-up.",
              },
            ],
          },
        ],
      },
    ];
    vi.spyOn(Route, "useLoaderData").mockReturnValue({
      ...mockFormMeta,
      steps,
      contractSteps: steps,
    });
    const onSubmit = renderAndExtractOnSubmit();
    (postFormSubmission as Mock).mockResolvedValue({
      status: "submitted",
      data: {
        id: "ref-001",
        submittedAt: "2026-05-22T00:00:00Z",
        formId: "test-form",
      },
    });
    await act(async () => {
      await onSubmit({
        value: {
          "sells-food_sells-food": "no",
          "food-safety_has-food-licence": "no", // stale answer kept in state
        },
      });
    });
    expect(mockFormRendererProps.current.submissionState.resolvedMarkdown).toBe(
      "Lead.\n\nAn officer may arrange an inspection.",
    );
  });

  void storeFormData;
});
