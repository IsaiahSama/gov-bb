import {
  canonicalizeRecipe,
  serializeRecipe,
  serviceContractRecipeSchema,
  v2,
} from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { BUILTIN_REGISTRY, REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import { sendsToCams } from "../submissions/processors/webhook-mapping";
import { parseV2Definition } from "./recipe-file-loader.service";
import {
  readRecipeFolder,
  v2Pages,
  type RecipeFile,
  type RecipeFolder,
} from "./__fixtures__/recipe-folder";

// Guards the invariants RecipeFileLoaderService relies on. Recipes are flat
// `recipes/{formId}.json` files (versioning retired, #1196); the loader parses
// each with serviceContractRecipeSchema and requires formId === filename. A
// recipe that violates an invariant is dropped at boot (logged, not served) —
// and refs only resolve later at serve time via RegistryService.hydrateForm,
// so an unresolvable ref is a serve-time failure. The CI build/test gate does
// NOT boot the API, so without this test a bad recipe ships and only fails in
// production. This spec re-creates those checks over the real files. See #2075,
// #222.
//
// A file may hold a v2 definition (#97). Each rule reads both formats where
// it still applies, and fails when broken on a v1 recipe and a v2 definition
// (the cases at the end).
const folder = readRecipeFolder();
const recipeFiles = [...folder.v1, ...folder.v2];

// Loose structural views of a parsed recipe — the union of component/block
// elements doesn't narrow on a ref-prefix check, so we read fields defensively.
type Element = {
  ref: string;
  overrides?: { fieldId?: string } & Record<string, unknown>;
};
type Step = { stepId: string; elements?: Element[] };

// The *authored* fieldIds a recipe element introduces: a component that
// overrides its fieldId contributes `overrides.fieldId`; a block contributes
// its `overrides` keys (each a child fieldId). Elements that don't override
// (relying on the registry default fieldId) contribute nothing here — the
// duplicate check below therefore covers authored ids only, not registry
// defaults. Resolving defaults would mean expanding every ref against the
// registry, which is out of scope for this invariant guard.
function elementAuthoredFieldIds(el: Element): string[] {
  if (el.ref.startsWith("blocks/")) {
    return Object.keys(el.overrides ?? {});
  }
  const id = el.overrides?.fieldId;
  return id ? [id] : [];
}

// Re-creates the loader's boot invariants (schema + formId===filename) plus the
// serve-time ref-resolution check, and asserts id uniqueness. Returns a list of
// human-readable problems ([] means the recipe is sound). Factored out so the
// negative tests below can feed it deliberately-malformed recipes.
function checkRecipe(fileFormId: string, raw: unknown): string[] {
  // A v2 definition gets the loader's own checks (#49): its schema, its id
  // against the file name, and the definition validator, which resolves
  // every ref and holds every id unique across the form.
  if (v2.formSchemaVersion(raw) === 2) {
    try {
      parseV2Definition(raw, fileFormId, `${fileFormId}.json`);
      return [];
    } catch (error) {
      return [(error as Error).message];
    }
  }
  const problems: string[] = [];

  const parsed = serviceContractRecipeSchema.safeParse(raw);
  if (!parsed.success) {
    problems.push(`${fileFormId}.json: schema validation failed`);
    return problems; // structural checks below need a valid shape
  }
  const recipe = parsed.data as unknown as { formId: string; steps: Step[] };

  if (recipe.formId !== fileFormId) {
    problems.push(
      `${fileFormId}.json: formId "${recipe.formId}" != filename "${fileFormId}"`,
    );
  }

  const seenStepIds = new Set<string>();
  for (const step of recipe.steps) {
    if (seenStepIds.has(step.stepId)) {
      problems.push(`${fileFormId}.json: duplicate stepId "${step.stepId}"`);
    }
    seenStepIds.add(step.stepId);

    const seenFieldIds = new Set<string>();
    for (const el of step.elements ?? []) {
      // Ref resolution against the builtin registry only. The production
      // resolver (RegistryService.resolve) also resolves DB-backed custom
      // components at serve time, which this spec can't see — no current recipe
      // uses one (the positive test passes), but if one is added this check
      // would flag it and need a builtin-namespace guard.
      if (!(el.ref in BUILTIN_REGISTRY)) {
        problems.push(
          `${fileFormId}.json: step "${step.stepId}" has unresolvable ref "${el.ref}"`,
        );
      }
      for (const fieldId of elementAuthoredFieldIds(el)) {
        if (seenFieldIds.has(fieldId)) {
          problems.push(
            `${fileFormId}.json: step "${step.stepId}" has duplicate fieldId "${fieldId}"`,
          );
        }
        seenFieldIds.add(fieldId);
      }
    }
  }

  return problems;
}

it("every recipe file parses, matches its filename, has unique stepIds and authored fieldIds, and resolves every ref", () => {
  const recipes = recipeFiles;

  // Guards against the regression this spec is fixing (#2075): if the scan ever
  // finds nothing again, the invariant checks below pass vacuously.
  expect(recipes.length).toBeGreaterThan(0);

  const problems = recipes.flatMap((r) => checkRecipe(r.formId, r.raw));
  expect(problems).toEqual([]);
});

// A required National ID field next to a "use passport number instead" show-hide
// toggle must relax its required validation when the toggle is on (optionalIf),
// or a citizen without a National ID can never submit. See #761.
function passportProblems({ v1, v2: definitions }: RecipeFolder): string[] {
  type Behaviour = { type: string; targetFieldId?: string };
  type OverrideEl = {
    ref?: string;
    overrides?: {
      fieldId?: string;
      label?: string;
      hint?: string;
      behaviours?: Behaviour[];
      validations?: { required?: { value?: boolean } };
    };
  };
  type OverrideStep = { stepId: string; elements?: OverrideEl[] };

  const problems: string[] = [];

  for (const { formId: fileFormId, raw } of v1) {
    const recipe = serviceContractRecipeSchema.parse(raw) as unknown as {
      steps: OverrideStep[];
    };

    for (const step of recipe.steps) {
      const elements = step.elements ?? [];
      const passportToggleIds = elements
        .filter(
          (e) =>
            e.ref === "components/show-hide" &&
            /passport/i.test(
              `${e.overrides?.label ?? ""} ${e.overrides?.hint ?? ""}`,
            ),
        )
        .map((e) => e.overrides?.fieldId)
        .filter((id): id is string => Boolean(id));
      if (passportToggleIds.length === 0) continue;

      for (const e of elements) {
        if (e.ref !== "components/national-id-number") continue;
        if (e.overrides?.validations?.required?.value !== true) continue;
        const optionalIfTargets = (e.overrides?.behaviours ?? [])
          .filter((b) => b.type === "optionalIf")
          .map((b) => b.targetFieldId);
        if (
          !optionalIfTargets.some((t) => t && passportToggleIds.includes(t))
        ) {
          problems.push(
            `${fileFormId}.json: step "${step.stepId}" field "${e.overrides?.fieldId}" is required next to passport toggle(s) [${passportToggleIds.join(", ")}] but has no optionalIf targeting one`,
          );
        }
      }
    }
  }

  // v2: an optionalIf is a rule setting the field's `required` to false
  // when the toggle is on (#72).
  for (const { file, raw } of definitions) {
    const { logic = [] } = v2.formDefinitionSchema.parse(raw);
    for (const step of v2Pages(raw)) {
      const passportToggleIds = step.elements
        .filter(
          (e) =>
            e.ref === "components/show-hide" &&
            /passport/i.test(`${e.label ?? ""} ${e.hint ?? ""}`),
        )
        .map((e) => e.fieldId);
      if (passportToggleIds.length === 0) continue;

      for (const e of step.elements) {
        if (e.ref !== "components/national-id-number") continue;
        if (e.validations.required?.value !== true) continue;
        const relaxed = logic.some(
          ({ when, actions }) =>
            actions.some(
              (a) =>
                a.type === "setRequired" &&
                a.target === e.fieldId &&
                a.value === false,
            ) &&
            passportToggleIds.some((t) =>
              JSON.stringify(when).includes(`"answer":"${t}"`),
            ),
        );
        if (!relaxed) {
          problems.push(
            `${file}: page "${step.stepId}" question "${e.fieldId}" is required next to passport toggle(s) [${passportToggleIds.join(", ")}] but no rule makes it optional when one is on`,
          );
        }
      }
    }
  }

  return problems;
}

it("recipes pair passport show-hide toggles with optionalIf on the National ID field", () => {
  expect(recipeFiles.length).toBeGreaterThan(0);
  expect(passportProblems(folder)).toEqual([]);
});

// A catchment-routed form is routed to exactly one polyclinic, so its
// confirmation copy must show only that clinic's contact details — via the
// shared `{polyclinicContact}` token, whose fallback restores the full list
// when nothing resolves. The seven-clinic list used to be hardcoded into every
// one of these recipes (#254); the risk now is a new EHO form authored by
// copy-pasting an older `## Contact` section and bringing it back, which would
// regress on that form alone and silently. Nothing else in the gate would
// notice, so this pins it.
function polyclinicContactProblems({
  v1,
  v2: definitions,
}: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    const recipe = raw as {
      catchmentRouting?: unknown;
      steps?: { markdownContent?: string }[];
    };
    if (!recipe.catchmentRouting) continue;

    const body = (recipe.steps ?? [])
      .map((step) => step.markdownContent ?? "")
      .join("\n");

    // A routed form must not carry any clinic's phone number — the routed one
    // included, since it arrives through the token, not the authored copy.
    const phones = body.match(/tel:\+1246\d+/g);
    if (phones) {
      problems.push(
        `${file}: hardcodes contact number(s) [${[...new Set(phones)].join(", ")}] — use {polyclinicContact}`,
      );
    }
    if (body.includes("## Contact") && !body.includes("{polyclinicContact}")) {
      problems.push(
        `${file}: has a ## Contact section without {polyclinicContact}`,
      );
    }
  }

  // v2: the routing is the CAMS connector's (#82), the copy is content
  // blocks, and the token is a `{ context: "polyclinicContact" }` reference.
  for (const { file, raw } of definitions) {
    const { steps, processors = [] } = v2.formDefinitionSchema.parse(raw);
    if (!processors.some((p) => p.type === "cams" && p.config.catchmentRouting))
      continue;

    const body = JSON.stringify(steps);
    const phones = body.match(/tel:\+1246\d+/g);
    if (phones) {
      problems.push(
        `${file}: hardcodes contact number(s) [${[...new Set(phones)].join(", ")}] — use {polyclinicContact}`,
      );
    }
    const contactHeading = steps.some(({ elements }) =>
      elements.some(
        (e) =>
          e.type === "content" &&
          e.kind === "heading" &&
          e.content === "Contact",
      ),
    );
    if (contactHeading && !body.includes('"context":"polyclinicContact"')) {
      problems.push(
        `${file}: has a Contact heading without {polyclinicContact}`,
      );
    }
  }

  return problems;
}

