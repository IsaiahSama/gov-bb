import { Injectable, NotFoundException } from "@nestjs/common";
import { evaluateFormConditions } from "@govtech-bb/form-conditions";
import {
  evaluateLogic,
  type EntryResult,
  type FileAnswer,
} from "@govtech-bb/form-runtime";
import { validate as validateFields } from "@govtech-bb/form-validation";
import {
  v2,
  type ServiceContract,
  type RepeatableBehaviour,
  type Primitive,
} from "@govtech-bb/form-types";
import type { FormDraftEntity } from "@/database/entities/form-draft.entity";
import {
  FormDefinitionsService,
  type V2Form,
} from "../form-definitions/form-definitions.service";
import { FormDraftsService } from "../form-drafts/form-drafts.service";
import { FilesService } from "@/files/files.service";
import { AppError } from "@/common/errors";
import { fillRoutingParish } from "@/catchment/parish-routing-point";
import { expandSubmission, type StepInstance } from "./submission-expand";
import {
  foldErrors,
  type PerInstanceErrors,
  type StepLevelErrors,
} from "./submission-fold";
import { normalizeForStorage } from "./submission-normalize";
import type {
  SubmissionAuditTrailV2,
  SubmissionValues,
  SubmitDto,
} from "./submissions.types";

const UNPUBLISHED_PREVIEW =
  "This recipe is an unpublished preview and cannot be submitted. Publish the form before submitting.";

export interface PipelineResult {
  draft: FormDraftEntity | null;
  /** A v1 recipe, or a v2 definition as `findV2ByFormId` hydrates it (#57). */
  contract: ServiceContract | v2.FormDefinition;
  auditTrail: SubmissionAuditTrailV2;
  normalizedValues: SubmissionValues;
}

// `optionalIf`: when a field's condition matches, its `required` rule is relaxed
// so the field may be left empty — but it is never hidden, and all other
// (format) rules are preserved so they still fire when it is filled. Clone the
// primitive without its `required` validation; everything else is untouched.
function relaxRequired(primitive: Primitive): Primitive {
  if (!primitive.validations?.required) return primitive;
  const { required: _required, ...rest } = primitive.validations;
  return { ...primitive, validations: rest };
}

// The submitted instances plus an empty one for every visible non-repeatable
// step the payload leaves out, so that step's required fields fail instead of
// never being validated — otherwise `values: {}` passes every form
// (case-management#213). Only for validation: an omitted step is still not
// stored. Omitted repeatable steps are left to the min check below.
//
// A step whose visibility rests on an answer the payload leaves out is skipped
// too: the API cannot tell whether the applicant was shown it, and not every
// client sends every answer it showed.
function withOmittedSteps(
  contract: ServiceContract,
  instances: StepInstance[],
  hiddenStepIds: Set<string>,
  values: SubmissionValues,
): StepInstance[] {
  const submittedStepIds = new Set(instances.map((i) => i.stepId));
  const isAnswered = (stepId: string, fieldId: string) => {
    const stepValues = values[stepId];
    return (
      typeof stepValues === "object" &&
      stepValues !== null &&
      !Array.isArray(stepValues) &&
      (stepValues as Record<string, unknown>)[fieldId] !== undefined
    );
  };
  const omitted = contract.steps
    .filter(
      (step) =>
        !submittedStepIds.has(step.stepId) &&
        !hiddenStepIds.has(step.stepId) &&
        !step.behaviours?.some(
          (b) =>
            b.type === "repeatable" ||
            (b.type === "stepConditionalOn" &&
              !isAnswered(b.targetStepId, b.targetFieldId)),
        ),
    )
    .map((step) => ({
      stepId: step.stepId,
      index: 0,
      isRepeatable: false,
      values: {},
    }));
  return [...instances, ...omitted];
}

@Injectable()
export class SubmissionPipelineService {
  constructor(
    private readonly formDraftsService: FormDraftsService,
    private readonly formDefinitionsService: FormDefinitionsService,
    private readonly filesService: FilesService,
  ) {}

