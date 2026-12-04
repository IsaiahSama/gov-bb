import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  canonicalizeRecipe,
  serializeRecipe,
  serviceContractRecipeSchema,
} from "@govtech-bb/form-types";
import { BUILTIN_REGISTRY } from "@govtech-bb/registry";
import { sendsToCams } from "../submissions/processors/webhook-mapping";

// Guards the invariants RecipeFileLoaderService relies on. Recipes are flat
// `recipes/{formId}.json` files (versioning retired, #1196); the loader parses
// each with serviceContractRecipeSchema and requires formId === filename. A
// recipe that violates an invariant is dropped at boot (logged, not served) —
// and refs only resolve later at serve time via RegistryService.hydrateForm,
// so an unresolvable ref is a serve-time failure. The CI build/test gate does
// NOT boot the API, so without this test a bad recipe ships and only fails in
// production. This spec re-creates those checks over the real files. See #2075,
// #222.
const RECIPES_ROOT = path.resolve(__dirname, "recipes");

// Loose structural views of a parsed recipe — the union of component/block
// elements doesn't narrow on a ref-prefix check, so we read fields defensively.
type Element = {
  ref: string;
  overrides?: { fieldId?: string } & Record<string, unknown>;
};
type Step = { stepId: string; elements?: Element[] };

type RecipeFile = { file: string; fileFormId: string; raw: unknown };

async function readRecipeFiles(): Promise<RecipeFile[]> {
  const entries = await fs.readdir(RECIPES_ROOT, { withFileTypes: true });
  const files = entries
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => e.name);
  return Promise.all(
    files.map(async (file) => ({
      file,
      fileFormId: file.replace(/\.json$/, ""),
      raw: JSON.parse(await fs.readFile(path.join(RECIPES_ROOT, file), "utf8")),
    })),
  );
}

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

it("every recipe file parses, matches its filename, has unique stepIds and authored fieldIds, and resolves every ref", async () => {
  const recipes = await readRecipeFiles();

  // Guards against the regression this spec is fixing (#2075): if the scan ever
  // finds nothing again, the invariant checks below pass vacuously.
  expect(recipes.length).toBeGreaterThan(0);

  const problems = recipes.flatMap((r) => checkRecipe(r.fileFormId, r.raw));
  expect(problems).toEqual([]);
});

// A required National ID field next to a "use passport number instead" show-hide
// toggle must relax its required validation when the toggle is on (optionalIf),
// or a citizen without a National ID can never submit. See #761.
it("recipes pair passport show-hide toggles with optionalIf on the National ID field", async () => {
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

  const recipes = await readRecipeFiles();
  expect(recipes.length).toBeGreaterThan(0);

  const problems: string[] = [];

  for (const { fileFormId, raw } of recipes) {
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

  expect(problems).toEqual([]);
});

// A catchment-routed form is routed to exactly one polyclinic, so its
// confirmation copy must show only that clinic's contact details — via the
// shared `{polyclinicContact}` token, whose fallback restores the full list
// when nothing resolves. The seven-clinic list used to be hardcoded into every
// one of these recipes (#254); the risk now is a new EHO form authored by
// copy-pasting an older `## Contact` section and bringing it back, which would
// regress on that form alone and silently. Nothing else in the gate would
// notice, so this pins it.
it("catchment-routed recipes use {polyclinicContact}, never hardcoded contact details", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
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

  expect(problems).toEqual([]);
});

// `catchmentRouting` names the fields the submission routes on, as
// "stepId.fieldId". Nothing else checks those paths resolve: a path left
// pointing at a renamed or deleted step (e.g. a stale form-builder republish
// restoring an old step, #2409) makes every submission fall back to "your local
// polyclinic", so the MDA is never emailed, and CI stays green. The step must
// also be unconditional, or a branch that skips it is never routed (#2857 F18).
it("catchmentRouting paths point at a field on an unconditional step", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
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

  expect(problems).toEqual([]);
});

// The declaration step holds only the confirmation checkbox (ADR 0070). A name
// or date field there repeats what the form already has: the applicant's name
// is asked on an earlier step and every submission is timestamped. #2166
// removed such dates from 34 recipes, but a form-builder publish or a
// hand-edited content review can bring them back, hidden or not, so pin it.
it("declaration steps ask for no name or date", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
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

  expect(problems).toEqual([]);
});

