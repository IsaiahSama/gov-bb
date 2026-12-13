import {
  $getEditor,
  $getRoot,
  $isElementNode,
  $parseSerializedNode,
  type LexicalNode,
  type SerializedEditorState,
  type SerializedLexicalNode,
} from "lexical";
import { createHeadlessEditor, editorDefinition, immutableData } from "@/editor";
import type { FormEditorDefinition } from "../definition";
import { resolveNativeContent, resolveNativeField } from "../native";
import type {
  FormRegistryEntry,
  FormRegistryForm,
  FormRegistryFragment,
} from "../form-registry/definition";
import { closedForm, registryDocument, validateRegistryEntry } from "../form-registry/validation";
import {
  nativeBlocks,
  nativeFormFromBlocks,
  nativeSemanticEqual,
  nativeSteps,
  remapNativeForm,
  validateFormDefinition,
  visitNativeReferences,
  type NativeIdentityMaps,
  type AnyFormBlock,
  type AnyFormDefinition,
  type AnyPlacedForm,
  type ContentBlock,
  type NativeReference,
  type NativeDiagnostic,
} from "../formats/native/schema";
import {
  nativeBlocksToSerialized,
  nativeFormToSerialized,
  serializedToNativeForm,
} from "../formats/native/native-bindings";
import { $native } from "../formats/native/native-state";
import { v2 } from "../formats/native/schema/engine";
import { claimId } from "../model/identities";
import { $formKeys, $takenIds } from "./form-nodes";

export type PreparedRegistryFragment = {
  readonly entryKey: string;
  readonly scope: "fragment" | "page";
  readonly definition: FormEditorDefinition;
  readonly nodes: readonly SerializedLexicalNode[];
  readonly blocks: readonly AnyFormBlock[];
  readonly identities: readonly string[];
  readonly externalReferences: readonly string[];
  readonly foldedQuestions: readonly string[];
};

const issued = new WeakSet<PreparedRegistryFragment>(),
  consumed = new WeakSet<PreparedRegistryFragment>();

const walk = (blocks: readonly AnyFormBlock[], callback: (block: AnyFormBlock) => void) => {
  for (const block of blocks) {
    callback(block);

    if (block.type === "question" && Array.isArray(block.hint))
      walk(
        block.hint.filter(
          (item): item is ContentBlock =>
            typeof item === "object" && "type" in item && item.type === "content",
        ),
        callback,
      );

    if (block.type === "content" && block.kind === "expandable")
      // SAFETY: Registry content is validated before traversal; live key-owner snapshots never contain expandable content.
      walk((block.config as { blocks: ContentBlock[] }).blocks, callback);
  }
};

const fail = (key: string, message: string): never => {
  throw new Error(`Registry ${key}: ${message}`);
};

function currentJSON(node: LexicalNode): SerializedLexicalNode {
  const raw = node.exportJSON();

  if ($isElementNode(node)) Object.assign(raw, { children: node.getChildren().map(currentJSON) });

  return raw;
}

function lower(
  blocks: readonly AnyFormBlock[],
  definition: FormEditorDefinition,
  folded: readonly string[],
) {
  return nativeBlocksToSerialized(blocks, definition).map((node) =>
    node.type === "question" && folded.includes(node.$?.native?.owner ?? "")
      ? {
          ...node,
          // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Registry lowering retains module-authored settings; the headless import and native export proof below validates the complete result.
          $: { ...node.$, settings: { ...(node.$?.settings as object), folded: true } },
        }
      : node,
  );
}

/**
 * Submitted keys belong to v2's key scopes, as validateFormDefinition reads them: a question's key is unique on its
 * page, a calculated value's on its repeating page or else in the form (""), beside the page keys. They are not
 * reference identities.
 */
