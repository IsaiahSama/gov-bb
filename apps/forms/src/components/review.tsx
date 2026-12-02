import React from "react";
import { useNavigate } from "@tanstack/react-router";
import type { AnyFormApi } from "@tanstack/react-form";
import type { ClientFormStep, ClientPrimitive, FormMeta } from "@forms/types";
import { getInstanceMarker, getVisibleFields } from "@forms/lib";
import type { DateValue } from "@govtech-bb/form-types";
import { Heading, Link, SummaryList, Text } from "@govtech-bb/react";
import {
  resolveFieldLabel,
  resolveStepTitle,
} from "@govtech-bb/form-conditions";
import { resolveOptionDisplay } from "@govtech-bb/submission-summary";
import { buildStepScopedValues } from "../lib/form-builder/helpers/value-tree";
import { trackEvent } from "../lib/analytics";
import { formCategory } from "../lib/form-category";

export default function Review({
  formMeta,
  form,
  visibleSteps,
  previewToken,
  draftToken,
}: {
  formMeta: FormMeta;
  form: AnyFormApi;
  visibleSteps: ClientFormStep[];
  previewToken?: string;
  draftToken?: string;
}) {
  const navigate = useNavigate({ from: "/forms/$formId/" });

  const excludeStepIds = [
    "intro",
    "check-your-answers",
    "declaration",
    "submission-confirmation",
  ];

  // Date parts are stored as digit-strings (#815); coerce to numbers for the
  // Date constructor so leading zeros ("09") format correctly.
  const formatDate = (dateValue: DateValue) => {
    const { day, month, year } = dateValue;
    const formattedDate = new Date(Number(year), Number(month) - 1, Number(day))
      .toDateString()
      .trim()
      .replace(/^\w+\s/, ""); // Remove the day of the week from the date string
    return formattedDate;
  };

  // The href a new tab, middle-click or copied link uses. The click handler
  // keeps the whole current search; this has to carry the version tokens
  // itself, or the step opens the published form instead.
  const changeHref = (stepId: string) => {
    const params = new URLSearchParams({
      step: stepId,
      returnTo: "check-your-answers",
    });
    if (previewToken) params.set("preview", previewToken);
    if (draftToken) params.set("draft", draftToken);
    return `/forms/${formMeta.formId}?${params}`;
  };

  const handleChangeClick =
    (stepId: string) => (event: React.MouseEvent<HTMLAnchorElement>) => {
      if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      ) {
        return;
      }
      event.preventDefault();
      trackEvent("form-step-edit", {
        form: formMeta.formId,
        category: formCategory(formMeta.formId),
        step: stepId,
      });
      // returnTo brings Continue back here rather than through every later
      // step (#2812).
      void navigate({
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          step: stepId,
          returnTo: "check-your-answers",
        }),
      });
    };

  const getUploadedFileName = (fileValue: unknown): string | null => {
    if (!fileValue || typeof fileValue !== "object") return null;

    if (fileValue instanceof File) {
      return fileValue.name;
    }

    const fileName = (fileValue as { name?: unknown }).name;

    return typeof fileName === "string" && fileName.trim().length > 0
      ? fileName
      : null;
  };

  // Normalise a raw scalar to a display string, or null when it is empty.
  const emptyToNull = (value: unknown): string | null =>
    value === undefined || value === null || value === ""
      ? null
      : String(value);

  // Returns the formatted display value for a field, or null when the field
  // has no answer. File fields are the deliberate exception — they always
  // return a string (filenames or "No file selected") so their row always
  // renders. Callers filter out null/"" rows so blank fields are omitted.
  const getFieldDisplayValue = (field: ClientPrimitive): string | null => {
    const value = form.getFieldValue(field.id);

    switch (field.htmlType) {
      case "select": {
        if (!field.options) return emptyToNull(value);
        return (
          field.options
            .find((option) => option.value === value)
            ?.label.replace("Saint ", "St ") ?? null
        );
      }
      case "date": {
        if (!value) return null;
        return formatDate(value as DateValue);
      }
      case "checkbox": {
        if (!field.options) return emptyToNull(value);
        const selectedOptions = field.options.filter(
          (option) =>
            option.value === value ||
            (Array.isArray(value) && value.includes(option.value)),
        );
        return selectedOptions.length > 0
          ? selectedOptions.map((option) => option.label).join(", ")
          : null;
      }
      case "checkbox-accordion": {
        // Options live inside `groups`; share the email's lookup (#3064) so
        // Check your answers shows the same labels the MDA receives.
        if (!Array.isArray(value) || value.length === 0) return null;
        return (resolveOptionDisplay(field, value) as string[]).join(", ");
      }
      case "radio": {
        if (!field.options) return emptyToNull(value);
        return (
          field.options.find((option) => option.value === value)?.label ?? null
        );
      }
      case "file": {
        const fileNames = Array.isArray(value)
          ? value
              .map((file) => getUploadedFileName(file))
              .filter((name): name is string => name !== null) // remove nulls
          : [];

        if (fileNames.length === 0) {
          return "No file selected";
        }

        return fileNames.join(", ");
      }
      default:
        // fieldArray answers are string arrays (#2317): join the non-blank
        // entries comma-space separated, or return null (row omitted) when
        // every entry is blank — String(value) would render "Ann,Bee" and
        // turn an all-blank array into a lone "," row.
        if (Array.isArray(value)) {
          const answers = value.filter(
            (v) => v !== undefined && v !== null && v !== "",
          );
          return answers.length > 0 ? answers.map(String).join(", ") : null;
        }
        return emptyToNull(value);
    }
  };

  // Step titles may carry per-answer overrides (#871); resolve each against the
  // current values so the review heading matches what the applicant saw.
  const stepScopedValues = buildStepScopedValues(
    form.state.values as Record<string, unknown>,
  );

  return (
    <div>
      {visibleSteps
        .filter((step) => !excludeStepIds.includes(step.stepId))
        .map((step) => {
          const stepTitle = resolveStepTitle(step, stepScopedValues);
          // Compute each visible field's display value once, then drop the
          // rows that have no answer so blank fields are omitted entirely.
          // Visibility is evaluated from current form values (#737).
          // Show-hide toggles are UI controls, not answers — never a row,
          // regardless of toggle state.
          const rows = getVisibleFields(step, form)
            .filter((field) => field.htmlType !== "show-hide")
            // Content elements carry no submission value (non-field static
            // guidance) — never a summary row, regardless of value fallback.
            .filter((field) => field.htmlType !== "content")
            // ui.hidden fields (e.g. geocoded coordinates) carry data but are
            // never shown to the applicant — omit them from the summary.
            .filter((field) => !field.ui?.hidden)
            .map((field: ClientPrimitive) => ({
              field,
              value: getFieldDisplayValue(field),
            }))
            .filter(({ value }) => value !== null && value !== "");

          // #801: repeat instances beyond the first carry a marker so the
          // heading distinguishes e.g. "… — Dependent 2" from the first
          // instance. Base steps / first instances return undefined.
          const marker = getInstanceMarker(step);

          // ponytail: keep the section until SummaryList has an empty-state slot.
          return (
            <section key={step.stepId} className="govbb-summary-section">
              <div className="govbb-summary-section__header">
                <Heading as="h2" className="govbb-summary-section__title">
                  {marker ? `${stepTitle} — ${marker.text}` : stepTitle}
                </Heading>
                <Link
                  href={changeHref(step.stepId)}
                  onClick={handleChangeClick(step.stepId)}
                >
                  Change{" "}
                  <span className="govbb-visually-hidden">{stepTitle}</span>
                </Link>
              </div>
              {rows.length === 0 ? (
                <Text>No values provided</Text>
              ) : (
                <SummaryList
                  rows={rows.map(({ field, value }) => ({
                    key: resolveFieldLabel(field, stepScopedValues),
                    value,
                  }))}
                />
              )}
            </section>
          );
        })}
    </div>
  );
}