it("catchment-routed recipes use {polyclinicContact}, never hardcoded contact details", () => {
  expect(polyclinicContactProblems(folder)).toEqual([]);
});

// `catchmentRouting` names the fields the submission routes on, as
// "stepId.fieldId". Nothing else checks those paths resolve: a path left
// pointing at a renamed or deleted step (e.g. a stale form-builder republish
// restoring an old step, #2409) makes every submission fall back to "your local
// polyclinic", so the MDA is never emailed, and CI stays green. The step must
// also be unconditional, or a branch that skips it is never routed (#2857 F18).
function routingProblems({ v1, v2: definitions }: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    const recipe = raw as {
      catchmentRouting?: Record<string, string>;
      steps: (Step & { behaviours?: { type: string }[] })[];
    };
    if (!recipe.catchmentRouting) continue;

    for (const fieldPath of Object.values(recipe.catchmentRouting)) {
      const [stepId, fieldId] = fieldPath.split(".");
      const step = recipe.steps.find((s) => s.stepId === stepId);
      if (!step?.elements?.some((el) => el.overrides?.fieldId === fieldId)) {
        problems.push(`${file}: ${fieldPath} resolves to no field`);
      } else if (step.behaviours?.some((b) => b.type === "stepConditionalOn")) {
        problems.push(`${file}: ${fieldPath} is on a conditional step`);
      }
    }
  }

  // v2: the CAMS connector names question ids (#82). A page that starts
  // hidden is conditional; the definition validator, which checkRecipe runs,
  // also refuses a parish a rule can hide (catchment-target).
  for (const { file, raw } of definitions) {
    const { processors = [] } = v2.formDefinitionSchema.parse(raw);
    const pages = v2Pages(raw);
    for (const p of processors) {
      if (p.type !== "cams" || !p.config.catchmentRouting) continue;
      for (const id of Object.values(p.config.catchmentRouting)) {
        const page = pages.find((s) =>
          s.elements.some((e) => e.fieldId === id),
        );
        if (!page) {
          problems.push(`${file}: ${id} resolves to no question`);
        } else if (!page.visible) {
          problems.push(`${file}: ${id} is on a conditional page`);
        }
      }
    }
  }

  return problems;
}

