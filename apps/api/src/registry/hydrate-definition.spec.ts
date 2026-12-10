import type { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { hydrateDefinition } from "./hydrate-definition";
import { UnknownRefError } from "./hydrate-form";

// A definition with one questions page per element list.
const definitionWith = (...pages: v2.Element[][]): v2.FormDefinition => ({
  schemaVersion: 2,
  id: "test-form",
  title: "Test form",
  mode: "application",
  locale: "en-BB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: pages.map((elements, i) => ({
    id: `page-${i}`,
    role: "questions",
    title: `Page ${i}`,
    elements,
  })),
});

const ref = (
  name: string,
  rest: Partial<v2.ComponentRef> = {},
): v2.ComponentRef => ({
  type: "question",
  ref: `components/${name}`,
  ...rest,
});

// The elements of the first page, hydrated.
const hydrated = (...elements: v2.Element[]) =>
  hydrateDefinition(definitionWith(elements)).steps[0]!.elements;

describe("hydrateDefinition", () => {
  it("places a ref's component under the ref's id, key and visibility, its id defaulting to the component's name", () => {
    expect(
      hydrated(
        ref("email"),
        ref("email", { id: "work-email", key: "work", visible: false }),
      ),
    ).toEqual([
      {
        ...REGISTRY_COMPONENTS_V2["components/email"],
        type: "question",
        id: "email",
      },
      {
        ...REGISTRY_COMPONENTS_V2["components/email"],
        type: "question",
        id: "work-email",
        key: "work",
        visible: false,
      },
    ]);
  });

  it("applies each kind of override", () => {
    const digits = {
      type: "pattern",
      pattern: "^\\d+$",
      flags: "u",
      message: "Enter digits only",
    } as const;
    const [address, tamis, replaced, patched, money] = hydrated(
      // Scalars replace; required merges.
      ref("address", {
        overrides: {
          label: "Business address",
          hint: "Where the business operates",
          review: false,
          required: { message: "Enter the business address" },
        },
      }),
      // Validation patches by rule id: merge, remove, add.
      ref("tamis-number", {
        overrides: {
          validation: {
            minLength: { message: "Too short" },
            maxLength: null,
            digits,
          },
        },
      }),
      // Options: a list replaces, an object patches by option id.
      ref("account-type", {
        id: "replaced",
        overrides: {
          options: [{ id: "personal", label: "Personal", value: "personal" }],
        },
      }),
      ref("account-type", {
        id: "patched",
        overrides: {
          options: { savings: { label: "Savings account" }, joint: null },
        },
      }),
      // Config merges key by key.
      ref("money-bds", { overrides: { config: { prefix: "$" } } }),
    );

    expect(address).toMatchObject({
      label: "Business address",
      hint: "Where the business operates",
      review: false,
      required: { value: true, message: "Enter the business address" },
    });
    expect(tamis).toMatchObject({
      validation: [
        { id: "pattern" },
        { id: "minLength", type: "minLength", value: 10, message: "Too short" },
        { id: "digits", ...digits },
      ],
    });
    expect(replaced).toMatchObject({
      options: [{ id: "personal", label: "Personal", value: "personal" }],
    });
    expect(patched).toMatchObject({
      options: [
        { id: "checking", label: "Checking" },
        { id: "savings", label: "Savings account", value: "savings" },
        { id: "business", label: "Business" },
      ],
    });
    expect(money).toMatchObject({
      config: { width: "short", step: 0.01, prefix: "$" },
    });
  });

  // #111: what reads `review` reads it from the placed question.
  it("keeps a component's own properties a ref doesn't override", () => {
    expect(hydrated(ref("show-hide"))[0]).toMatchObject({ review: false });
  });

  it("passes inline questions and content blocks through unchanged", () => {
    const inline: v2.Element[] = [
      { type: "question", id: "nickname", label: "Nickname", kind: "text" },
      {
        type: "content",
        kind: "paragraph",
        id: "intro",
        content: "Tell us about you.",
      },
    ];
    expect(hydrated(...inline)).toEqual(inline);
  });

  it("reports every unknown ref at once, with its path", () => {
    const definition = definitionWith(
      [ref("email"), ref("not-in-registry")],
      [ref("also-missing")],
    );

    let error: unknown;
    try {
      hydrateDefinition(definition);
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(UnknownRefError);
    expect((error as UnknownRefError).unknownRefs).toEqual([
      {
        ref: "components/not-in-registry",
        path: "steps[page-0].elements[1].ref",
      },
      {
        ref: "components/also-missing",
        path: "steps[page-1].elements[0].ref",
      },
    ]);
  });

  it("never aliases the registry: changing every object it returns leaves the registry as it was", () => {
    const before = structuredClone(REGISTRY_COMPONENTS_V2);
    const definition = hydrateDefinition(
      definitionWith(
        Object.keys(REGISTRY_COMPONENTS_V2).map((name) => ({
          type: "question" as const,
          ref: name,
        })),
      ),
    );

    const scribble = (node: unknown): void => {
      if (typeof node !== "object" || node === null) return;
      Object.values(node).forEach(scribble);
      if (Array.isArray(node)) node.push("scribbled");
      else (node as Record<string, unknown>).scribbled = true;
    };
    scribble(definition);

    expect(REGISTRY_COMPONENTS_V2).toEqual(before);
  });
});
