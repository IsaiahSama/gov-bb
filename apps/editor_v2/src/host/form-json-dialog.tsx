import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ArrowDown, ArrowUp, BracketsCurly } from "@phosphor-icons/react";
import { useEffect, useRef, useState } from "react";
import { useEditorDefinition } from "@/editor/react";
import { formDefinition } from "../forms/definition";
import { createFormRuntime } from "../forms/canvas/form-runtime";
import { createFormDraftCodec } from "../forms/canvas/form-codec";
import { nativeDiagnosticPath, type NativeDiagnostic } from "../forms/formats/native/schema";
import type { DraftReplacementToken } from "../persistence/types";
import { Banner } from "../ui/banner";
import { Bar } from "../ui/bar";
import { Button } from "../ui/button";
import { Dialog } from "../ui/dialog";
import { Field } from "../ui/field";
import { Textarea } from "../ui/textarea";
import { useDraft, type DialogOutcome } from "./source-ui";
import {
  applyNativeImport,
  beginNativeImport,
  $refusedBlockName,
  exportNativeForm,
  nativeIOUnavailable,
  prepareNativeImport,
  type PendingNativeImport,
} from "./native-form-io";

function downloadJson(source: string, name: string) {
  const url = URL.createObjectURL(new Blob([source], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function FormJsonDialog() {
  const [editor] = useLexicalComposerContext();
  const definition = formDefinition(useEditorDefinition());
  const draft = useDraft();
  const [open, setOpen] = useState(false);

  const [staged, setStaged] = useState<{
    pending: PendingNativeImport;
    token?: DraftReplacementToken;
  }>();

  // An export refusal names its block on the canvas; an import's names its place in the file
  const [diagnostics, setDiagnostics] = useState<(NativeDiagnostic & { block?: string })[]>([]);
  const [outcome, setOutcome] = useState<DialogOutcome>();
  const sequence = useRef(0);
  const upload = useRef<HTMLInputElement>(null);
  const pending = staged?.pending;
  const unavailable = nativeIOUnavailable(draft.store, editor);
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger render={<Bar.Tool icon={<BracketsCurly />} label="JSON" />} />
      <Dialog.Content size="full" closeLabel="Close form JSON">
        <Dialog.Header>
          <Dialog.Title>Form JSON</Dialog.Title>
          <Dialog.Description>
            Download this form, or open a v2 form definition or v1 recipe. Review an opened file
            before applying it.
          </Dialog.Description>
        </Dialog.Header>
        {/* Child sections own their spacing. */}
        <Dialog.Body className="gap-0">
          {unavailable && (
            <p role="status" className="mb-3 text-14 text-muted">
              {unavailable}
            </p>
          )}
          <div className="mb-3 flex flex-wrap gap-2">
            <Button
              icon={<ArrowDown />}
              onClick={() => {
                const result = exportNativeForm(draft.store, editor, definition);
                setDiagnostics(
                  // The state the export read, so a refusal's block index is that state's
                  editor.getEditorState().read(
                    () =>
                      result.diagnostics.map((issue) => ({
                        ...issue,
                        block: $refusedBlockName(issue),
                      })),
                    { editor },
                  ),
                );

                if (result.source) {
                  downloadJson(result.source, "form.json");
                  setOutcome({ tone: "success", text: "Form JSON downloaded" });
                }
              }}
            >
              Download JSON
            </Button>
            <Button icon={<ArrowUp />} onClick={() => upload.current?.click()}>
              Open JSON
            </Button>
            <input
              ref={upload}
              type="file"
              accept=".json,application/json"
              aria-label="Open form JSON file"
              className="sr-only"
              tabIndex={-1}
              onChange={async (event) => {
                const input = event.currentTarget,
                  file = input.files?.[0];

                input.value = "";

                if (!file) return;
                const request = ++sequence.current;
                const begun = beginNativeImport(draft.store, editor);
                setStaged(undefined);
                setDiagnostics([]);
                setOutcome(
                  begun.error
                    ? { tone: "error", text: begun.error }
                    : { tone: "info", text: "Reading form JSON…" },
                );

                try {
                  const source = await file.text();

                  if (sequence.current !== request) return;

                  const next = prepareNativeImport(
                    source,
                    definition,
                    createFormDraftCodec(createFormRuntime(definition)),
                  );

                  setStaged({ pending: next, token: begun.token });
                  setDiagnostics(next.diagnostics);
                  setOutcome(
                    begun.error
                      ? { tone: "error", text: begun.error }
                      : next.status === "ready"
                        ? { tone: "info", text: "Ready to review and apply" }
                        : {
                            tone: "error",
                            text: "The file was retained. Correct its errors before importing it.",
                          },
                  );
                } catch {
                  if (sequence.current === request) {
                    setStaged(undefined);
                    setOutcome({
                      tone: "error",
                      text: "The file could not be read. Open it again.",
                    });
                  }
                }
              }}
            />
            {pending && (
              <Button onClick={() => downloadJson(pending.source, "original-form.json")}>
                Download opened file
              </Button>
            )}
          </div>
          {pending?.summary && (
            <p className="mb-3 text-16 font-semibold">
              {pending.summary.title} · {pending.summary.pages} pages · {pending.summary.questions}{" "}
              questions
            </p>
          )}
          {pending?.converted && (
            <Banner tone="info" title="Converted from a v1 recipe" className="mb-3">
              <p>
                {pending.status === "ready"
                  ? "Apply it to edit it here. Download JSON then writes it as a v2 form definition."
                  : "The canvas can't open the converted form yet. The places below are in the converted form."}
              </p>
              {pending.converted.renames.length > 0 && (
                <ul aria-label="Changed ids" className="mt-1 list-disc pl-5">
                  {pending.converted.renames.map((rename, index) => (
                    <li key={index}>
                      {rename.what === "question"
                        ? `Question ${rename.fieldId} on page ${rename.stepId} is now ${rename.id}`
                        : `Option ${rename.value} of ${rename.fieldId} on page ${rename.stepId} has the id ${rename.id}`}
                    </li>
                  ))}
                </ul>
              )}
            </Banner>
          )}
          {pending && (
            <Field label="Opened form JSON" className="flex-1">
              <Textarea
                readOnly
                value={pending.source}
                spellCheck={false}
                className="min-h-32 flex-1 resize-none bg-grey-10 p-3 font-mono leading-6"
              />
            </Field>
          )}
          {diagnostics.length > 0 && (
            <ul
              aria-label="JSON diagnostics"
              className="my-3 max-h-48 overflow-y-auto text-14 text-error"
            >
              {diagnostics.map((issue, index) => (
                <li key={`${issue.code}:${index}`}>
                  {issue.block ?? nativeDiagnosticPath(issue.path)}: {issue.message}
                </li>
              ))}
            </ul>
          )}
          {/* What came of it, done or failed, each in its own tone */}
          {outcome && (
            <Banner tone={outcome.tone} className="mt-3">
              {outcome.text}
            </Banner>
          )}
        </Dialog.Body>
        <Dialog.Actions>
          <Button
            variant="accent"
            size="md"
            disabled={pending?.status !== "ready" || !staged?.token || !!unavailable}
            onClick={() => {
              if (!staged?.token) return;
              const result = applyNativeImport(staged.pending, staged.token, draft.store, editor);
              setOutcome(
                result.status !== "committed"
                  ? { tone: "error", text: result.message }
                  : {
                      tone: "success",
                      text: "Form imported. Undo returns to your previous form.",
                    },
              );

              if (result.status === "committed") setStaged(undefined);
            }}
          >
            Apply import
          </Button>
        </Dialog.Actions>
      </Dialog.Content>
    </Dialog.Root>
  );
}