it("catchmentRouting paths point at a field on an unconditional step", () => {
  expect(routingProblems(folder)).toEqual([]);
});

// The declaration step holds only the confirmation checkbox (ADR 0070). A name
// or date field there repeats what the form already has: the applicant's name
// is asked on an earlier step and every submission is timestamped. #2166
// removed such dates from 34 recipes, but a form-builder publish or a
// hand-edited content review can bring them back, hidden or not, so pin it.
function declarationProblems({ v1, v2: definitions }: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    for (const step of (raw as { steps: Step[] }).steps) {
      if (step.stepId !== "declaration") continue;
      for (const el of step.elements ?? []) {
        const component = el.ref.replace(/^components\//, "");
        const fieldId = el.overrides?.fieldId ?? component;
        if (/name|date/.test(component) || /name|date/.test(fieldId)) {
          problems.push(`${file}: declaration has "${fieldId}" (${el.ref})`);
        }
      }
    }
  }

  // v2: the declaration page by its role; an inline question's kind stands
  // in for the component.
  for (const { file, raw } of definitions) {
    for (const step of v2Pages(raw)) {
      if (step.role !== "declaration") continue;
      for (const el of step.elements) {
        const component = el.ref?.replace(/^components\//, "") ?? el.kind;
        if (/name|date/.test(component) || /name|date/.test(el.fieldId)) {
          problems.push(
            `${file}: declaration has "${el.fieldId}" (${el.ref ?? el.kind})`,
          );
        }
      }
    }
  }

  return problems;
}

it("declaration steps ask for no name or date", () => {
  expect(declarationProblems(folder)).toEqual([]);
});

// `nextSteps` was retired (#2442): the serving path (hydrateStep) never carried
// it to citizens, so confirmation copy authored there was silently dropped. All
// of it moved to `markdownContent`, which renders. Reject any recipe that
// reintroduces the dead field so the copy can never go dark again. A v2 page's
// schema is strict, so checkRecipe reports one with a nextSteps.
function nextStepsProblems({ v1 }: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    // Read steps defensively: a malformed recipe (no steps array) is the
    // "every recipe file parses" test's job to report, not ours to throw on.
    const steps = (raw as { steps?: unknown }).steps;
    if (!Array.isArray(steps)) continue;
    for (const step of steps as (Step & { nextSteps?: unknown })[]) {
      if (step.nextSteps !== undefined) {
        problems.push(
          `${file}: step "${step.stepId}" has the retired nextSteps field — author confirmation copy in markdownContent instead`,
        );
      }
    }
  }

  return problems;
}

