import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import {
  resolveFieldLabel,
  resolveStepTitle,
} from "@govtech-bb/form-conditions";
import { permitWordingContract } from "./permit-wording-contract.ts";

const checkout = process.argv[2];
if (!checkout)
  throw new Error(
    "Pass the path to the pinned KFS checkout (see docs/testing/kfs-permit-wording).",
  );
const core = pathToFileURL(resolve(checkout, "packages/core/src/index.ts"));
const { createForm } = await import(core.href);
// The pinned core does not expose a text resolver. Only this design test imports its matcher.
const { matchesVisibility } = await import(
  new URL("./conditions/visibility.ts", core).href
);

test("the pilot projects one KFS match to the same permit title and label as Forms", () => {
  const baseline = { title: "About the event", label: "Name of event" };
  const locationRule = {
    when: { visibleWhen: [{ field: "isForEvent", equals: "no" }] },
    wording: { title: "About the location", label: "Name of location" },
  };
  const form = createForm({
    id: "permit",
    title: "Temporary restaurant permit",
    declaration: false,
    steps: [
      {
        id: "organiser",
        title: "Event and organiser",
        fields: [
          {
            key: "isForEvent",
            type: "radio",
            label: "Do you require this permit for an event?",
            options: [
              { label: "Yes", value: "yes" },
              { label: "No", value: "no" },
            ],
          },
        ],
      },
      {
        id: "details",
        title: baseline.title,
        fields: [{ key: "eventName", type: "text", label: baseline.label }],
      },
    ],
  });

  const details = permitWordingContract.steps.find(
    (step) => step.stepId === "event-details",
  );
  assert.ok(details);
  const nameField = details.elements.find(
    (field) => field.fieldId === "event-name",
  );
  assert.ok(nameField);

  form.setInput("isForEvent", "yes");
  form.setInput("eventName", "Market Hall");
  for (const choice of ["yes", "no", "yes"]) {
    form.setInput("isForEvent", choice);
    const { answers } = form.getActiveForm();
    const wording = matchesVisibility(locationRule.when, (key) => answers[key])
      ? locationRule.wording
      : baseline;
    assert.deepEqual(answers, { isForEvent: choice, eventName: "Market Hall" });
    const permitValues = {
      "event-organiser": { "is-for-event": answers.isForEvent },
      "event-details": { "event-name": answers.eventName },
    };
    assert.deepEqual(wording, {
      title: resolveStepTitle(details, permitValues),
      label: resolveFieldLabel(nameField, permitValues),
    });
  }
});
