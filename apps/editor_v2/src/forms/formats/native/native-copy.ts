import { $getRoot, $getState, $setState, type LexicalNode } from "lexical";
import type {
  AnyFormBlock,
  AnyPlacedForm,
  NativeScalar,
  QuestionBase,
  ContentBase,
} from "./schema/types";
import {
  remapNativeForm,
  type NativeIdentityMaps,
  type NativeReference,
} from "./schema/references";
import { v2 } from "./schema/engine";
import { autoId, claimId } from "../../model/identities";
import { normalizeNativeRichText } from "./schema/semantics";
import { resolveNativeContent, resolveNativeField } from "../../native";
import { $formDefinition } from "../../canvas/form-context";
import {
  $native,
  $setNative,
  nativeBlockId,
  statementOf,
  statementRuns,
  type NativeNodeData,
} from "./native-state";
import {
  $blockGroup,
  $formKeys,
  $isInput,
  $listRun,
  $questionKey,
  $settings,
  $takenIds,
  $typedPageTitle,
  settingsState,
} from "../../canvas/form-nodes";
import { nativeQuestionSettings } from "./native-settings";
import {
  $mentionsIn,
  $setNativeMentionReference,
  nativeReferenceState,
} from "../../mentions/mention-node";

/** A new option preserves the question's scalar type; existing option values never change. */
export function unusedOptionValue(
  preferred: NativeScalar,
  values: readonly NativeScalar[],
): NativeScalar {
  if (!values.includes(preferred)) return preferred;

  if (typeof preferred === "string") {
    let index = 2,
      value = `${preferred}-${index}`;

    while (values.includes(value)) value = `${preferred}-${++index}`;

    return value;
  }

  if (typeof preferred === "number") {
    let value = 0;

    while (values.includes(value)) value++;

    return value;
  }

  // Both boolean values may already be taken; retain an editable invalid draft rather than change answer type.
  return values.includes(!preferred) ? preferred : !preferred;
}