it("no recipe uses the retired nextSteps field (#2442)", () => {
  expect(nextStepsProblems(folder)).toEqual([]);
});

// A form that sends to case management (CaMS) must NOT also email
// `catchment.mdaEmail`. Once CaMS is the destination (reviewers see the case
// there) that per-polyclinic MDA notification is redundant — and it was the
// citizen-PII leak in #3962: every `catchment_contact` row was seeded with the
// shared test address (`testing@govtech.bb`, migration #2353), so an unupdated
// row *resolved* to it and the notification was SENT there. (It is not a
// default-inbox fallback — the catchment path has none; an unresolved recipient
// fails NO_RECIPIENT and sends nothing. The `config.mdaEmail` path is the one
// with a default-inbox fallback, so this check is scoped to `catchment.mdaEmail`
// and does not touch a `config.mdaEmail` form like the science camp.) A v2
// email can't send to `catchment.mdaEmail`: its recipient schema has no such
// value (v2/processors.ts), so this reads v1 recipes only.
function camsEmailProblems({ v1 }: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    const processors = (raw as { processors?: unknown }).processors;
    if (!Array.isArray(processors)) continue;
    // Same "sends to CaMS" definition the runtime uses (trackable, #2587).
    if (!sendsToCams(processors as { type: string; config?: unknown }[]))
      continue;

    const emailsCatchmentInbox = processors.some(
      (p) =>
        (p as { type?: string }).type === "email" &&
        (p as { config?: { recipientField?: unknown } }).config
          ?.recipientField === "catchment.mdaEmail",
    );
    if (emailsCatchmentInbox) {
      problems.push(
        `${file}: sends to CaMS but also emails catchment.mdaEmail — the case goes to CaMS, so this notification is redundant and carried citizen PII to the seeded shared inbox (#3962)`,
      );
    }
  }

  return problems;
}