function uniqueKeys(
  blocks: readonly AnyFormBlock[],
  occupied: Map<string, Set<string>>,
  initialScope = { question: "", calculated: "" },
): Map<string, string> {
  const keys = new Map<string, string>();

  const claim = (scope: string, blockId: string, preferred: string) => {
    const used = occupied.get(scope) ?? new Set<string>();
    occupied.set(scope, used);

    let key = preferred,
      suffix = 2;

    while (used.has(key)) key = `${preferred}-${suffix++}`;
    used.add(key);
    keys.set(blockId, key);
  };

  let scope = initialScope;

  for (const block of blocks) {
    if (block.type === "page") {
      scope = { question: block.id, calculated: block.repeat ? block.id : "" };
      claim("", block.id, block.repeat?.key ?? block.id);
    } else if (block.type === "question") claim(scope.question, block.id, v2.effectiveKey(block));
    else if (block.type === "calculated") claim(scope.calculated, block.id, v2.effectiveKey(block));
  }

  return keys;
}

function ownedKeys(form: AnyFormDefinition): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  uniqueKeys(nativeBlocks(form), result);

  return result;
}

/** Remaps a copy's identities, the references module hooks own inside their configuration included. */
function remapCopy<F extends AnyPlacedForm>(
  form: F,
  maps: NativeIdentityMaps,
  definition: FormEditorDefinition,
  check: (reference: NativeReference) => void = () => {},
): F {
  const map = (reference: NativeReference): string => {
    if (reference.kind === "context") return reference.id;
    check(reference);

    return reference.kind === "option"
      ? (maps.options?.get(reference.ownerId!)?.get(reference.id) ?? reference.id)
      : reference.kind === "list-item"
        ? (maps.listItems?.get(reference.ownerId!)?.get(reference.id) ?? reference.id)
        : (maps.blocks.get(reference.id) ?? reference.id);
  };

  visitNativeReferences(form, map);
  // Module hooks own references inside extension configuration. Opaque strings remain untouched.
  walk(nativeBlocks(form), (block) => {
    if (block.type === "question") {
      const references = resolveNativeField(block, definition)?.native?.references;

      if (references) Object.assign(block, references(block, map));
    } else if (block.type === "content") {
      const references = resolveNativeContent(block, definition)?.native?.references;

      if (references) Object.assign(block, references(block, map));
    }
  });

  return remapNativeForm(form, maps);
}

/** The entry keeps its own readable ids until insertion makes them unique in the form (#41). */
function copyDocument(entry: FormRegistryEntry, definition: FormEditorDefinition): AnyPlacedForm {
  validateRegistryEntry(entry, definition);

  const source = registryDocument(entry),
    owned = new Set<string>(),
    options = new Map<string, Map<string, string>>(),
    listItems = new Map<string, Map<string, string>>();

  walk(nativeBlocks(source), (block) => {
    owned.add(block.id);

    // A key equal to the id is no key
    if (block.type === "question" && block.key === block.id) delete block.key;

    // A ref question keeps its component's option ids, which its overrides and the form's logic name (#28)
    if (block.type === "question" && block.options && !block.component)
      options.set(
        block.id,
        new Map(block.options.map((option) => [option.id, `option-${crypto.randomUUID()}`])),
      );

    if (block.type === "content" && block.kind === "list") {
      // SAFETY: Registry validation established list.config.items, its items or a context's, before identity allocation reads item IDs.
      const { items } = block.config as {
        items: { id: string; items?: { id: string }[] }[] | { context: string };
      };

      if (Array.isArray(items))
        listItems.set(
          block.id,
          new Map(
            items
              .flatMap((item) => [item, ...(item.items ?? [])])
              .map((item) => [item.id, `item-${crypto.randomUUID()}`]),
          ),
        );
    }
  });

  const external = new Set(entry.externalReferences ?? []);

  const result = remapCopy(
    source,
    { blocks: new Map(), options, listItems },
    definition,
    (reference) => {
      if (
        !owned.has(reference.ownerId ?? reference.id) &&
        !external.has(reference.ownerId ?? reference.id)
      )
        fail(entry.key, `external reference ${reference.id} requires an explicit factory binding`);
    },
  );

  // v2 ids are kebab-case and start with a letter (#65)
  result.id = `form-${crypto.randomUUID()}`;

  return result;
}