  async run(submitted: SubmitDto): Promise<PipelineResult> {
    const { draft, contract } = await this.resolveDraftAndContract(submitted);
    if ("definition" in contract)
      return this.runV2(submitted, draft, contract.definition);
    // A located address's parish is read-only on the form; when the lookup that
    // writes it failed, take it from the coordinate rather than refuse a field
    // the applicant cannot change.
    const dto = contract.catchmentRouting
      ? {
          ...submitted,
          values: fillRoutingParish(
            submitted.values,
            contract.catchmentRouting,
          ),
        }
      : submitted;

    const expanded = expandSubmission(contract, dto.values, {
      draftId: dto.draftId,
    });
    if (expanded.shapeErrors.length > 0) {
      throw AppError.badRequest({
        message: "Bad submission payload",
        errors: expanded.shapeErrors,
      });
    }

    const cond = evaluateFormConditions(contract, dto.values);

    const instancesToValidate = withOmittedSteps(
      contract,
      expanded.instances,
      cond.hiddenStepIds,
      dto.values,
    );

    const { perInstanceErrors, stepLevelErrors } = this.validate(
      contract,
      instancesToValidate,
      cond,
      dto.values,
    );

    const bundle = foldErrors({
      instances: instancesToValidate,
      perInstanceErrors,
      stepLevelErrors,
    });
    if (Object.keys(bundle).length > 0) {
      throw AppError.unprocessable(bundle);
    }

    const fileFieldsByStep = FilesService.collectFileFieldsByStep(contract);

    const fileBundle = await this.filesService.verifySubmissionFiles(
      dto.formId,
      fileFieldsByStep,
      dto.values,
    );
    if (Object.keys(fileBundle).length > 0) {
      throw AppError.unprocessable(fileBundle);
    }

    const normalizedValues = normalizeForStorage({
      instances: expanded.instances,
      hiddenStepIds: cond.hiddenStepIds,
      activeFieldsByInstance: cond.activeFieldsByInstance,
      fileFieldsByStep,
    });

    const auditTrail = this.buildAuditTrail(
      dto,
      draft,
      shownByConditions(cond),
      contract,
    );

    return { draft, contract, auditTrail, normalizedValues };
  }

  /**
   * A v2 submission (#57). Its answers are in #7's shape: by page key, then
   * question key, with a repeating page's entries a list under its key. Those
   * keys equal today's step and field ids, so v1's shape check, 422 body
   * (`foldErrors`) and file check run on them unchanged. The v2 runtime's
   * logic decides what was shown (#109, #110).
   */
  private async runV2(
    dto: SubmitDto,
    draft: FormDraftEntity | null,
    definition: v2.FormDefinition,
  ): Promise<PipelineResult> {
    // Hydrated, so every question is inline: no ref is left to place.
    const pages = definition.steps.map((page) => ({
      id: page.id,
      key: v2.effectiveKey(page),
      repeat: page.role === "questions" ? page.repeat : undefined,
      questions: page.elements.flatMap((element) =>
        element.type === "question" && !("ref" in element)
          ? [{ question: element, key: v2.effectiveKey(element) }]
          : [],
      ),
    }));

    const expanded = expandSubmission(
      {
        steps: pages.map(({ key, repeat, questions }) => ({
          stepId: key,
          elements: questions.map(({ key }) => ({ fieldId: key })),
          behaviours: repeat
            ? [
                {
                  type: "repeatable" as const,
                  min: repeat.min,
                  max: repeat.max ?? Infinity,
                },
              ]
            : [],
        })),
      },
      dto.values,
    );
    if (expanded.shapeErrors.length > 0) {
      throw AppError.badRequest({
        message: "Bad submission payload",
        errors: expanded.shapeErrors,
      });
    }

    const logic = evaluateLogic(definition, dto.values);

    const perInstanceErrors: PerInstanceErrors = new Map();
    const stepLevelErrors: StepLevelErrors = new Map();
    const fileFields = new Map<string, Set<string>>();
    const normalizedValues: SubmissionValues = {};
    const shown: Shown = {
      activeStepIds: [],
      hiddenStepIds: [],
      activeFieldIds: {},
      hiddenFieldIds: {},
    };
    for (const { id, key, repeat, questions } of pages) {
      // The form's scope, or each entry's on a repeating page (#110).
      const scopes: EntryResult[] = repeat ? logic.entries[key] : [logic];
      const perScope = <T>(read: (scope: EntryResult) => T) =>
        repeat ? scopes.map(read) : read(logic);
      const keys = (scope: EntryResult, visible: boolean) =>
        questions
          .filter(({ question }) => scope.visible[question.id] === visible)
          .map(({ key }) => key);

      (logic.visible[id] ? shown.activeStepIds : shown.hiddenStepIds).push(key);
      shown.activeFieldIds[key] = perScope((scope) => keys(scope, true));
      shown.hiddenFieldIds[key] = perScope((scope) => keys(scope, false));

      // The 422's messages, from the runtime's errors by id. Validation is
      // #59's: it adds the rule messages and repeat counts here. Until then
      // only `error` rules report.
      const pageErrors = logic.errors[id];
      if (pageErrors) stepLevelErrors.set(key, pageErrors);
      scopes.forEach((scope, index) => {
        const errors = Object.fromEntries(
          questions.flatMap(({ question, key }) => {
            const messages = scope.errors[question.id];
            return messages ? [[key, messages]] : [];
          }),
        );
        if (Object.keys(errors).length > 0)
          perInstanceErrors.set(`${key}:${index}`, errors);
      });

      const files = questions.filter(
        ({ question }) => question.kind === "file",
      );
      if (files.length > 0)
        fileFields.set(key, new Set(files.map(({ key }) => key)));

      // Stored: a submitted, shown page's answers as the runtime parses them
      // (#106), so dates are ISO, numbers numbers and a choice its option's
      // value (#7). A file item keeps only `{ key, name, size, type }` (B7):
      // not `url`, `scanStatus` or anything else the client adds. Hidden
      // answers read as Missing and are left out, as are `submit: false`
      // answers. An Invalid answer is left out too, with no error, until #59
      // refuses it with a 422 first.
      if (Object.hasOwn(dto.values, key) && logic.visible[id])
        normalizedValues[key] = perScope((scope) =>
          Object.fromEntries(
            questions.flatMap(({ question, key }) => {
              const answer = scope.answers[question.id];
              const keptOut =
                question.kind !== "hidden" && question.submit === false;
              if (keptOut || typeof answer === "symbol") return [];
              // The file check below refuses any item without a key.
              const stored =
                question.kind === "file"
                  ? (answer as Array<FileAnswer & { key: string }>).map(
                      (file) => ({
                        key: file.key,
                        name: file.name,
                        size: file.size,
                        type: file.type,
                      }),
                    )
                  : answer;
              return [[key, stored]];
            }),
          ),
        );
    }

    const bundle = foldErrors({
      instances: expanded.instances,
      perInstanceErrors,
      stepLevelErrors,
    });
    if (Object.keys(bundle).length > 0) {
      throw AppError.unprocessable(bundle);
    }

    const fileBundle = await this.filesService.verifySubmissionFiles(
      dto.formId,
      fileFields,
      dto.values,
    );
    if (Object.keys(fileBundle).length > 0) {
      throw AppError.unprocessable(fileBundle);
    }

    const auditTrail = this.buildAuditTrail(dto, draft, shown, definition);
    return { draft, contract: definition, auditTrail, normalizedValues };
  }

