import type { JSX } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { FieldViewModel } from "@forms/types";
import { ShowHide } from "@govtech-bb/react";

// Renders a non-field content block. Called directly by FieldRenderer, outside
// the TanStack <form.Field> wrapper, so it holds no value and is never
// validated or submitted. Markdown matches the confirmation-copy renderer:
// remark-gfm only, no rehype-raw (raw HTML stays escaped).
export function renderContentElement(field: FieldViewModel): JSX.Element {
  const body = (
    <ReactMarkdown remarkPlugins={[remarkGfm]}>
      {field.content ?? ""}
    </ReactMarkdown>
  );

  switch (field.variant) {
    case "inset":
      return (
        <div className="govbb-inset-text govbb-prose wrap-anywhere">{body}</div>
      );
    // Amber lead-time / risk callout. The glyph is decorative, so assistive
    // tech gets the word instead — same split as ErrorMessage's "Error:".
    case "warning":
      return (
        <div className="govbb-warning-text">
          <span className="govbb-warning-text__icon" aria-hidden="true">
            !
          </span>
          <span className="govbb-visually-hidden">Warning:</span>
          <div className="govbb-prose wrap-anywhere">{body}</div>
        </div>
      );
    case "details":
      return (
        <ShowHide summary={field.summary ?? field.label}>
          <div className="govbb-prose wrap-anywhere">{body}</div>
        </ShowHide>
      );
    case "text":
    default:
      return (
        <div className="govbb-content-text govbb-prose wrap-anywhere">
          {body}
        </div>
      );
  }
}