/** Complete-form creation is host-owned; importing user JSON uses the ID-preserving converter. */
export function createRegistryForm(
  entry: FormRegistryForm,
  definition: FormEditorDefinition,
): AnyFormDefinition {
  if (entry.scope !== "form") return fail(entry.key, "choose a complete form entry");

  if (entry.externalReferences?.length)
    return fail(entry.key, "a new form cannot bind to another draft");

  const copy = copyDocument(entry, definition),
    form = nativeFormFromBlocks(copy, nativeBlocks(copy)),
    result = validateFormDefinition(form, definition.nativeCapabilities);

  if (result.status !== "ready") return fail(entry.key, result.diagnostics[0]!.message);

  return form;
}

/** Validate and lower directly before any slash trigger or document mutation. */
export function prepareRegistryEntry(
  entry: FormRegistryFragment,
  definition: FormEditorDefinition,
): PreparedRegistryFragment {
  // SAFETY: this widening keeps the runtime guard for JavaScript callers even though the TypeScript contract accepts fragments only.
  if (entry.scope === ("form" as string))
    return fail(entry.key, "complete forms must be created by the host");

  const form = copyDocument(entry, definition),
    exported = nativeFormFromBlocks(form, nativeBlocks(form));

  const proof = createHeadlessEditor(definition, nativeFormToSerialized(exported, definition), {
    prepare: false,
  });

  try {
    const diagnostics: NativeDiagnostic[] = [];

    const restored = serializedToNativeForm(
      proof.getEditorState().toJSON(),
      definition,
      diagnostics,
    );

    if (diagnostics.length || !nativeSemanticEqual(exported, restored))
      return fail(entry.key, "the installed modules cannot preserve this native definition");
  } finally {
    proof.dispose();
  }

  const blocks =
    entry.scope === "fragment" ? form.steps.flatMap((step) => step.elements) : nativeBlocks(form);

  const foldedQuestions = entry.blocks.flatMap((block, index) =>
    entry.foldedQuestions?.includes(block.id) ? [blocks[index]!.id] : [],
  );

  const nodes = lower(blocks, definition, foldedQuestions);

  const state: SerializedEditorState = {
    root: {
      type: "root",
      version: 1,
      children: nodes,
      direction: null,
      format: "",
      indent: 0,
    },
  };

  definition.validateDocument(state);
  const hydrated = createHeadlessEditor(definition, state, { prepare: false });
  let snapshot: SerializedEditorState;

  try {
    snapshot = hydrated.getEditorState().toJSON();
  } finally {
    hydrated.dispose();
  }

  const identities: string[] = [];
  walk(blocks, (block) => {
    identities.push(block.id);
  });

  const prepared: PreparedRegistryFragment = Object.freeze({
    entryKey: entry.key,
    scope: entry.scope,
    definition,
    blocks: immutableData(blocks),
    nodes: immutableData(snapshot.root.children),
    identities: Object.freeze(identities),
    externalReferences: Object.freeze([...(entry.externalReferences ?? [])]),
    foldedQuestions: Object.freeze(foldedQuestions),
  });

  issued.add(prepared);

  return prepared;
}