/** Copy only declared semantic addresses. Literal text, submitted values, and external references stay intact. */
export function $remapNativeCopies(pairs: [LexicalNode, LexicalNode][]) {
  const nodes = $getRoot().getChildren(),
    copies = new Set(pairs.map(([, copy]) => copy.getKey())),
    taken = $takenIds(),
    formKeys = $formKeys();

  const blocks = new Map<string, string>(),
    keys = new Map<string, string>();

  const options = new Map<string, Map<string, string>>(),
    listItems = new Map<string, Map<string, string>>();

  const partialQuestions = new Set<string>(),
    partialLists = new Set<string>();

  const questionDestinations = new Map<string, NonNullable<NativeNodeData["question"]>>();

  const allocateLocal = (map: Map<string, Map<string, string>>, owner: string, id: string) => {
    const entries = map.get(owner) ?? new Map<string, string>();

    // v2 ids are kebab-case and start with a letter (#65)
    if (!entries.has(id))
      entries.set(id, `${map === options ? "option" : "item"}-${crypto.randomUUID()}`);
    map.set(owner, entries);
  };

  for (const [original, copy] of pairs) {
    const state = $native(original),
      id = nativeBlockId(state);

    if (!id) continue;

    if (state.question) {
      const existing = $blockGroup(copy)
        .filter($isInput)
        .find((node) => !copies.has(node.getKey()));

      if (existing) {
        partialQuestions.add(id);
        const destination = $native(existing).question;

        if (destination) questionDestinations.set(copy.getKey(), destination);
      }
    }

    if (
      state.content?.kind === "list" &&
      state.listItem &&
      $listRun(copy).some((node) => !copies.has(node.getKey()))
    )
      partialLists.add(id);

    // A page's or calculated value's id is its key too, so it also avoids the form-level keys (#42)
    if (!blocks.has(id))
      blocks.set(
        id,
        state.question
          ? $questionKey(copy)
          : claimId(id, taken, state.page || state.calculated ? formKeys : undefined),
      );

    // Option ids are scoped to their question, so a whole ref question keeps its component's (#74)
    const keepsOptions = state.question?.component && !partialQuestions.has(id);

    if (state.question && state.option && !keepsOptions)
      allocateLocal(options, id, state.option.id);

    if (state.question && !keepsOptions)
      state.options?.forEach((option) => allocateLocal(options, id, option.id));

    if (state.content && state.listItem) allocateLocal(listItems, id, state.listItem.id);
  }

  for (const id of [...partialQuestions, ...partialLists]) blocks.delete(id);

  // A copy among a question's statements is one of them: the question's, or its copy's when that was copied too (#353).
  // A copy named as a statement starts a span only when its question was copied with it, and one outside every span
  // isn't a statement, so the blocks the author didn't touch stay as they were (#373)
  const copiedQuestions = new Set(
      nodes.map(
        (node) =>
          copies.has(node.getKey()) && $native(node).part === "label" && $native(node).owner,
      ),
    ),
    runs = statementRuns(
      nodes.map((node) => {
        const native = $native(node),
          statement = native.content && statementOf(native.content.id);

        return copies.has(node.getKey()) && statement && !copiedQuestions.has(statement.question)
          ? { ...native, content: { ...native.content!, id: "" } }
          : native;
      }),
    ),
    named = new Set<string>();

  nodes.forEach((node, index) => {
    const at = runs[index],
      { content } = $native(node),
      id = content?.id;

    if (!id || !copies.has(node.getKey()) || !blocks.has(id) || named.has(id)) return;

    if (at === undefined) {
      if (statementOf(blocks.get(id)!))
        blocks.set(id, claimId(autoId(content!.kind, "content", "content-"), taken));

      return;
    }

    const label = nodes[at]!,
      owner = $native(label).owner!,
      question = copies.has(label.getKey()) ? (blocks.get(owner) ?? owner) : owner;

    named.add(id);

    // A copy of one of its statements has a free statement id already
    if (statementOf(blocks.get(id)!)?.question !== question)
      blocks.set(id, claimId(`${question}-statements`, taken));
  });

  // v2's key scopes, as validateFormDefinition reads them: a question's key is unique on its page, a calculated
  // value's on its repeating page or else in the form ("")
  const formScope = { question: "", calculated: "" },
    scopeAt = new Map<string, typeof formScope>();

  let scope = formScope;

  for (const node of nodes) {
    const native = $native(node);

    if (native.page) {
      const id = copies.has(node.getKey())
        ? (blocks.get(native.page.id) ?? native.page.id)
        : native.page.id;

      scope = { question: id, calculated: native.page.repeat ? id : "" };
    }

    scopeAt.set(node.getKey(), scope);
  }

  const usedKeys = new Map<string, Set<string>>();

  const keySet = (scope: string) => {
    const set = usedKeys.get(scope) ?? new Set<string>();
    usedKeys.set(scope, set);

    return set;
  };

  for (const node of nodes)
    if (!copies.has(node.getKey())) {
      const state = $native(node),
        scope = scopeAt.get(node.getKey()) ?? formScope;

      if (state.question) keySet(scope.question).add(v2.effectiveKey(state.question));

      if (state.calculated) keySet(scope.calculated).add(v2.effectiveKey(state.calculated));

      if (state.page) keySet("").add(state.page.repeat?.key ?? state.page.id);
    }

  const allocateKey = (id: string, key: string, scope: string) => {
    if (keys.has(id)) return;
    const used = keySet(scope);

    let next = key,
      index = 2;

    while (used.has(next)) next = `${key}-${index++}`;
    keys.set(id, next);
    used.add(next);
  };

  for (const [original, copy] of pairs) {
    const state = $native(original),
      scope = scopeAt.get(copy.getKey()) ?? formScope;

    if (state.question && !partialQuestions.has(state.question.id))
      allocateKey(state.question.id, v2.effectiveKey(state.question), scope.question);

    if (state.page?.repeat) allocateKey(state.page.id, state.page.repeat.key, "");

    if (state.calculated?.key !== undefined)
      allocateKey(state.calculated.id, state.calculated.key, scope.calculated);
  }

  const partialValues = new Map<string, NativeScalar[]>();

  for (const [original, copy] of pairs) {
    const source = $native(original).question;

    if (!source || !partialQuestions.has(source.id)) continue;
    const id = questionDestinations.get(copy.getKey())?.id ?? source.id;

    if (partialValues.has(id)) continue;
    partialValues.set(
      id,
      nodes
        .filter((node) => !copies.has(node.getKey()) && $native(node).question?.id === id)
        .flatMap((node) => ($native(node).option ? [$native(node).option!.value] : [])),
    );
  }

  $rewriteNative(pairs, { blocks, keys, options, listItems }, questionDestinations, partialValues);
}

