import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { useState } from "react";
import { FormEditor, formSchemaToLexical, nativeDiagnosticPath } from "../forms";
import {
  applyNativeImport,
  beginNativeImport,
  DraftCanvas,
  exportNativeForm,
  FormComposer,
  prepareNativeImport,
  SourceEditor,
  useDraft,
} from "../host";
import { DraftStore } from "../persistence";
import { demoForm } from "../presets/demo";
import { govbbFormCodec, govbbFormEditor } from "../presets/govbb-form";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { Textarea } from "../ui/textarea";
import { TipProvider } from "../ui/tooltip";

/** `vite dev` only: the form canvas on the demo form, with no API or sign-in. Builds compile DEV to false. */
export const Route = createFileRoute("/form-demo")({
  ssr: false,
  beforeLoad: () => {
    if (!import.meta.env.DEV) throw notFound();
  },
  component: FormDemo,
});

function demoStore() {
  const opened = formSchemaToLexical(demoForm, govbbFormEditor);

  if (opened.status !== "ready")
    throw new Error(opened.diagnostics.map((issue) => issue.message).join("\n"));

  return new DraftStore(govbbFormCodec.encode(opened.state), govbbFormCodec);
}

function FormDemo() {
  const [store] = useState(demoStore);

  return (
    <TipProvider delay={300}>
      <main className="flex flex-col gap-4 p-4">
        <FormComposer definition={govbbFormEditor} store={store}>
          <div className="flex gap-2">
            <SourceEditor />
          </div>
          <FormJson />
          <div className="mx-auto w-full max-w-(--page-width)">
            <DraftCanvas>
              <FormEditor label="Application form" />
            </DraftCanvas>
          </div>
        </FormComposer>
      </main>
    </TipProvider>
  );
}

/** Export into the box, or paste a definition and import it: the JSON dialog's steps, without files. */
function FormJson() {
  const [editor] = useLexicalComposerContext();
  const { store } = useDraft();
  const [json, setJson] = useState("");
  const [messages, setMessages] = useState<string[]>([]);

  const exportForm = () => {
    const result = exportNativeForm(store, editor, govbbFormEditor);

    if (result.source) setJson(result.source);
    setMessages(result.diagnostics.map((issue) => issue.message));
  };

  const importForm = () => {
    const begun = beginNativeImport(store, editor);

    if (!begun.token) return setMessages([begun.error ?? "The form can't be replaced now"]);
    const pending = prepareNativeImport(json, govbbFormEditor, govbbFormCodec);

    if (pending.status !== "ready")
      return setMessages(
        pending.diagnostics.map((issue) => `${nativeDiagnosticPath(issue.path)}: ${issue.message}`),
      );
    const result = applyNativeImport(pending, begun.token, store, editor);
    setMessages(result.status === "committed" ? ["Form imported"] : [result.message]);
  };

  return (
    <details>
      <summary className="cursor-pointer text-16 font-semibold">Form JSON</summary>
      <div className="mt-2 flex gap-2">
        <Button onClick={exportForm}>Export</Button>
        <Button onClick={importForm}>Import</Button>
      </div>
      <Field label="Form definition" className="mt-2">
        <Textarea
          variant="code"
          spellCheck={false}
          className="h-64"
          value={json}
          onChange={(event) => setJson(event.target.value)}
        />
      </Field>
      <ul aria-label="JSON diagnostics" role="status" className="mt-2 text-14">
        {messages.map((message, index) => (
          <li key={index}>{message}</li>
        ))}
      </ul>
    </details>
  );
}