/** One prepared copy belongs to one configured editor and can be consumed only once. */
export function $instantiateRegistryEntry(
  prepared: PreparedRegistryFragment,
  target?: LexicalNode | null,
): LexicalNode[] {
  if (!issued.has(prepared)) return fail(prepared.entryKey, "use a prepared registry copy");

  if (editorDefinition($getEditor()) !== prepared.definition)
    return fail(prepared.entryKey, "insertion must use its prepared editor definition");

  if (consumed.has(prepared))
    return fail(prepared.entryKey, "prepare a new fragment for each insertion");

  // A page's or calculated value's id is its key too, so it also avoids the form-level keys (#42)
  const taken = $takenIds(),
    formKeys = $formKeys(),
    keyed = new Set(
      prepared.blocks.flatMap((block) =>
        block.type === "page" || block.type === "calculated" ? [block.id] : [],
      ),
    ),
    identities = new Map(
      prepared.identities.map((id) => [
        id,
        claimId(id, taken, keyed.has(id) ? formKeys : undefined),
      ]),
    );

  let destination: AnyFormDefinition | undefined;

  try {
    destination = serializedToNativeForm(
      // SAFETY: currentJSON receives the Lexical RootNode here and only replaces its children with recursively serialized children.
      { root: currentJSON($getRoot()) as SerializedEditorState["root"] },
      prepared.definition,
    );
  } catch {
    /* Legacy drafts gain native bindings through the host preparation path. */
  }

  if (prepared.externalReferences.length && !destination)
    return fail(prepared.entryKey, "external bindings require a native destination form");

  let page = target ?? $getRoot().getLastChild(),
    pageId: string | undefined;

  while (page) {
    if ($native(page).page) {
      pageId = $native(page).page!.id;
      break;
    }

    page = page.getPreviousSibling();
  }

  const destinationPage = destination?.steps.find((step) => step.id === pageId);

  const initialScope = {
    question: pageId ?? "",
    calculated: destinationPage?.repeat ? destinationPage.id : "",
  };

  // A fragment's blocks sit on a placeholder page until they join the target page
  const placeholder = prepared.scope === "fragment" ? 1 : 0;

  const template: AnyPlacedForm = {
    schemaVersion: 2,
    id: "copy",
    title: "Copy",
    mode: "application",
    locale: "en-BB",
    timeZone: "America/Barbados",
    settings: { visibility: "draft", hiddenAnswers: "retain" },
    steps: nativeSteps([
      ...(placeholder
        ? [
            {
              id: "copy",
              type: "page" as const,
              role: "questions" as const,
              title: "",
            },
          ]
        : []),
      ...structuredClone([...prepared.blocks]),
    ]),
  };

  const liveBlocks = [
    ...new Map(
      $getRoot()
        .getChildren()
        .flatMap((node) => {
          const native = $native(node),
            block = native.page ?? native.question ?? native.calculated;

          // SAFETY: These live page/question/calculated snapshots are used only by uniqueKeys, which reads identities and repeat keys, never editable labels or titles.
          return block ? [[block.id, block as AnyFormBlock] as const] : [];
        }),
    ).values(),
  ];

  const liveKeys = new Map<string, Set<string>>();
  uniqueKeys(liveBlocks, liveKeys);

  // Ids first, so a copied repeating page's keys are claimed in its own new scope. Each question takes its key
  // through the rename, so that scope can keep it.
  for (const block of nativeBlocks(template))
    if (block.type === "question") block.key = v2.effectiveKey(block);
  const renamed = remapCopy(template, { blocks: identities }, prepared.definition);

  const blocks = nativeBlocks(
    remapNativeForm(renamed, {
      blocks: new Map(),
      keys: uniqueKeys(
        nativeBlocks(renamed).slice(placeholder),
        destination ? ownedKeys(destination) : liveKeys,
        initialScope,
      ),
    }),
  ).slice(placeholder);

  if (destination) {
    const combined = nativeBlocks(destination);

    for (const id of prepared.externalReferences)
      if (!combined.some((block) => block.id === id))
        return fail(prepared.entryKey, `external binding ${id} no longer exists`);

    const start = Math.max(
      0,
      combined.findIndex((block) => block.id === pageId),
    );

    const nextPage = combined.findIndex((block, index) => index > start && block.type === "page");

    // A fragment's elements join the target page; a page entry's pages follow it
    combined.splice(nextPage < 0 ? combined.length : nextPage, 0, ...blocks);

    // An unfinished draft may not export yet: refuse only what the insertion adds to it (#65, #120). A draft that
    // fails the contract's shape parse isn't checked here, as that parse hides every other check; the problem
    // surfaces at export.
    const issues = (blocks: readonly AnyFormBlock[]) =>
      validateFormDefinition(
        closedForm(nativeFormFromBlocks(destination!, blocks)),
        prepared.definition.nativeCapabilities,
      ).diagnostics.map(({ message }) => message);

    const before = issues(nativeBlocks(destination)),
      added = issues(combined).find((message) => {
        const at = before.indexOf(message);

        if (at >= 0) before.splice(at, 1);

        return at < 0;
      });

    if (added) return fail(prepared.entryKey, added);
  }

  const nodes = lower(blocks, prepared.definition, prepared.foldedQuestions).map((node) =>
    $parseSerializedNode(node),
  );

  consumed.add(prepared);

  return nodes;
}