/** The id v2 refuses on this block, if any: a page, question, content or calculated id that isn't kebab-case. */
export function refusedId(native: NativeNodeData) {
  const id = native.logic ? undefined : nativeBlockId(native);

  return id !== undefined && !v2.idSchema.safeParse(id).success ? id : undefined;
}

/**
 * A draft from before #41, or an upgraded legacy one, can hold ids v2 refuses (a UUID, "total:staff"). Each gets a
 * readable one: a question its submitted key, which drafts kept readable, a page its title, anything else a slug of
 * its id.
 */
export function $renameRefusedIds() {
  const taken = $takenIds(),
    formKeys = $formKeys(),
    renamed = new Map<string, string>();

  for (const node of $getRoot().getChildren()) {
    const native = $native(node),
      id = refusedId(native);

    // A page's or calculated value's id is its key too, so it avoids the form-level keys, bar its own (#42)
    const own = native.page?.repeat?.key ?? native.calculated?.key,
      keys = native.page || native.calculated ? new Set(formKeys) : undefined;

    if (own) keys?.delete(own);

    if (id && !renamed.has(id))
      renamed.set(
        id,
        claimId(
          autoId(
            native.question
              ? v2.effectiveKey(native.question)
              : (native.page && $typedPageTitle(node)) || id,
            "block",
            "block-",
          ),
          taken,
          keys,
        ),
      );
  }

  $renameNativeIds(renamed);
}

/** A published form's submitted names are what MDAs and CAMS read. */
const $published = () =>
  ["public", "maintenance"].includes(
    $native($getRoot().getFirstChild()!).form?.settings.visibility ?? "",
  );

/**
 * A question's Field ID: its id is renamed with every reference to it (#41). On a draft an implicit key moves with
 * the id; on a published form the old submitted name stays, written as the key (owner's decision on #137). A key
 * that already differs from the id always stays.
 */
export function $renameQuestion(id: string, next: string) {
  if ($published())
    for (const node of $getRoot().getChildren()) {
      const question = $native(node).question;

      if (question?.id === id && question.key === undefined)
        $setNative(node, { question: { ...question, key: id } });
    }

  $renameNativeIds(new Map([[id, next]]));
}

/**
 * What a question's new id must not be: another block's id and, while its key moves with the id, another key.
 * ponytail: keys are compared across the form, not per repeat scope, so a name another repeating page submits is
 * refused too.
 */
export function $takenFieldIds(question: { id: string; key?: string }) {
  const taken = $takenIds();

  if (question.key === undefined && !$published())
    for (const node of $getRoot().getChildren()) {
      const native = $native(node);

      for (const key of [
        native.question?.id !== question.id && native.question && v2.effectiveKey(native.question),
        native.calculated?.key,
        native.page?.repeat?.key,
      ])
        if (key) taken.add(key);
    }

  // Its statements follow the new id, so it must not be one that another block's statements are named for (#353)
  const named = [...taken].flatMap((id) => statementOf(id)?.question ?? []);

  if (named.includes(question.id)) for (const id of named) taken.add(id);

  taken.delete(question.id);

  return [...taken];
}

/** Renames native ids across the form, with every reference, owner and projection that names them (#41). */
export function $renameNativeIds(blocks: ReadonlyMap<string, string>) {
  const nodes = $getRoot().getChildren(),
    taken = $takenIds(),
    questions = new Set(nodes.flatMap((node) => $native(node).question?.id ?? [])),
    renamed = new Map(blocks);

  // A question's statements are named for it, so they follow its id, each to a free one (#353)
  for (const node of nodes) {
    const id = $native(node).content?.id ?? "",
      statement = statementOf(id),
      question = statement && questions.has(statement.question) && blocks.get(statement.question);

    if (!statement || !question || renamed.has(id)) continue;
    const kept = `${question}-statements${statement.suffix}`;

    renamed.set(id, claimId(taken.has(kept) ? `${question}-statements` : kept, taken));
  }

  $rewriteNative(
    nodes.map((node) => [node, node]),
    { blocks: renamed },
  );
}

