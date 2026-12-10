import type { Mock } from "vitest";
import React from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { axe } from "jest-axe";
import FileUpload from "./file-upload";
import { fieldViewModelFromV1 } from "./field-renderer";
import type {
  ClientPrimitive,
  FileUploadProps,
  UploadedFile,
} from "@forms/types";

// Mock the network calls; keep the real error class and messages.
vi.mock("../lib/api/files", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/api/files")>()),
  sendFile: vi.fn(),
  checkFile: vi.fn(),
}));
import {
  sendFile,
  checkFile,
  FileUploadError,
  UPLOAD_PROBLEM_MESSAGE,
  UPLOAD_IN_PROGRESS_MESSAGE,
  UPLOAD_NOT_ADDED_MESSAGE,
  UPLOAD_REFUSED_MESSAGE,
  uploadBlock,
  type SentFile,
} from "../lib/api/files";
import {
  INFECTED_FILE_MESSAGE,
  UNSCANNABLE_FILE_MESSAGE,
} from "@govtech-bb/form-validation";

vi.mock("../lib/analytics", () => ({
  trackEvent: vi.fn(),
  flushJourney: vi.fn(),
}));
import { flushJourney, trackEvent } from "../lib/analytics";

const mockSendFile = sendFile as Mock;
const mockCheckFile = checkFile as Mock;
const mockTrackEvent = trackEvent as Mock;
const mockFlushJourney = flushJourney as Mock;
/** What sendFile hands back: the key and the token that confirms it. */
const SENT: SentFile = { key: "uploads/k", confirmToken: "ct" };

function makeFile(name: string, type: string, sizeBytes: number): File {
  return new File(["x".repeat(sizeBytes)], name, { type });
}

function makeUploaded(
  name: string,
  type = "application/pdf",
  size = 100,
): UploadedFile {
  return {
    key: `uploads/test/2026/05/00000000-0000-0000-0000-000000000000-${name}`,
    name,
    size,
    type,
    url: `https://preview.example/${name}`,
  };
}

// A field with no `fileTypes` is a recipe defect, so the shared fixture
// declares one. The unconstrained case has its own tests below.
const baseField: ClientPrimitive = {
  id: "step-1.doc-field",
  fieldId: "doc-field",
  stepId: "step-1",
  name: "doc-field",
  label: "Upload document",
  htmlType: "file",
  disabled: false,
  hidden: false,
  behaviours: [],
  validations: {
    fileTypes: {
      value: ["application/pdf", "image/png", "image/jpeg"],
      error: "Upload a PDF, PNG or JPEG",
    },
  },
};

const noFileTypesField: ClientPrimitive = {
  ...baseField,
  validations: {},
};

const baseSharedProps: FileUploadProps["sharedProps"] = {
  name: "doc-field",
  id: "step-1.doc-field",
  disabled: false,
};

function renderComponent({
  field = baseField,
  ...overrides
}: Partial<Omit<FileUploadProps, "field">> & { field?: ClientPrimitive } = {}) {
  const onFileChange = vi.fn();
  const props: FileUploadProps = {
    field: fieldViewModelFromV1(field),
    sharedProps: baseSharedProps,
    onFileChange,
    value: null,
    errorMessage: "",
    ...overrides,
  };
  const result = render(<FileUpload {...props} />);
  return {
    ...result,
    onFileChange,
    get fileInput() {
      return result.container.querySelector(
        ".govbb-file-upload__input",
      ) as HTMLInputElement;
    },
  };
}

// The widget's own announcer (the design-system input may render another).
const liveRegion = () =>
  document.querySelector('div[role="status"].govbb-visually-hidden');

// Controlled wrapper: feeds onFileChange back into value, like the real form,
// so a confirmed file renders as a list row.
function renderHarness(field: ClientPrimitive = baseField) {
  const onFileChange = vi.fn();
  function Harness() {
    const [value, setValue] = React.useState<UploadedFile[] | null>(null);
    return (
      <FileUpload
        field={fieldViewModelFromV1(field)}
        sharedProps={baseSharedProps}
        value={value}
        onFileChange={(files) => {
          onFileChange(files);
          setValue(files);
        }}
      />
    );
  }
  const { container } = render(<Harness />);
  harnessOnFileChange = onFileChange;
  return container.querySelector(
    ".govbb-file-upload__input",
  ) as HTMLInputElement;
}
let harnessOnFileChange: Mock;