it("a recipe that sends to CaMS does not also email catchment.mdaEmail (#3962)", () => {
  expect(camsEmailProblems(folder)).toEqual([]);
});

// Telephone questions follow one pattern (#2917): the registry sets the hint
// and the "not valid" error, and every "required" error reads
// "{label} is required". The tests below stop recipes drifting from it.
const TELEPHONE_COMPONENTS =
  /^(telephone|generic-tel|mobile-telephone|home-telephone|work-telephone|contact-telephone)$/;

type Rule = { value?: unknown; error?: string };
type TelephoneOverride = {
  label?: string;
  hint?: unknown;
  validations?: Record<string, Rule | undefined>;
};

// Every telephone field a step authors, as [component, override]. A component
// carries its override in `overrides`; a block carries one override object per
// child, keyed by the child's fieldId — which for these children is the
// component name. A block child without an override is the registry default.
function telephoneFields(step: Step): [string, TelephoneOverride][] {
  return (step.elements ?? [])
    .flatMap((el): [string, unknown][] =>
      el.ref.startsWith("blocks/")
        ? Object.entries(el.overrides ?? {})
        : [[el.ref.replace(/^components\//, ""), el.overrides ?? {}]],
    )
    .filter(([component]) => TELEPHONE_COMPONENTS.test(component))
    .map(([component, override]) => [component, override as TelephoneOverride]);
}

// v2: every telephone question placed, as [page id, question]: a ref to one of
// the components above, or an inline phone question (a v1 generic-tel).
const TELEPHONE_V2 = REGISTRY_COMPONENTS_V2["components/telephone"];
const TELEPHONE_HINT_V2 =
  "hint" in TELEPHONE_V2 ? TELEPHONE_V2.hint : undefined;
const v2TelephoneFields = (raw: unknown) =>
  v2Pages(raw).flatMap((step) =>
    step.elements
      .filter((e) =>
        e.ref
          ? TELEPHONE_COMPONENTS.test(e.ref.replace(/^components\//, ""))
          : e.kind === "phone",
      )
      .map((e) => [step.stepId, e] as const),
  );

// A recipe may override the hint only to add context the service needs — never
// to restate a different example number, which is how the hints drifted apart.
// A v2 question holds its hint placed, so the registry's own passes.
function telephoneHintProblems({
  v1,
  v2: definitions,
}: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    for (const step of (raw as { steps: Step[] }).steps) {
      for (const [, { hint }] of telephoneFields(step)) {
        if (/\d/.test(String(hint ?? ""))) {
          problems.push(`${file}: step "${step.stepId}" hint "${hint}"`);
        }
      }
    }
  }

  for (const { file, raw } of definitions) {
    for (const [stepId, { hint }] of v2TelephoneFields(raw)) {
      if (hint !== TELEPHONE_HINT_V2 && /\d/.test(hint ?? "")) {
        problems.push(`${file}: page "${stepId}" hint "${hint}"`);
      }
    }
  }

  return problems;
}

it("telephone hint overrides add context, never a different example number", () => {
  expect(telephoneHintProblems(folder)).toEqual([]);
});

// The error summary uses each message as its link text, so a "required" error
// must name the field as labelled. An override replaces the whole rule, so a
// `required` override without the matching error is caught here too.
function telephoneErrorProblems({
  v1,
  v2: definitions,
}: RecipeFolder): string[] {
  const problems: string[] = [];

  for (const { file, raw } of v1) {
    for (const step of (raw as { steps: Step[] }).steps) {
      for (const [component, override] of telephoneFields(step)) {
        const base = BUILTIN_REGISTRY[`components/${component}`] as {
          label: string;
          validations?: Record<string, Rule | undefined>;
        };
        const label = override.label ?? base.label;
        const where = `${file}: step "${step.stepId}" "${label}"`;
        if (override.validations?.phone) {
          problems.push(`${where} overrides the phone rule`);
        }
        const required =
          override.validations?.required ?? base.validations?.required;
        if (
          required?.value === true &&
          required.error !== `${label} is required`
        ) {
          problems.push(`${where} has required error "${required.error}"`);
        }
      }
    }
  }

  // v2: the placed question's own label, required rule and phone rule.
  const phoneError =
    "validation" in TELEPHONE_V2
      ? TELEPHONE_V2.validation?.find(({ id }) => id === "phone")?.message
      : undefined;
  for (const { file, raw } of definitions) {
    for (const [stepId, { label, validations }] of v2TelephoneFields(raw)) {
      const where = `${file}: page "${stepId}" "${label}"`;
      if (validations.phone?.error !== phoneError) {
        problems.push(`${where} overrides the phone rule`);
      }
      const required = validations.required;
      if (
        required?.value === true &&
        required.error !== `${label} is required`
      ) {
        problems.push(`${where} has required error "${required.error}"`);
      }
    }
  }

  return problems;
}

it("telephone errors name the field's label and keep the registry's phone message", () => {
  expect(telephoneErrorProblems(folder)).toEqual([]);
});

// Proves the net actually catches malformed recipes (#2075 acceptance criteria)
// without polluting the real recipes/ set: each synthetic recipe is a mutation
// of a real, valid one, and asserts the *specific* problem is reported so a
// case can't pass for the wrong reason.
describe("checkRecipe rejects malformed recipes", () => {
  // Pick a recipe that actually has steps rather than relying on readdir
  // ordering — the mutation cases below index into steps.
  const base: RecipeFile =
    folder.v1.find((r) => {
      const steps = (r.raw as { steps?: unknown[] }).steps;
      return Array.isArray(steps) && steps.length > 0;
    }) ?? folder.v1[0];
  const clone = () => structuredClone(base.raw) as Record<string, unknown>;

  it("passes the untouched real recipe", () => {
    expect(checkRecipe(base.formId, base.raw)).toEqual([]);
  });

  it("fails on a schema violation (missing required field)", () => {
    const r = clone();
    delete r.title;
    expect(
      checkRecipe(base.formId, r).some((p) =>
        p.includes("schema validation failed"),
      ),
    ).toBe(true);
  });

  it("fails on a filename / formId mismatch", () => {
    expect(
      checkRecipe("a-different-name", clone()).some((p) =>
        p.includes("!= filename"),
      ),
    ).toBe(true);
  });

  it("fails on an unresolvable ref", () => {
    const r = clone() as { steps: Step[] };
    r.steps[0].elements = [
      ...(r.steps[0].elements ?? []),
      { ref: "components/this-component-does-not-exist" },
    ];
    expect(
      checkRecipe(base.formId, r).some((p) => p.includes("unresolvable ref")),
    ).toBe(true);
  });

  it("fails on a duplicate stepId", () => {
    const r = clone() as { steps: Step[] };
    r.steps = [...r.steps, structuredClone(r.steps[0])];
    expect(
      checkRecipe(base.formId, r).some((p) => p.includes("duplicate stepId")),
    ).toBe(true);
  });

  it("fails on a duplicate fieldId within a step", () => {
    const r = clone() as { steps: Step[] };
    // Find a step with an authored component fieldId and duplicate that element.
    const step = r.steps.find((s) =>
      (s.elements ?? []).some(
        (e) => e.ref.startsWith("components/") && e.overrides?.fieldId,
      ),
    );
    expect(step).toBeDefined();
    const dup = step!.elements!.find(
      (e) => e.ref.startsWith("components/") && e.overrides?.fieldId,
    )!;
    step!.elements = [...step!.elements!, structuredClone(dup)];
    expect(
      checkRecipe(base.formId, r).some((p) => p.includes("duplicate fieldId")),
    ).toBe(true);
  });
});

// A real recipe that converts whole, and its v2 definition from the recipe
// converter (#31): no recipe file is v2 yet, so the v2 cases start here.
const FIXTURE = "apply-for-funeral-embalmer-licence";
const v1Fixture = folder.v1.find(({ formId }) => formId === FIXTURE)!;
const v2Fixture: RecipeFile = {
  ...v1Fixture,
  raw: convertRecipe(serviceContractRecipeSchema.parse(v1Fixture.raw))
    .definition,
};

describe("checkRecipe rejects malformed v2 definitions", () => {
  const { formId } = v2Fixture;
  const broken = (change: (definition: v2.FormDefinition) => void) => {
    const definition = structuredClone(v2Fixture.raw) as v2.FormDefinition;
    change(definition);
    return checkRecipe(formId, definition).join("\n");
  };

  it("passes the untouched definition", () => {
    expect(checkRecipe(formId, v2Fixture.raw)).toEqual([]);
  });

  it.each([
    [
      "a schema violation (missing title)",
      (d: Partial<v2.FormDefinition>) => delete d.title,
      "failed validation",
    ],
    [
      "an unresolvable ref",
      (d: v2.FormDefinition) =>
        (d.steps[0].elements as v2.Element[]).push({
          type: "question",
          ref: "components/this-component-does-not-exist",
        }),
      "unknown-component",
    ],
    [
      "a duplicate page id",
      (d: v2.FormDefinition) =>
        d.steps.splice(1, 0, structuredClone(d.steps[1])),
      "failed validation",
    ],
    [
      "a duplicate question id",
      (d: v2.FormDefinition) =>
        (d.steps[0].elements as v2.Element[]).push(
          structuredClone(d.steps[0].elements[0]),
        ),
      "failed validation",
    ],
    [
      "a page with the retired nextSteps field",
      (d: v2.FormDefinition) =>
        Object.assign(d.steps[0], { nextSteps: "Wait for a call" }),
      "failed validation",
    ],
  ])("fails on %s", (_case, change, expected) => {
    expect(broken(change as (d: v2.FormDefinition) => void)).toContain(
      expected,
    );
  });

  it("fails on a filename / id mismatch", () => {
    expect(checkRecipe("a-different-name", v2Fixture.raw).join()).toContain(
      "does not match definition.id",
    );
  });
});

// Each rule above fails when broken, on the v1 fixture and on its v2
// definition, and passes both unbroken.
describe("each rule fails when broken, on a v1 recipe and a v2 definition", () => {
  type V1 = {
    steps: (Step & { markdownContent?: string; nextSteps?: string })[];
    catchmentRouting: Record<string, string>;
    processors: unknown[];
  };
  const step = (r: V1, id: string) => r.steps.find((s) => s.stepId === id)!;
  const telephoneV1 = (r: V1) =>
    step(r, "contact-details").elements!.find(
      (e) => e.ref === "components/telephone",
    )!;
  const elements = (d: v2.FormDefinition, id: string) =>
    d.steps.find((p) => p.id === id)!.elements as v2.Element[];
  const telephoneV2 = (d: v2.FormDefinition) =>
    elements(d, "contact-details").find(
      (e) => "ref" in e && e.ref === "components/telephone",
    ) as v2.ComponentRef;

  const cases: {
    rule: string;
    check: (folder: RecipeFolder) => string[];
    v1: (r: V1) => void;
    // None where v2 can't break the rule: checkRecipe's cases hold nextSteps.
    v2?: (d: v2.FormDefinition) => void;
  }[] = [
    {
      rule: "a passport toggle relaxes the National ID",
      check: passportProblems,
      v1: (r) =>
        step(r, "personal-details").elements!.push({
          ref: "components/show-hide",
          overrides: {
            fieldId: "passport-toggle",
            label: "Use passport number instead",
          },
        }),
      v2: (d) =>
        elements(d, "personal-details").push({
          type: "question",
          ref: "components/show-hide",
          id: "passport-toggle",
          overrides: { label: "Use passport number instead" },
        }),
    },
    {
      rule: "a routed form uses {polyclinicContact}",
      check: polyclinicContactProblems,
      v1: (r) => {
        step(r, "submission-confirmation").markdownContent +=
          "\n\n[Call us](tel:+12465363214)";
      },
      v2: (d) =>
        elements(d, "submission-confirmation").push({
          id: "call-us",
          type: "content",
          content: [{ link: "tel:+12465363214", content: "Call us" }],
          kind: "paragraph",
        } as v2.ContentBlock),
    },
    {
      rule: "catchmentRouting points at an unconditional field",
      check: routingProblems,
      v1: (r) => {
        r.catchmentRouting.parishField = "personal-details.nowhere";
      },
      v2: (d) => {
        Object.assign(
          d.steps.find((p) => p.id === "personal-details")!,
          {
            visible: false,
          },
        );
      },
    },
    {
      rule: "the declaration asks for no name or date",
      check: declarationProblems,
      v1: (r) =>
        step(r, "declaration").elements!.push({
          ref: "components/date",
          overrides: { fieldId: "declaration-date" },
        }),
      v2: (d) =>
        elements(d, "declaration").push({
          type: "question",
          ref: "components/date",
          id: "declaration-date",
        }),
    },
    {
      rule: "no nextSteps",
      check: nextStepsProblems,
      v1: (r) => {
        r.steps[0].nextSteps = "Wait for a call";
      },
    },
    {
      rule: "a CaMS form doesn't email catchment.mdaEmail",
      check: camsEmailProblems,
      v1: (r) =>
        r.processors.push({
          type: "email",
          config: { recipientField: "catchment.mdaEmail" },
        }),
    },
    {
      rule: "a telephone hint gives no other number",
      check: telephoneHintProblems,
      v1: (r) => {
        telephoneV1(r).overrides = {
          ...telephoneV1(r).overrides,
          hint: "For example, 246 555 1234",
        };
      },
      v2: (d) => {
        telephoneV2(d).overrides = { hint: "For example, 246 555 1234" };
      },
    },
    {
      rule: "a telephone's required error names its label",
      check: telephoneErrorProblems,
      v1: (r) => {
        telephoneV1(r).overrides = {
          ...telephoneV1(r).overrides,
          validations: {
            required: { value: true, error: "Enter a phone number" },
          },
        };
      },
      v2: (d) => {
        telephoneV2(d).overrides = {
          required: { value: true, message: "Enter a phone number" },
        };
      },
    },
  ];

  const broken = <T>(fixture: RecipeFile, change: (raw: T) => void) => {
    const raw = structuredClone(fixture.raw) as T;
    change(raw);
    return { ...fixture, raw };
  };

  it.each(cases)("$rule", ({ check, v1, v2: change }) => {
    expect(check({ v1: [v1Fixture], v2: [v2Fixture] })).toEqual([]);
    expect(check({ v1: [broken(v1Fixture, v1)], v2: [] })).not.toEqual([]);
    if (change)
      expect(check({ v1: [], v2: [broken(v2Fixture, change)] })).not.toEqual(
        [],
      );
  });
});

// Canonical serialization (#2487). Every writer of a recipe file goes through
// serializeRecipe, so it must be safe to apply to any recipe already in the
// repo: value-preserving (only key order changes) and a fixed point once
// applied. Those two properties together also cover the subtrees the schema
// walk cannot read — a z.pipe/transform, an unmatched union member — which it
// deliberately leaves in place rather than guessing at.
describe("canonical serialization over the real recipes", () => {
  // serializeRecipe picks the schema by format, so v2 files go through it too.
  it("only ever reorders keys — nothing dropped, added or changed", () => {
    const recipes = recipeFiles;
    expect(recipes.length).toBeGreaterThan(50);

    for (const { file, raw } of recipes) {
      // toEqual is order-insensitive, so this fails only on a real value change.
      expect(canonicalizeRecipe(raw), file).toEqual(raw);
    }
  });

  it("is a fixed point — normalizing an already-canonical file is a no-op", () => {
    const recipes = recipeFiles;

    for (const { file, raw } of recipes) {
      const once = serializeRecipe(raw);
      expect(serializeRecipe(JSON.parse(once)), file).toBe(once);
    }
  });
});