// `nextSteps` was retired (#2442): the serving path (hydrateStep) never carried
// it to citizens, so confirmation copy authored there was silently dropped. All
// of it moved to `markdownContent`, which renders. Reject any recipe that
// reintroduces the dead field so the copy can never go dark again.
it("no recipe uses the retired nextSteps field (#2442)", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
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

  expect(problems).toEqual([]);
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
// and does not touch a `config.mdaEmail` form like the science camp.)
it("a recipe that sends to CaMS does not also email catchment.mdaEmail (#3962)", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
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

  expect(problems).toEqual([]);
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

// A recipe may override the hint only to add context the service needs — never
// to restate a different example number, which is how the hints drifted apart.
it("telephone hint overrides add context, never a different example number", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
    for (const step of (raw as { steps: Step[] }).steps) {
      for (const [, { hint }] of telephoneFields(step)) {
        if (/\d/.test(String(hint ?? ""))) {
          problems.push(`${file}: step "${step.stepId}" hint "${hint}"`);
        }
      }
    }
  }

  expect(problems).toEqual([]);
});

// The error summary uses each message as its link text, so a "required" error
// must name the field as labelled. An override replaces the whole rule, so a
// `required` override without the matching error is caught here too.
it("telephone errors name the field's label and keep the registry's phone message", async () => {
  const problems: string[] = [];
  const recipes = await readRecipeFiles();

  for (const { file, raw } of recipes) {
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

  expect(problems).toEqual([]);
});

// Proves the net actually catches malformed recipes (#2075 acceptance criteria)
// without polluting the real recipes/ set: each synthetic recipe is a mutation
// of a real, valid one, and asserts the *specific* problem is reported so a
// case can't pass for the wrong reason.
describe("checkRecipe rejects malformed recipes", () => {
  let base: RecipeFile;
  beforeAll(async () => {
    const recipes = await readRecipeFiles();
    // Pick a recipe that actually has steps rather than relying on readdir
    // ordering — the mutation cases below index into steps.
    base =
      recipes.find((r) => {
        const steps = (r.raw as { steps?: unknown[] }).steps;
        return Array.isArray(steps) && steps.length > 0;
      }) ?? recipes[0];
  });
  const clone = () => structuredClone(base.raw) as Record<string, unknown>;

  it("passes the untouched real recipe", () => {
    expect(checkRecipe(base.fileFormId, base.raw)).toEqual([]);
  });

  it("fails on a schema violation (missing required field)", () => {
    const r = clone();
    delete r.title;
    expect(
      checkRecipe(base.fileFormId, r).some((p) =>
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
      checkRecipe(base.fileFormId, r).some((p) =>
        p.includes("unresolvable ref"),
      ),
    ).toBe(true);
  });

  it("fails on a duplicate stepId", () => {
    const r = clone() as { steps: Step[] };
    r.steps = [...r.steps, structuredClone(r.steps[0])];
    expect(
      checkRecipe(base.fileFormId, r).some((p) =>
        p.includes("duplicate stepId"),
      ),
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
      checkRecipe(base.fileFormId, r).some((p) =>
        p.includes("duplicate fieldId"),
      ),
    ).toBe(true);
  });
});

// Canonical serialization (#2487). Every writer of a recipe file goes through
// serializeRecipe, so it must be safe to apply to any recipe already in the
// repo: value-preserving (only key order changes) and a fixed point once
// applied. Those two properties together also cover the subtrees the schema
// walk cannot read — a z.pipe/transform, an unmatched union member — which it
// deliberately leaves in place rather than guessing at.
describe("canonical serialization over the real recipes", () => {
  it("only ever reorders keys — nothing dropped, added or changed", async () => {
    const recipes = await readRecipeFiles();
    expect(recipes.length).toBeGreaterThan(50);

    for (const { file, raw } of recipes) {
      // toEqual is order-insensitive, so this fails only on a real value change.
      expect(canonicalizeRecipe(raw), file).toEqual(raw);
    }
  });

  it("is a fixed point — normalizing an already-canonical file is a no-op", async () => {
    const recipes = await readRecipeFiles();

    for (const { file, raw } of recipes) {
      const once = serializeRecipe(raw);
      expect(serializeRecipe(JSON.parse(once)), file).toBe(once);
    }
  });
});