describe("FileUpload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSendFile.mockResolvedValue(SENT);
    mockCheckFile.mockResolvedValue(makeUploaded("default.pdf"));
  });

  it("sets the multiple attribute on the input when field.multiple is true", () => {
    const { fileInput } = renderComponent({
      field: { ...baseField, multiple: true },
    });
    expect(fileInput.multiple).toBe(true);
  });

  it("does not set multiple on the input when field.multiple is false or absent", () => {
    const { fileInput } = renderComponent({
      field: { ...baseField, multiple: false },
    });
    expect(fileInput.multiple).toBe(false);

    const { fileInput: defaultInput } = renderComponent();
    expect(defaultInput.multiple).toBe(false);
  });

  it("renders a file input with the accept attribute from sharedProps", () => {
    const { fileInput } = renderComponent({
      sharedProps: { ...baseSharedProps, accept: "image/png,image/jpeg" },
    });
    expect(screen.getByText(/choose file/i)).toBeInTheDocument();
    // The hidden file input carries the accept attribute
    expect(fileInput).not.toBeNull();
    expect(fileInput.accept).toBe("image/png,image/jpeg");
  });

  it("uploads the selected file and stores the confirmed reference (without url)", async () => {
    const user = userEvent.setup();
    mockCheckFile.mockResolvedValue(makeUploaded("report.pdf"));
    const { onFileChange, fileInput } = renderComponent({ formId: "f1" });

    const file = makeFile("report.pdf", "application/pdf", 512);
    await user.upload(fileInput, file);

    await waitFor(() => expect(onFileChange).toHaveBeenCalled());
    expect(mockSendFile).toHaveBeenCalledWith(
      expect.objectContaining({
        fieldId: "doc-field",
        stepId: "step-1",
        formId: "f1",
        file: expect.any(File),
      }),
    );
    const calledWith = onFileChange.mock.calls.at(-1)?.[0] as UploadedFile[];
    expect(calledWith).toHaveLength(1);
    expect(calledWith[0].name).toBe("report.pdf");
    // The expiring preview url is not stored in form state.
    expect(calledWith[0].url).toBeUndefined();
    expect(calledWith[0].key).toBeDefined();
    // Submit needs presign's token to use the key (#205).
    expect(calledWith[0].confirmToken).toBe(SENT.confirmToken);
  });

  it("forwards the previewToken prop to sendFile", async () => {
    const user = userEvent.setup();
    const { fileInput } = renderComponent({
      formId: "f1",
      previewToken: "preview-tok",
    });

    await user.upload(
      fileInput,
      makeFile("report.pdf", "application/pdf", 512),
    );

    await waitFor(() => expect(mockSendFile).toHaveBeenCalled());
    expect(mockSendFile).toHaveBeenCalledWith(
      expect.objectContaining({ previewToken: "preview-tok" }),
    );
  });

  it("appends a newly uploaded file to existing files in the list", async () => {
    const user = userEvent.setup();
    mockCheckFile.mockResolvedValue(makeUploaded("new.jpg", "image/jpeg", 200));
    const { onFileChange, fileInput } = renderComponent({
      value: [makeUploaded("existing.png", "image/png", 100)],
    });

    const newFile = makeFile("new.jpg", "image/jpeg", 200);
    await user.upload(fileInput, newFile);

    await waitFor(() => expect(onFileChange).toHaveBeenCalled());
    const calledWith = onFileChange.mock.calls.at(-1)?.[0] as UploadedFile[];
    expect(calledWith.map((f) => f.name)).toEqual(["existing.png", "new.jpg"]);
  });

  it("goes uploading → checking → added for a clean file", async () => {
    const user = userEvent.setup();
    let finishSend: (sent: SentFile) => void = () => {};
    let finishCheck: (f: UploadedFile) => void = () => {};
    let reportProgress: (fraction: number) => void = () => {};
    mockSendFile.mockImplementation(
      ({ onProgress }: { onProgress: (f: number) => void }) => {
        reportProgress = onProgress;
        return new Promise<SentFile>((resolve) => {
          finishSend = resolve;
        });
      },
    );
    mockCheckFile.mockReturnValue(
      new Promise<UploadedFile>((resolve) => {
        finishCheck = resolve;
      }),
    );
    const fileInput = renderHarness();

    await user.upload(fileInput, makeFile("slow.pdf", "application/pdf", 100));
    const bar = await screen.findByRole("progressbar", {
      name: "Uploading slow.pdf",
    });
    act(() => reportProgress(0.4));
    expect(bar).toHaveAttribute("value", "0.4");
    // Mid-run the way out is Cancel, not the red Remove of a settled row.
    expect(
      screen.getByRole("button", { name: "Cancel slow.pdf" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Remove slow.pdf" }),
    ).toBeNull();
    expect(liveRegion()).toHaveTextContent("Uploading slow.pdf");

    await act(async () => finishSend(SENT));
    expect(
      screen.getByRole("progressbar", { name: "Checking slow.pdf" }),
    ).not.toHaveAttribute("value");
    expect(screen.getByText(/checking your file/i)).toBeInTheDocument();
    expect(liveRegion()).toHaveTextContent("Checking slow.pdf");

    await act(async () =>
      finishCheck({ ...makeUploaded("slow.pdf"), scanStatus: "clean" }),
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Remove slow.pdf" }),
    ).toBeInTheDocument();
    expect(liveRegion()).toHaveTextContent("slow.pdf added.");
  });

  // A large file sends many progress events a second; the bar only needs to
  // move on each whole percent, so the rest shouldn't re-render the widget.
  it("updates the bar only when the whole percent changes", async () => {
    const user = userEvent.setup();
    let reportProgress: (fraction: number) => void = () => {};
    mockSendFile.mockImplementation(
      ({ onProgress }: { onProgress: (f: number) => void }) => {
        reportProgress = onProgress;
        return new Promise<SentFile>(() => {});
      },
    );
    const fileInput = renderHarness();

    await user.upload(fileInput, makeFile("big.pdf", "application/pdf", 100));
    const bar = await screen.findByRole("progressbar", {
      name: "Uploading big.pdf",
    });
    act(() => reportProgress(0.4));
    act(() => reportProgress(0.403));
    expect(bar).toHaveAttribute("value", "0.4");

    act(() => reportProgress(0.41));
    expect(bar).toHaveAttribute("value", "0.41");
  });

  it("shows the agreed message, Retry and Remove when the upload fails", async () => {
    const user = userEvent.setup();
    mockSendFile.mockRejectedValue(
      new FileUploadError(UPLOAD_PROBLEM_MESSAGE, "put"),
    );
    const { onFileChange, fileInput } = renderComponent();

    await user.upload(fileInput, makeFile("bad.pdf", "application/pdf", 100));

    expect(
      await screen.findByText(UPLOAD_PROBLEM_MESSAGE, {
        selector: ".govbb-file-upload__status--error",
        exact: false,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(`bad.pdf: ${UPLOAD_PROBLEM_MESSAGE}`, {
        selector: '[role="status"]',
      }),
    ).toBeInTheDocument();
    expect(onFileChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Retry bad.pdf" }),
    ).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Remove bad.pdf" }));
    expect(fileInput).toHaveFocus();
    expect(screen.queryByRole("button", { name: "Remove bad.pdf" })).toBeNull();
  });

  it("rejects an oversize file client-side without calling the upload API", async () => {
    const user = userEvent.setup();
    const { onFileChange, fileInput } = renderComponent({
      field: {
        ...baseField,
        validations: { ...baseField.validations, maxSize: { value: 1024 } }, // 1KB cap
      },
    });

    await user.upload(fileInput, makeFile("huge.pdf", "application/pdf", 5000));

    expect(
      await screen.findByText(/larger than/i, {
        selector: ".govbb-file-upload__status--error",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/huge\.pdf:.*larger than/i, {
        selector: '[role="status"]',
      }),
    ).toBeInTheDocument();
    expect(mockSendFile).not.toHaveBeenCalled();
    expect(onFileChange).not.toHaveBeenCalled();
  });

  // A per-file cap (`itemMaxSize`) with no total `maxSize` used to reach
  // presign, whose refusal showed only the generic upload error (#4108).
  it("refuses a file over itemMaxSize before upload, with the recipe's message", async () => {
    const user = userEvent.setup();
    const { onFileChange, fileInput } = renderComponent({
      formId: "some-form",
      field: {
        ...baseField,
        validations: {
          ...baseField.validations,
          itemMaxSize: {
            value: 1024,
            error: "Each file must be 1 KB or smaller",
          },
        },
      },
    });

    await user.upload(fileInput, makeFile("photo.jpg", "image/jpeg", 5000));

    expect(
      await screen.findByText("Each file must be 1 KB or smaller", {
        selector: ".govbb-file-upload__status--error",
      }),
    ).toBeInTheDocument();
    expect(mockSendFile).not.toHaveBeenCalled();
    expect(onFileChange).not.toHaveBeenCalled();
    expect(mockTrackEvent).toHaveBeenCalledWith(
      "form-file-error",
      expect.objectContaining({ field: "doc-field", reason: "rejected" }),
    );
  });

  it("names the itemMaxSize limit when the recipe gives no message", async () => {
    const user = userEvent.setup();
    const { fileInput } = renderComponent({
      field: {
        ...baseField,
        validations: {
          ...baseField.validations,
          itemMaxSize: { value: 1024 * 1024 },
        },
      },
    });

    await user.upload(
      fileInput,
      makeFile("photo.jpg", "image/jpeg", 2 * 1024 * 1024),
    );

    expect(
      await screen.findByText("This file is larger than the 1.0 MB limit.", {
        selector: ".govbb-file-upload__status--error",
      }),
    ).toBeInTheDocument();
    expect(mockSendFile).not.toHaveBeenCalled();
  });

  it("uploads a file at or under itemMaxSize", async () => {
    const user = userEvent.setup();
    const { fileInput } = renderComponent({
      field: {
        ...baseField,
        validations: { ...baseField.validations, itemMaxSize: { value: 1024 } },
      },
    });

    await user.upload(fileInput, makeFile("ok.pdf", "application/pdf", 1024));

    await waitFor(() => expect(mockSendFile).toHaveBeenCalled());
  });

  // Opening the picker and closing it with nothing chosen (#4108). The open is
  // sent at once, so it survives the phone closing the page behind the picker.
  it("tracks the file picker opening, and sends that event at once", async () => {
    const user = userEvent.setup();
    const { fileInput } = renderComponent({ formId: "some-form" });

    await user.click(fileInput);

    expect(mockTrackEvent).toHaveBeenCalledWith("form-file-picker-open", {
      form: "some-form",
      category: "uncategorised",
      step: "step-1",
      field: "doc-field",
    });
    expect(mockFlushJourney).toHaveBeenCalledTimes(1);
  });

  it("tracks the file picker closing with nothing chosen", () => {
    const { fileInput } = renderComponent({ formId: "some-form" });

    act(() => {
      fileInput.dispatchEvent(new Event("cancel"));
    });

    expect(mockTrackEvent).toHaveBeenCalledWith("form-file-picker-cancel", {
      form: "some-form",
      category: "uncategorised",
      step: "step-1",
      field: "doc-field",
    });
  });

  // MIME-type and size validation is external; component only renders the errorMessage prop.
  it("displays a MIME-type error message when errorMessage prop is provided", () => {
    renderComponent({
      errorMessage: "File type not allowed. Please upload a pdf or png file.",
    });
    expect(
      screen.getByText(
        "File type not allowed. Please upload a pdf or png file.",
      ),
    ).toBeInTheDocument();
  });

  it("displays a file-size error message when errorMessage prop is provided", () => {
    renderComponent({
      errorMessage: "File exceeds the maximum allowed size of 5 MB.",
    });
    expect(
      screen.getByText("File exceeds the maximum allowed size of 5 MB."),
    ).toBeInTheDocument();
  });

  it("calls onFileChange without the removed file when Remove is clicked", async () => {
    const user = userEvent.setup();
    const fileA = makeUploaded("alpha.pdf");
    const fileB = makeUploaded("beta.pdf", "application/pdf", 200);
    const { onFileChange, fileInput } = renderComponent({
      value: [fileA, fileB],
    });

    expect(screen.getByText("alpha.pdf")).toBeInTheDocument();
    expect(screen.getByText("beta.pdf")).toBeInTheDocument();

    const removeButtons = screen.getAllByRole("button", { name: /remove/i });
    await user.click(removeButtons[0]);

    expect(onFileChange).toHaveBeenCalledTimes(1);
    const remaining = onFileChange.mock.calls[0][0] as UploadedFile[];
    expect(remaining).toHaveLength(1);
    expect(remaining[0].name).toBe("beta.pdf");
    expect(fileInput).toHaveFocus();
  });

  it("calls onFileChange with null when the only file is removed", async () => {
    const user = userEvent.setup();
    const { onFileChange } = renderComponent({
      value: [makeUploaded("only.pdf")],
    });

    const removeButton = screen.getByRole("button", { name: /remove/i });
    await user.click(removeButton);

    expect(onFileChange).toHaveBeenCalledWith(null);
  });

  it("still renders the file input when files equal maxItems (enforcement is external)", () => {
    const maxItems = 3;
    const files = Array.from({ length: maxItems }, (_, i) =>
      makeUploaded(`file-${i}.pdf`),
    );
    const { fileInput } = renderComponent({
      value: files,
      field: {
        ...baseField,
        validations: { maxItems: { value: maxItems } },
      },
    });

    files.forEach((f) => expect(screen.getByText(f.name)).toBeInTheDocument());
    expect(fileInput).not.toBeNull();
  });

  it("shows a minItems error when fewer files than required are selected", () => {
    renderComponent({
      value: [makeUploaded("single.pdf")],
      errorMessage: "Please attach at least 2 files.",
      field: {
        ...baseField,
        validations: { minItems: { value: 2 } },
      },
    });
    expect(
      screen.getByText("Please attach at least 2 files."),
    ).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // 8. File type description text is rendered from field.validations.fileTypes
  // -------------------------------------------------------------------------
  it("renders a file-type description derived from field validations", () => {
    renderComponent({
      field: {
        ...baseField,
        validations: {
          fileTypes: { value: ["image/png", "image/jpeg"] },
        },
      },
    });
    // Component formats: "Attach a png or jpg file" (image/jpeg is named
    // "jpg", the extension people know; #2708)
    expect(screen.getByText(/attach a png or jpg file/i)).toBeInTheDocument();
  });

  it("renders extension-style file types verbatim (with leading dots)", () => {
    renderComponent({
      field: {
        ...baseField,
        validations: {
          fileTypes: { value: [".pdf", ".docx", ".png"] },
        },
      },
    });
    expect(
      screen.getByText(/attach a \.pdf, \.docx, or \.png file/i),
    ).toBeInTheDocument();
  });

  it("warns in the console for a field with no fileTypes without blocking the applicant", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderComponent({ field: { ...noFileTypesField, hint: undefined } });

    // Whoever is reviewing the form needs to see this even though the applicant
    // is shown nothing — it is a recipe defect, not applicant error.
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("no `fileTypes` validation is configured"),
    );
    expect(
      screen.queryByText(/not correctly configured/i),
    ).not.toBeInTheDocument();
    warn.mockRestore();
  });

  // A field with no allowlist must not become impossible to satisfy — that is
  // the bug this branch set out to fix. It takes a typed file (the same call the
  // API's presign gate makes) and refuses only one it cannot identify.
  it("uploads a typed file against a field with no fileTypes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = userEvent.setup();
    const { onFileChange, fileInput } = renderComponent({
      field: noFileTypesField,
    });

    await user.upload(fileInput, makeFile("a.pdf", "application/pdf", 10));

    await waitFor(() => expect(mockSendFile).toHaveBeenCalledTimes(1));
    expect(onFileChange).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("refuses an unidentifiable file against a field with no fileTypes", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const user = userEvent.setup();
    const { onFileChange, fileInput } = renderComponent({
      field: noFileTypesField,
    });

    await user.upload(fileInput, makeFile("scan", "", 10));

    expect(
      await screen.findByText(/file type could not be identified/i, {
        selector: ".govbb-file-upload__status--error",
      }),
    ).toBeInTheDocument();
    expect(mockSendFile).not.toHaveBeenCalled();
    expect(onFileChange).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  // #2384: the form builder wrote `fileTypes.value` as a comma-separated
  // string, which reached this component and threw "map is not a function" —
  // the error boundary then replaced the whole step with "Something went
  // wrong", making the form impossible to navigate past. The schema now
  // rejects that shape; the renderer also tolerates it the way
  // `fileTypesRunner` already does.
  it("tolerates a comma-separated fileTypes string instead of crashing", () => {
    renderComponent({
      field: {
        ...baseField,
        validations: {
          fileTypes: {
            value: "application/pdf,image/jpeg,image/png",
          } as unknown as { value: string[] },
        },
      },
    });
    expect(
      screen.getByText(/attach a pdf, jpg, or png file/i),
    ).toBeInTheDocument();
  });

  it("constrains the native picker when fileTypes is a comma-separated string", () => {
    const { container } = renderComponent({
      field: {
        ...baseField,
        validations: {
          fileTypes: {
            value: ".pdf,.docx",
          } as unknown as { value: string[] },
        },
      },
    });
    expect(container.querySelector("input[type=file]")).toHaveAttribute(
      "accept",
      ".pdf,.docx",
    );
  });

  it("renders the authored hint instead of the derived file-type description, without leaking raw MIME subtypes", () => {
    const { fileInput } = renderComponent({
      sharedProps: {
        ...baseSharedProps,
        "aria-describedby": `${baseField.id}-hint`,
      },
      field: {
        ...baseField,
        hint: "A list of the food vendors taking part in your event. PDF, JPG, PNG, DOC or DOCX.",
        validations: {
          fileTypes: {
            value: [
              "application/pdf",
              "image/jpeg",
              "image/png",
              "application/msword",
              "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ],
          },
        },
      },
    });
    expect(
      screen.getByText(
        "A list of the food vendors taking part in your event. PDF, JPG, PNG, DOC or DOCX.",
      ),
    ).toBeInTheDocument();
    expect(fileInput).toHaveAccessibleDescription(
      "A list of the food vendors taking part in your event. PDF, JPG, PNG, DOC or DOCX.",
    );
    expect(
      screen.queryByText(
        /vnd\.openxmlformats-officedocument\.wordprocessingml\.document/i,
      ),
    ).not.toBeInTheDocument();
  });

  it("says there are no file type restrictions when both hint and fileTypes are absent", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    renderComponent({ field: { ...noFileTypesField, hint: undefined } });
    expect(screen.getByText(/no file type restrictions/i)).toBeInTheDocument();
    warn.mockRestore();
  });

  it("treats a whitespace-only hint as absent, falling back to the derived file-type description", () => {
    renderComponent({
      field: {
        ...baseField,
        hint: "   ",
        validations: {
          fileTypes: { value: ["image/png", "image/jpeg"] },
        },
      },
    });
    expect(screen.getByText(/attach a png or jpg file/i)).toBeInTheDocument();
  });

  it("derives the accept attribute from MIME-type validations", () => {
    const { fileInput } = renderComponent({
      field: {
        ...baseField,
        validations: {
          fileTypes: { value: ["image/png", "application/pdf"] },
        },
      },
    });
    expect(fileInput.accept).toBe("image/png,application/pdf");
  });

  it("derives the accept attribute from extension validations, adding a leading dot when missing", () => {
    const { fileInput } = renderComponent({
      field: {
        ...baseField,
        validations: {
          fileTypes: { value: [".pdf", "docx", "png"] },
        },
      },
    });
    expect(fileInput.accept).toBe(".pdf,.docx,.png");
  });

  it("prefers an explicit sharedProps.accept over the derived value", () => {
    const { fileInput } = renderComponent({
      sharedProps: { ...baseSharedProps, accept: "image/jpeg" },
      field: {
        ...baseField,
        validations: { fileTypes: { value: ["image/png"] } },
      },
    });
    expect(fileInput.accept).toBe("image/jpeg");
  });

  it("leaves accept empty when no fileTypes validation is set", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { fileInput } = renderComponent({ field: noFileTypesField });
    expect(fileInput.accept).toBe("");
    warn.mockRestore();
  });

  // -------------------------------------------------------------------------
  // 8b. Status announcements for screen readers (WCAG 4.1.3)
  // -------------------------------------------------------------------------
  it("announces the chosen file name once the upload is confirmed", async () => {
    const user = userEvent.setup();
    mockCheckFile.mockResolvedValue(makeUploaded("report.pdf"));
    const { fileInput } = renderComponent();

    await user.upload(fileInput, makeFile("report.pdf", "application/pdf", 64));

    expect(
      await screen.findByText(/report\.pdf added\./i, {
        selector: '[role="status"]',
      }),
    ).toBeInTheDocument();
  });

  it("announces when a file is removed", async () => {
    const user = userEvent.setup();
    renderComponent({ value: [makeUploaded("alpha.pdf")] });

    await user.click(screen.getByRole("button", { name: /remove/i }));

    expect(
      screen.getByText(/alpha\.pdf removed\./i, {
        selector: '[role="status"]',
      }),
    ).toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // 9. Max-size display
  // -------------------------------------------------------------------------
  it("renders the formatted max-size when validations.maxSize is provided", () => {
    renderComponent({
      field: {
        ...baseField,
        validations: { maxSize: { value: 5 * 1024 * 1024 } }, // 5 MB
      },
    });
    expect(screen.getByText(/5\.0 MB/i)).toBeInTheDocument();
  });

  // A recipe that caps per-file size only (`itemMaxSize`) sets no `maxSize`, and
  // the old "Max Size: --" placeholder read as a broken value rather than as "no
  // limit" — so the label is omitted entirely instead.
  it("omits the max-size label entirely when validations has no maxSize", () => {
    renderComponent({ field: { ...baseField, validations: {} } });
    expect(screen.queryByText(/Max Size/i)).not.toBeInTheDocument();
    expect(screen.queryByText("--")).not.toBeInTheDocument();
  });

  it("omits the max-size label when only itemMaxSize (a per-file cap) is set", () => {
    renderComponent({
      field: {
        ...baseField,
        validations: { itemMaxSize: { value: 5 * 1024 * 1024 } },
      },
    });
    expect(screen.queryByText(/Max Size/i)).not.toBeInTheDocument();
  });

  // -------------------------------------------------------------------------
  // 10. Passes jest-axe accessibility audit
  // -------------------------------------------------------------------------
  it("passes axe accessibility audit with no files", async () => {
    const { container } = renderComponent();
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("passes axe accessibility audit with files listed", async () => {
    const files = [
      makeUploaded("alpha.pdf"),
      makeUploaded("beta.png", "image/png", 200),
    ];
    const { container } = renderComponent({ value: files });
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  it("passes axe accessibility audit when an error message is displayed", async () => {
    const { container } = renderComponent({
      errorMessage: "File type not allowed.",
    });
    const results = await axe(container);
    expect(results).toHaveNoViolations();
  });

  describe("scan verdict (#2940)", () => {
    const pdf = () => makeFile("doc.pdf", "application/pdf", 100);

    it.each([
      ["infected", INFECTED_FILE_MESSAGE],
      ["unscannable", UNSCANNABLE_FILE_MESSAGE],
    ] as const)(
      "shows the %s message, offers only Remove, and never adds the file",
      async (scanStatus, message) => {
        const user = userEvent.setup();
        mockCheckFile.mockResolvedValue({
          ...makeUploaded("doc.pdf"),
          scanStatus,
        });
        const fileInput = renderHarness();

        await user.upload(fileInput, pdf());

        expect(
          await screen.findByText(message, {
            exact: false,
            selector: ".govbb-file-upload__status--error",
          }),
        ).toBeVisible();
        expect(liveRegion()).toHaveTextContent(`doc.pdf: ${message}`);
        expect(harnessOnFileChange).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: /retry/i })).toBeNull();

        await user.click(
          screen.getByRole("button", { name: "Remove doc.pdf" }),
        );
        expect(
          screen.queryByText(message, {
            exact: false,
            selector: ".govbb-file-upload__status--error",
          }),
        ).toBeNull();
      },
    );

    // An API older than #3333 sends no verdict. The submit check is the
    // security control, so the upload page doesn't block on it.
    it("adds a file whose confirm response has no verdict", async () => {
      const user = userEvent.setup();
      mockCheckFile.mockResolvedValue(makeUploaded("doc.pdf"));
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());

      await waitFor(() => expect(harnessOnFileChange).toHaveBeenCalled());
      expect(harnessOnFileChange.mock.calls[0][0][0]).not.toHaveProperty(
        "scanStatus",
      );
    });

    it("never stores the verdict in the form value", async () => {
      const user = userEvent.setup();
      mockCheckFile.mockResolvedValue({
        ...makeUploaded("doc.pdf"),
        scanStatus: "clean",
      });
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());

      await waitFor(() => expect(harnessOnFileChange).toHaveBeenCalled());
      expect(harnessOnFileChange.mock.calls[0][0][0]).toEqual({
        key: expect.any(String),
        name: "doc.pdf",
        size: 100,
        type: "application/pdf",
        confirmToken: SENT.confirmToken,
      });
    });

    it("after a scan that took too long, Retry re-checks without uploading again", async () => {
      const user = userEvent.setup();
      mockCheckFile.mockResolvedValueOnce("timeout").mockResolvedValueOnce({
        ...makeUploaded("doc.pdf"),
        scanStatus: "clean",
      });
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());
      expect(
        await screen.findByText(/could not finish checking your file/i, {
          selector: ".govbb-file-upload__status--error",
        }),
      ).toBeVisible();

      await user.click(screen.getByRole("button", { name: "Retry doc.pdf" }));

      await waitFor(() => expect(harnessOnFileChange).toHaveBeenCalled());
      expect(mockSendFile).toHaveBeenCalledTimes(1);
      expect(mockCheckFile).toHaveBeenCalledTimes(2);
      expect(mockCheckFile).toHaveBeenLastCalledWith(
        expect.objectContaining(SENT),
      );
      expect(fileInput).toHaveFocus();
    });

    it("after a failed send, Retry uploads the same file again without re-picking it", async () => {
      const user = userEvent.setup();
      mockSendFile
        .mockRejectedValueOnce(
          new FileUploadError(UPLOAD_PROBLEM_MESSAGE, "put"),
        )
        .mockResolvedValueOnce({ key: "uploads/k2", confirmToken: "ct2" });
      const fileInput = renderHarness();
      const file = pdf();

      await user.upload(fileInput, file);
      await user.click(
        await screen.findByRole("button", { name: "Retry doc.pdf" }),
      );

      await waitFor(() => expect(harnessOnFileChange).toHaveBeenCalled());
      expect(mockSendFile).toHaveBeenCalledTimes(2);
      expect(mockSendFile.mock.calls[1][0].file).toBe(file);
      expect(mockCheckFile).toHaveBeenCalledWith(
        expect.objectContaining({ key: "uploads/k2", confirmToken: "ct2" }),
      );
    });

    it("after a failed check, Retry re-checks the file already sent", async () => {
      const user = userEvent.setup();
      mockCheckFile
        .mockRejectedValueOnce(
          new FileUploadError(UPLOAD_PROBLEM_MESSAGE, "confirm"),
        )
        .mockResolvedValueOnce({
          ...makeUploaded("doc.pdf"),
          scanStatus: "clean",
        });
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());
      await user.click(
        await screen.findByRole("button", { name: "Retry doc.pdf" }),
      );

      await waitFor(() => expect(harnessOnFileChange).toHaveBeenCalled());
      expect(mockSendFile).toHaveBeenCalledTimes(1);
      expect(mockCheckFile).toHaveBeenLastCalledWith(
        expect.objectContaining(SENT),
      );
    });

    it.each([
      ["uploading", () => mockSendFile.mockReturnValue(new Promise(() => {}))],
      ["checking", () => mockCheckFile.mockReturnValue(new Promise(() => {}))],
      [
        "refused",
        () =>
          mockCheckFile.mockResolvedValue({
            ...makeUploaded("doc.pdf"),
            scanStatus: "infected",
          }),
      ],
      ["timed out", () => mockCheckFile.mockResolvedValue("timeout")],
    ])("passes axe while %s", async (_state, arrange) => {
      const user = userEvent.setup();
      arrange();
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());
      await screen.findByText("doc.pdf");

      expect(
        await axe(fileInput.closest(".govbb-file-upload") as HTMLElement),
      ).toHaveNoViolations();
    });
  });

  // The step's Continue reads this through the file field's validator.
  describe("Continue gate (#2940)", () => {
    const pdf = () => makeFile("doc.pdf", "application/pdf", 100);

    it("blocks while uploading, then clears once the file is added", async () => {
      const user = userEvent.setup();
      let finishCheck: (f: UploadedFile) => void = () => {};
      mockCheckFile.mockReturnValue(
        new Promise<UploadedFile>((resolve) => (finishCheck = resolve)),
      );
      const onUploadsChange = vi.fn();
      const { fileInput } = renderComponent({ onUploadsChange });

      await user.upload(fileInput, pdf());
      await waitFor(() =>
        expect(uploadBlock(baseField.id)).toBe(UPLOAD_IN_PROGRESS_MESSAGE),
      );

      // Once when the upload started blocking...
      expect(onUploadsChange).toHaveBeenCalledTimes(1);

      await act(async () => finishCheck(makeUploaded("doc.pdf")));
      expect(uploadBlock(baseField.id)).toBeUndefined();
      // ...and once more when it stopped, so a shown error is re-judged.
      expect(onUploadsChange).toHaveBeenCalledTimes(2);
    });

    // Arriving on the step changes nothing about the uploads. Re-judging then
    // would wipe an error the server put on the field at submit (an unsafe
    // file), leaving the step blank after the form sends the person back.
    it("doesn't ask the field to re-judge when the step first shows", () => {
      const onUploadsChange = vi.fn();
      renderComponent({ onUploadsChange });

      expect(onUploadsChange).not.toHaveBeenCalled();
    });

    // An unsafe file has only Remove, so the message mustn't send the person
    // looking for a Retry that isn't there.
    it("blocks while a refused file is on the field, until it is removed", async () => {
      const user = userEvent.setup();
      mockCheckFile.mockResolvedValue({
        ...makeUploaded("doc.pdf"),
        scanStatus: "infected",
      });
      const { fileInput } = renderComponent();

      await user.upload(fileInput, pdf());
      await waitFor(() =>
        expect(uploadBlock(baseField.id)).toBe(UPLOAD_REFUSED_MESSAGE),
      );

      await user.click(screen.getByRole("button", { name: "Remove doc.pdf" }));
      expect(uploadBlock(baseField.id)).toBeUndefined();
    });

    it("asks to remove or retry while a file that can be retried is on the field", async () => {
      const user = userEvent.setup();
      mockCheckFile.mockResolvedValue("timeout");
      const { fileInput } = renderComponent();

      await user.upload(fileInput, pdf());
      await screen.findByRole("button", { name: "Retry doc.pdf" });

      expect(uploadBlock(baseField.id)).toBe(UPLOAD_NOT_ADDED_MESSAGE);
    });

    // A wrong type or an oversize file never started uploading, so nothing is
    // lost by moving on; the field's own rules judge what is there.
    it("does not block for a file refused before upload", async () => {
      const user = userEvent.setup({ applyAccept: false });
      const { fileInput } = renderComponent();

      await user.upload(fileInput, makeFile("notes.txt", "text/plain", 10));
      await screen.findByRole("button", { name: "Dismiss notes.txt" });

      expect(uploadBlock(baseField.id)).toBeUndefined();
    });

    it("clears the block when the field leaves the page", async () => {
      const user = userEvent.setup();
      mockSendFile.mockReturnValue(new Promise(() => {}));
      const { fileInput, unmount } = renderComponent();

      await user.upload(fileInput, pdf());
      await waitFor(() => expect(uploadBlock(baseField.id)).toBeDefined());

      unmount();
      expect(uploadBlock(baseField.id)).toBeUndefined();
    });
  });

  // A stalled upload must not trap the person behind Continue, and a run must
  // not outlive its field and overwrite the value later (#2940 review).
  describe("cancelling a run", () => {
    const pdf = () => makeFile("doc.pdf", "application/pdf", 100);

    it("Cancel on an uploading row cancels it, unblocks Continue, and never adds the file", async () => {
      const user = userEvent.setup();
      let signal: AbortSignal | undefined;
      let finishSend: (sent: SentFile) => void = () => {};
      mockSendFile.mockImplementation((params: { signal: AbortSignal }) => {
        signal = params.signal;
        return new Promise<SentFile>((resolve) => (finishSend = resolve));
      });
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());
      await user.click(
        await screen.findByRole("button", { name: "Cancel doc.pdf" }),
      );

      expect(signal?.aborted).toBe(true);
      expect(uploadBlock(baseField.id)).toBeUndefined();
      expect(fileInput).toHaveFocus();
      await act(async () => finishSend(SENT));
      expect(mockCheckFile).not.toHaveBeenCalled();
      expect(harnessOnFileChange).not.toHaveBeenCalled();
    });

    it("Cancel on a checking row cancels the check", async () => {
      const user = userEvent.setup();
      let signal: AbortSignal | undefined;
      mockCheckFile.mockImplementation((params: { signal: AbortSignal }) => {
        signal = params.signal;
        return new Promise(() => {});
      });
      const fileInput = renderHarness();

      await user.upload(fileInput, pdf());
      await screen.findByText(/checking your file/i);
      await user.click(screen.getByRole("button", { name: "Cancel doc.pdf" }));

      expect(signal?.aborted).toBe(true);
      expect(screen.queryByText(/checking your file/i)).toBeNull();
    });

    it("cancels its runs when the field leaves the page, and never writes the value after", async () => {
      const user = userEvent.setup();
      let signal: AbortSignal | undefined;
      let finishCheck: (f: UploadedFile) => void = () => {};
      mockCheckFile.mockImplementation((params: { signal: AbortSignal }) => {
        signal = params.signal;
        return new Promise<UploadedFile>((resolve) => (finishCheck = resolve));
      });
      const { fileInput, unmount, onFileChange } = renderComponent();

      await user.upload(fileInput, pdf());
      await waitFor(() => expect(signal).toBeDefined());
      unmount();

      expect(signal?.aborted).toBe(true);
      await act(async () => finishCheck(makeUploaded("doc.pdf")));
      expect(onFileChange).not.toHaveBeenCalled();
    });
  });

  // Only a missing verdict counts as clean; a value we don't know (a typo, or
  // one AWS adds later) is treated as "couldn't check", like the API does.
  it("treats an unknown verdict as couldn't check", async () => {
    const user = userEvent.setup();
    mockCheckFile.mockResolvedValue({
      ...makeUploaded("doc.pdf"),
      scanStatus: "failed",
    });
    const fileInput = renderHarness();

    await user.upload(fileInput, makeFile("doc.pdf", "application/pdf", 100));

    expect(
      await screen.findByText(UNSCANNABLE_FILE_MESSAGE, {
        exact: false,
        selector: ".govbb-file-upload__status--error",
      }),
    ).toBeVisible();
    expect(harnessOnFileChange).not.toHaveBeenCalled();
  });

  describe("analytics (#3514)", () => {
    const calls = (event: string) =>
      mockTrackEvent.mock.calls.filter((c) => c[0] === event);

    it.each([
      ["error", () => mockSendFile.mockRejectedValue(new Error("network"))],
      ["timeout", () => mockCheckFile.mockResolvedValue("timeout")],
      [
        "infected",
        () =>
          mockCheckFile.mockResolvedValue({
            ...makeUploaded("doc.pdf"),
            scanStatus: "infected",
          }),
      ],
      [
        "unscannable",
        () =>
          mockCheckFile.mockResolvedValue({
            ...makeUploaded("doc.pdf"),
            scanStatus: "unscannable",
          }),
      ],
    ] as const)(
      "sends form-file-error with reason %s when the upload settles to it",
      async (reason, arrange) => {
        const user = userEvent.setup();
        arrange();
        const { fileInput } = renderComponent({ formId: "f1" });

        await user.upload(
          fileInput,
          makeFile("doc.pdf", "application/pdf", 100),
        );

        await waitFor(() => expect(calls("form-file-error")).toHaveLength(1));
        expect(calls("form-file-error")[0][1]).toEqual({
          form: "f1",
          category: expect.any(String),
          step: "step-1",
          field: "doc-field",
          reason,
        });
      },
    );

    it.each([
      ["a type it does not accept", makeFile("doc.txt", "text/plain", 100)],
      ["over the size limit", makeFile("big.pdf", "application/pdf", 5000)],
    ])(
      "sends form-file-error with reason rejected for a file %s",
      async (_case, file) => {
        const user = userEvent.setup({ applyAccept: false });
        const { fileInput } = renderComponent({
          formId: "f1",
          field: {
            ...baseField,
            validations: { ...baseField.validations, maxSize: { value: 1024 } },
          },
        });

        await user.upload(fileInput, file);

        await waitFor(() => expect(calls("form-file-error")).toHaveLength(1));
        expect(calls("form-file-error")[0][1]).toMatchObject({
          field: "doc-field",
          reason: "rejected",
        });
        expect(mockSendFile).not.toHaveBeenCalled();
      },
    );

    it("sends no form-file-error for a clean file", async () => {
      const user = userEvent.setup();
      const { onFileChange, fileInput } = renderComponent({ formId: "f1" });

      await user.upload(fileInput, makeFile("doc.pdf", "application/pdf", 100));

      await waitFor(() => expect(onFileChange).toHaveBeenCalled());
      expect(calls("form-file-error")).toHaveLength(0);
    });

    it("sends form-file-remove when a confirmed file is removed", async () => {
      const user = userEvent.setup();
      renderComponent({ formId: "f1", value: [makeUploaded("alpha.pdf")] });

      await user.click(
        screen.getByRole("button", { name: "Remove alpha.pdf" }),
      );

      expect(calls("form-file-remove")).toEqual([
        [
          "form-file-remove",
          {
            form: "f1",
            category: expect.any(String),
            step: "step-1",
            field: "doc-field",
          },
        ],
      ]);
    });

    it("sends no form-file-error when the person cancels a failing upload", async () => {
      const user = userEvent.setup();
      let failSend: (err: Error) => void = () => {};
      mockSendFile.mockImplementation(
        () => new Promise<SentFile>((_resolve, reject) => (failSend = reject)),
      );
      const { fileInput } = renderComponent({ formId: "f1" });

      await user.upload(fileInput, makeFile("doc.pdf", "application/pdf", 100));
      await user.click(
        await screen.findByRole("button", { name: "Cancel doc.pdf" }),
      );
      await act(async () => failSend(new Error("aborted")));

      expect(calls("form-file-error")).toHaveLength(0);
    });

    it("never sends a filename", async () => {
      const user = userEvent.setup();
      mockSendFile.mockRejectedValue(new Error("network"));
      renderComponent({ formId: "f1", value: [makeUploaded("alpha.pdf")] });

      await user.upload(
        screen.getByLabelText(/upload document/i, { selector: "input" }),
        makeFile("secret-name.pdf", "application/pdf", 100),
      );
      await waitFor(() => expect(calls("form-file-error")).toHaveLength(1));
      await user.click(
        screen.getByRole("button", { name: "Remove alpha.pdf" }),
      );

      const sent = JSON.stringify(mockTrackEvent.mock.calls);
      expect(sent).not.toContain("secret-name");
      expect(sent).not.toContain("alpha.pdf");
    });
  });
});