  private async resolveDraftAndContract(dto: SubmitDto): Promise<{
    draft: FormDraftEntity | null;
    contract: ServiceContract | V2Form;
  }> {
    // A ?preview= submission (valid RECIPE_PREVIEW_TOKEN) bypasses the #1646
    // visibility gate so a published-but-flagged form resolves and submits
    // normally for a reviewer (#1682).
    const bypassVisibility = dto.bypassVisibility ?? false;
    const draft = dto.draftId
      ? await this.formDraftsService.findById(dto.draftId)
      : null;
    const contract = await this.resolveSubmittableContract({
      formId: dto.formId,
      bypassVisibility,
    });
    return { draft, contract };
  }

  /**
   * Resolve the recipe to submit against. `findByFormId` (with
   * `includeProcessors`) resolves from published FILE recipes only (outside
   * dev) and throws a NotFoundException when the form isn't a published file.
   * `bypassVisibility` lets an authorized ?preview= submission resolve a
   * published-but-flagged (non-public) recipe so it submits normally (#1682).
   *
   * On a NotFoundException we look past the visibility gate: if the recipe
   * exists but is hidden from the public, it is not submittable — surface a
   * clear 400; if it's genuinely unknown, re-throw the original 404. Any
   * non-NotFound error is re-thrown unchanged.
   *
   * A v2 form (#57) never goes through `findByFormId`: its processors are
   * its definition's alone, never `form_config`'s, which are v1's (#9). The
   * same gate applies to it.
   */
  private async resolveSubmittableContract({
    formId,
    bypassVisibility = false,
  }: {
    formId: string;
    bypassVisibility?: boolean;
  }): Promise<ServiceContract | V2Form> {
    const v2Form = await this.formDefinitionsService.findV2ByFormId({
      formId,
      bypassVisibility: true,
    });
    if (v2Form) {
      if (
        bypassVisibility ||
        (await this.formDefinitionsService.findV2ByFormId({ formId }))
      )
        return v2Form;
      throw AppError.badRequest(UNPUBLISHED_PREVIEW);
    }

    try {
      return await this.formDefinitionsService.findByFormId({
        formId,
        includeProcessors: true,
        bypassVisibility,
      });
    } catch (err) {
      if (!(err instanceof NotFoundException)) throw err;

      const hiddenRecipe = await this.formDefinitionsService.getRecipe({
        formId,
        bypassVisibility: true,
      });
      if (hiddenRecipe) {
        throw AppError.badRequest(UNPUBLISHED_PREVIEW);
      }

      throw err;
    }
  }