/** Writes each copy's native state from its original's through maps: ids, references, owners and projections. */
function $rewriteNative(
  pairs: [LexicalNode, LexicalNode][],
  maps: NativeIdentityMaps,
  questionDestinations = new Map<string, NonNullable<NativeNodeData["question"]>>(),
  partialValues = new Map<string, NativeScalar[]>(),
) {
  const definition = $formDefinition(),
    { blocks, options, listItems } = maps;

  const mapReference = (reference: NativeReference): string =>
    reference.kind === "context"
      ? reference.id
      : reference.kind === "option"
        ? (options?.get(reference.ownerId!)?.get(reference.id) ?? reference.id)
        : reference.kind === "list-item"
          ? (listItems?.get(reference.ownerId!)?.get(reference.id) ?? reference.id)
          : (blocks.get(reference.id) ?? reference.id);

  const remap = (block: AnyFormBlock): AnyFormBlock => {
    // A page is the envelope's page; anything else sits on a placeholder page
    const page = block.type === "page";

    const envelope: AnyPlacedForm = {
      schemaVersion: 2,
      id: "copy",
      title: "",
      mode: "application",
      locale: "en-BB",
      timeZone: "America/Barbados",
      settings: { visibility: "draft", hiddenAnswers: "retain" },
      steps: [
        page
          ? { ...block, elements: [] }
          : { id: "copy", type: "page", role: "questions", title: "", elements: [block] },
      ],
    };

    const { elements, ...step } = remapNativeForm(envelope, maps).steps[0]!;
    const remapped = page ? step : elements[0]!;

    if (remapped.type === "question")
      return (
        resolveNativeField(remapped, definition)?.native?.references?.(remapped, mapReference) ??
        remapped
      );

    if (remapped.type === "content")
      return (
        resolveNativeContent(remapped, definition)?.native?.references?.(remapped, mapReference) ??
        remapped
      );

    return remapped;
  };

  for (const [original, copy] of pairs) {
    const state = $native(original),
      next: NativeNodeData = structuredClone(state),
      destination = questionDestinations.get(copy.getKey());

    // Partial option copies join the destination question; whole-question copies retain remapped metadata.
    if (destination) next.question = structuredClone(destination);
    else if (state.question) {
      const question: QuestionBase = { ...state.question, label: "" };

      if (state.options) question.options = state.options;
      const value = remap(question);

      if (value.type === "question") {
        const { label: _, options: nativeOptions, ...metadata } = value;
        next.question = metadata;

        // A key equal to the id is no key (#41)
        if (metadata.key === metadata.id) delete next.question.key;

        // A copy of a ref writes no id or key that only the original wrote (#74)
        if (metadata.component && !original.is(copy)) {
          const { writesId: _id, writesKey: _key, ...component } = metadata.component;
          next.question.component = component;
        }

        if (nativeOptions) next.options = nativeOptions;
      }
    }

    if (state.page) {
      const value = remap({ ...state.page, title: "" });

      if (value.type === "page") {
        const { title: _, ...metadata } = value;
        next.page = metadata;
      }
    }

    if (state.content) {
      // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Copying retains opaque content configuration from the editable draft; validateFormDefinition checks it when exporting.
      const config = state.content.config as Record<string, unknown> | undefined;

      const structural =
        state.content.kind === "list"
          ? "items"
          : state.content.kind === "expandable"
            ? "blocks"
            : undefined;

      const content: ContentBase = { ...state.content, content: "" };

      if (structural) content.config = { ...config, [structural]: config?.[structural] ?? [] };
      const value = remap(content);

      if (value.type === "content") {
        const { content: _, ...metadata } = value;

        if (structural && !Object.hasOwn(config ?? {}, structural))
          // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- The remapped draft config temporarily contains a structural collection; remove only the injected property before export validation.
          delete (metadata.config as Record<string, unknown>)[structural];
        next.content = metadata;
      }
    }

    if (state.logic) {
      const logic = remap(state.logic);

      if (logic.type === "logic") next.logic = logic;
    }

    if (state.calculated) {
      const calculated = remap(state.calculated);

      if (calculated.type === "calculated") next.calculated = calculated;
    }

    if (state.form) {
      const {
        title: _,
        steps: __,
        ...form
      } = remapNativeForm({ ...state.form, title: "", steps: [] }, maps);

      next.form = form;
    }

    for (const key of ["owner", "container", "hintOwner"] as const)
      if (state[key]) next[key] = blocks.get(state[key]!) ?? state[key];

    // A copy is under a question itself only with a copy of that question (#296)
    if (state.under) next.under = blocks.get(state.under);

    if (destination) next.owner = destination.id;

    if (state.option && state.question) {
      const used = partialValues.get(destination?.id ?? state.question.id),
        value = used ? unusedOptionValue(state.option.value, used) : state.option.value;

      if (used) used.push(value);
      next.option = {
        ...state.option,
        id: options?.get(state.question.id)?.get(state.option.id) ?? state.option.id,
        value,
      };
    }

    if (state.listItem && state.content)
      next.listItem = {
        ...state.listItem,
        id: listItems?.get(state.content.id)?.get(state.listItem.id) ?? state.listItem.id,
      };

    if (Object.keys(next).length) $setNative(copy, next);

    // A Markdown reload reads a logic or calculated block back from its settings copy, so it follows too
    const widget = next.logic ?? next.calculated;

    if (widget && $settings(copy).native !== undefined)
      $setState(copy, settingsState, { ...$settings(copy), native: widget });

    if (next.question)
      $setState(copy, settingsState, {
        ...$settings(copy),
        ...nativeQuestionSettings(next.question, definition),
        ...(next.option && { optionValue: next.option.value }),
      });

    // Accordion copies need one coherent projection; the old copy hook also generates temporary option IDs.
    if (next.question?.kind === "choice" && next.options) {
      // oxlint-disable-next-line anti-slop/require-safety-comment-for-type-assertion -- Accordion copies retain the editor configuration; this projection is not proof of a valid published choice schema.
      const config = next.question.config as {
        groups?: {
          id: string;
          label: import("./schema/types").RichText;
          higherRisk?: boolean;
          optionIds: string[];
        }[];
      };

      if (config.groups) {
        const plain = (value: import("./schema/types").RichText) => {
          const text = normalizeNativeRichText(value);

          return typeof text === "string"
            ? text
            : text
                .map((part) =>
                  typeof part === "string"
                    ? part
                    : "text" in part
                      ? part.text
                      : "break" in part
                        ? "\n"
                        : "",
                )
                .join("");
        };

        const optionsById = new Map(next.options.map((option) => [option.id, option]));
        $setState(copy, settingsState, {
          ...$settings(copy),
          groups: config.groups.map((group) => {
            const settings: import("../../model/settings").Settings = {
              id: group.id,
              label: plain(group.label),
              options: group.optionIds.flatMap((id) => {
                const option = optionsById.get(id);

                return option
                  ? [{ id, label: plain(option.label), optionValue: String(option.value) }]
                  : [];
              }),
            };

            if (group.higherRisk !== undefined) settings.higherRisk = group.higherRisk;

            return settings;
          }),
        });
      }
    }

    for (const mention of $mentionsIn(copy)) {
      const reference = $getState(mention, nativeReferenceState);

      if (!reference) continue;

      const value = remap({
        id: "mention",
        type: "content",
        kind: "paragraph",
        content: [reference],
      });

      if (value.type === "content" && Array.isArray(value.content)) {
        const reference = value.content[0];

        if (
          reference &&
          typeof reference === "object" &&
          ("answer" in reference || "value" in reference || "context" in reference)
        )
          $setNativeMentionReference(mention, reference);
      }
    }
  }
}
