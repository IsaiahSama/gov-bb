import { $getRoot } from "lexical";
import type { FormModule } from "../field";
import {
  FormTitleNode,
  PageTitleNode,
  PageDescriptionNode,
  $normalizePages,
} from "../canvas/form-nodes";
import { defineRenderer, defineSlot } from "@/editor/react";
import { formInsertionAction } from "../canvas/insertion-action";
import { $normalizePageHeads, registerPageHeads } from "./form-page-headings";
import { PageBreak } from "./form-page-presentation";
import { PageButtons } from "./form-page-buttons";
import { pageEntries, PageInsertionPreview } from "./form-page-insertion";
import { validatePageNode } from "../canvas/page-settings";

export function $normalizePageStructure() {
  const root = $getRoot();
  $normalizePages(root);
  $normalizePageHeads(root);
}

export const PagesModule = (): FormModule => ({
  key: "form-pages",
  requires: ["form", "form-repetition"],
  provides: ["form-pages"],
  nativeCapabilities: {
    pageRoles: ["questions", "review", "declaration", "confirmation", "result"],
  },
  nodes: [FormTitleNode, PageTitleNode, PageDescriptionNode].map((node) => ({
    type: node.getType(),
    node,
    validate: node === FormTitleNode ? validatePageNode : undefined,
  })),
  structural: [
    {
      storage: {
        type: "widget",
        property: "widget",
        value: "page-break",
        defaultValue: "page-break",
      },
      containerClassName:
        "data-page-button:mt-[calc(var(--form-gap)_+_0.5rem_+_var(--form-control))]",
    },
  ],
  actions: pageEntries.map((entry, index) =>
    formInsertionAction(
      entry,
      "Layout blocks",
      3000 + index,
      <PageInsertionPreview entry={entry} />,
    ),
  ),
  renderers: [defineRenderer("widget:page-break", PageBreak)],
  slots: [defineSlot("form-page-buttons", "form.canvas-after", PageButtons)],
  registrations: [{ key: "page-headings", phase: "browser", register: registerPageHeads }],
  $normalizeInitial: $normalizePageStructure,
});