  private validate(
    contract: ServiceContract,
    instances: StepInstance[],
    cond: ReturnType<typeof evaluateFormConditions>,
    allValues: SubmissionValues,
  ): {
    perInstanceErrors: PerInstanceErrors;
    stepLevelErrors: StepLevelErrors;
  } {
    const perInstanceErrors: PerInstanceErrors = new Map();
    const stepLevelErrors: StepLevelErrors = new Map();

    // Min is only enforced when the step is visible AND present in the
    // payload. An omitted repeatable step is treated as not-yet-reached (the
    // chat submits without its repeatable steps); `[]` is "reached with zero
    // entries" and triggers min. Max is enforced in expand.
    const submittedStepIds = new Set(instances.map((i) => i.stepId));
    for (const step of contract.steps) {
      if (cond.hiddenStepIds.has(step.stepId)) continue;
      const repeatable = step.behaviours?.find(
        (b): b is RepeatableBehaviour => b.type === "repeatable",
      );
      if (!repeatable) continue;
      const hasKey =
        submittedStepIds.has(step.stepId) ||
        Object.prototype.hasOwnProperty.call(allValues, step.stepId);
      if (!hasKey) continue;
      const count = instances.filter((i) => i.stepId === step.stepId).length;
      if (count < repeatable.min) {
        stepLevelErrors.set(step.stepId, [
          `Provide at least ${repeatable.min} entr${repeatable.min === 1 ? "y" : "ies"}`,
        ]);
      }
    }

    // Per-instance field validation.
    for (const instance of instances) {
      if (cond.hiddenStepIds.has(instance.stepId)) continue;
      const step = contract.steps.find((s) => s.stepId === instance.stepId);
      if (!step) continue;

      const activeIds =
        cond.activeFieldsByInstance.get(instance.stepId)?.[instance.index] ??
        new Set<string>();
      const optionalIds =
        cond.optionalFieldsByInstance.get(instance.stepId)?.[instance.index] ??
        new Set<string>();
      const activePrimitives = step.elements
        .filter((p) => activeIds.has(p.fieldId))
        .map((p) => (optionalIds.has(p.fieldId) ? relaxRequired(p) : p));

      const result = validateFields({
        primitives: activePrimitives,
        stepValues: instance.values,
        allValues,
      });

      if (!result.valid) {
        perInstanceErrors.set(
          `${instance.stepId}:${instance.index}`,
          result.errors,
        );
      }
    }

    return { perInstanceErrors, stepLevelErrors };
  }

  private buildAuditTrail(
    dto: SubmitDto,
    draft: FormDraftEntity | null,
    shown: Shown,
    contract: ServiceContract | v2.FormDefinition,
  ): SubmissionAuditTrailV2 {
    const visitedPages = draft
      ? Array.from({ length: draft.lastActivePage + 1 }, (_, i) => i)
      : [];

    return {
      schemaVersion: 2,
      // The format of the definition validated against, not this trail's (#47).
      formSchemaVersion: v2.formSchemaVersion(contract),
      pinnedFormVersion: draft?.formVersion ?? dto.formVersion ?? null,
      draftId: dto.draftId ?? null,
      ...shown,
      visitedPages,
      submittedAt: new Date().toISOString(),
    };
  }
}

/** What the audit trail records as shown and hidden. */
type Shown = Pick<
  SubmissionAuditTrailV2,
  "activeStepIds" | "hiddenStepIds" | "activeFieldIds" | "hiddenFieldIds"
>;

function shownByConditions(
  cond: ReturnType<typeof evaluateFormConditions>,
): Shown {
  const activeFieldIds: Record<string, string[] | string[][]> = {};
  const hiddenFieldIds: Record<string, string[] | string[][]> = {};

  for (const [stepId, instArr] of cond.activeFieldsByInstance) {
    if (instArr.length === 1) {
      activeFieldIds[stepId] = Array.from(instArr[0]);
    } else {
      activeFieldIds[stepId] = instArr.map((s) => Array.from(s));
    }
  }
  for (const [stepId, instArr] of cond.hiddenFieldsByInstance) {
    if (instArr.length === 1) {
      hiddenFieldIds[stepId] = Array.from(instArr[0]);
    } else {
      hiddenFieldIds[stepId] = instArr.map((s) => Array.from(s));
    }
  }
  for (const stepId of cond.hiddenStepIds) {
    const flat = cond.hiddenFieldIds.get(stepId);
    if (flat) hiddenFieldIds[stepId] = Array.from(flat);
  }

  return {
    activeStepIds: Array.from(cond.activeStepIds),
    hiddenStepIds: Array.from(cond.hiddenStepIds),
    activeFieldIds,
    hiddenFieldIds,
  };
}
