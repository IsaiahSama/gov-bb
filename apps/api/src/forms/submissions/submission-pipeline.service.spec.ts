import type { Mocked } from "vitest";
import { Test, TestingModule } from "@nestjs/testing";
import {
  BadRequestException,
  NotFoundException,
  UnprocessableEntityException,
} from "@nestjs/common";
import { AppError } from "@/common/errors";
import { SubmissionPipelineService } from "./submission-pipeline.service";
import { FormDefinitionsService } from "../form-definitions/form-definitions.service";
import { FormDraftsService } from "../form-drafts/form-drafts.service";
import { FilesService } from "@/files/files.service";
import type { ServiceContract, v2 } from "@govtech-bb/form-types";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { FormDraftEntity } from "@/database/entities/form-draft.entity";
import type { SubmissionValues, SubmitDto } from "./submissions.types";
import { INFECTED_FILE_MESSAGE } from "@/files/malware-scan-status";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import {
  V2_ID,
  v2Definition,
} from "../form-definitions/__fixtures__/v2-definition";

const mockDraft = (overrides: Partial<FormDraftEntity> = {}): FormDraftEntity =>
  ({
    draftId: "draft-001",
    formId: "passport-renewal",
    formVersion: "1.0.0",
    lastActivePage: 1,
    values: {},
    status: "active",
    ...overrides,
  }) as unknown as FormDraftEntity;

const primitiveText = (fieldId: string, required = false) => ({
  fieldId,
  label: fieldId,
  htmlType: "text",
  behaviours: [],
  validations: required ? { required: {} } : undefined,
});

const mockContract = (
  overrides: Partial<ServiceContract> = {},
): ServiceContract =>
  ({
    formId: "passport-renewal",
    steps: [
      {
        stepId: "personal-info",
        elements: [
          primitiveText("first-name", true),
          primitiveText("surname", true),
        ],
        behaviours: [],
      },
    ],
    processors: [],
    ...overrides,
  }) as unknown as ServiceContract;

const baseDto = (): SubmitDto => ({
  idempotencyKey: "idem-001",
  formId: "passport-renewal",
  formVersion: "1.0.0",
  draftId: "draft-001",
  values: {
    "personal-info": { "first-name": "Marcus", surname: "Aurelius" },
  },
});

describe("SubmissionPipelineService", () => {
  let service: SubmissionPipelineService;
  let draftsService: Mocked<FormDraftsService>;
  let definitionsService: Mocked<FormDefinitionsService>;
  let module: TestingModule;

  beforeEach(async () => {
    module = await Test.createTestingModule({
      providers: [
        SubmissionPipelineService,
        {
          provide: FormDraftsService,
          useValue: { findById: vi.fn() },
        },
        {
          provide: FormDefinitionsService,
          useValue: {
            findByFormId: vi.fn(),
            getRecipe: vi.fn(),
            // Not a v2 form, so run() takes the v1 path.
            findV2ByFormId: vi.fn().mockResolvedValue(null),
          },
        },
        {
          provide: FilesService,
          useValue: { verifySubmissionFiles: vi.fn().mockResolvedValue({}) },
        },
      ],
    }).compile();

    service = module.get(SubmissionPipelineService);
    draftsService = module.get(FormDraftsService) as Mocked<FormDraftsService>;
    definitionsService = module.get(
      FormDefinitionsService,
    ) as Mocked<FormDefinitionsService>;
  });

  afterEach(async () => {
    if (module) await module.close();
  });

  // A located address's parish is read-only on the form; when the lookup that
  // writes it failed, the coordinate supplies it rather than a 422 on a field
  // the applicant cannot change.
  describe("catchment-routed parish", () => {
    const routedContract = () =>
      mockContract({
        steps: [
          {
            stepId: "event-details",
            elements: [
              primitiveText("event-parish", true),
              primitiveText("event-address-coordinates"),
            ],
            behaviours: [],
          },
        ],
        catchmentRouting: {
          coordinatesField: "event-details.event-address-coordinates",
          parishField: "event-details.event-parish",
        },
      } as unknown as Partial<ServiceContract>);
    const routedDto = (parish: string, coordinate: string): SubmitDto => ({
      ...baseDto(),
      draftId: undefined,
      values: {
        "event-details": {
          "event-parish": parish,
          "event-address-coordinates": coordinate,
        },
      },
    });

    it("fills an empty parish from the coordinate before validating", async () => {
      definitionsService.findByFormId.mockResolvedValue(routedContract());

      const { normalizedValues } = await service.run(
        routedDto("", "13.100000,-59.600000"),
      );

      expect(normalizedValues["event-details"]).toMatchObject({
        "event-parish": "st-michael",
      });
    });

    it("still requires the parish when there is no coordinate", async () => {
      definitionsService.findByFormId.mockResolvedValue(routedContract());

      await expect(service.run(routedDto("", ""))).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });
  });

  describe("resolveDraftAndContract", () => {
    it("draft path resolves the canonical recipe by formId (#1196: no version)", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      await service.run(baseDto());

      expect(definitionsService.findByFormId).toHaveBeenCalledWith({
        formId: "passport-renewal",
        includeProcessors: true,
        bypassVisibility: false,
      });
    });

    it("no draftId → calls findByFormId directly, returns draft: null", async () => {
      const contract = mockContract();
      definitionsService.findByFormId.mockResolvedValue(contract);

      const dto = { ...baseDto(), draftId: undefined };
      const result = await service.run(dto);

      expect(draftsService.findById).not.toHaveBeenCalled();
      expect(definitionsService.findByFormId).toHaveBeenCalledWith({
        formId: dto.formId,
        includeProcessors: true,
        bypassVisibility: false,
      });
      expect(result.draft).toBeNull();
      expect(result.contract).toBe(contract);
    });

    it("throws NotFound when draft does not exist", async () => {
      draftsService.findById.mockRejectedValue(new Error("Draft not found"));

      await expect(service.run(baseDto())).rejects.toThrow();
    });

    it("throws NotFound when form definition does not exist", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockRejectedValue(
        new Error("Form definition not found"),
      );

      await expect(service.run(baseDto())).rejects.toThrow();
    });

    it("returns draft and contract when versions match", async () => {
      const draft = mockDraft();
      const contract = mockContract();
      draftsService.findById.mockResolvedValue(draft);
      definitionsService.findByFormId.mockResolvedValue(contract);

      const result = await service.run(baseDto());

      expect(result.draft).toBe(draft);
      expect(result.contract).toBe(contract);
    });
  });

  describe("unpublished-recipe guard", () => {
    const noDraftDto = () => ({ ...baseDto(), draftId: undefined });

    it("recipe hidden by the visibility gate → 400 BadRequest, not 404", async () => {
      const dto = noDraftDto();
      definitionsService.findByFormId.mockRejectedValue(
        AppError.notFound("Form definition", {
          formId: dto.formId,
          version: dto.formVersion,
        }),
      );
      definitionsService.getRecipe.mockResolvedValue(mockContract() as never);

      await expect(service.run(dto)).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(service.run(dto)).rejects.toThrow(/unpublished preview/);
      // The probe looks past the visibility gate: the recipe exists but is
      // hidden from the public, so it is rejected rather than 404'd.
      expect(definitionsService.getRecipe).toHaveBeenCalledWith({
        formId: dto.formId,
        bypassVisibility: true,
      });
    });

    it("bypassVisibility submission resolves a published-but-flagged form (no 400)", async () => {
      // A ?preview= submission carries bypassVisibility: the published recipe
      // of a non-public form resolves at step 1, so the unpublished-recipe guard
      // is never reached and submission proceeds (#1682).
      const contract = mockContract();
      const dto = { ...noDraftDto(), bypassVisibility: true };
      definitionsService.findByFormId.mockResolvedValue(contract);

      const result = await service.run(dto);

      expect(definitionsService.findByFormId).toHaveBeenCalledWith({
        formId: dto.formId,
        includeProcessors: true,
        bypassVisibility: true,
      });
      expect(definitionsService.getRecipe).not.toHaveBeenCalled();
      expect(result.contract).toBe(contract);
    });

    it("genuinely unknown recipe → still 404 NotFound", async () => {
      const dto = noDraftDto();
      definitionsService.findByFormId.mockRejectedValue(
        AppError.notFound("Form definition", {
          formId: dto.formId,
          version: dto.formVersion,
        }),
      );
      definitionsService.getRecipe.mockResolvedValue(null);

      await expect(service.run(dto)).rejects.toBeInstanceOf(NotFoundException);
    });

    it("published recipe → unaffected, getRecipe not called", async () => {
      const contract = mockContract();
      definitionsService.findByFormId.mockResolvedValue(contract);

      const result = await service.run(noDraftDto());

      expect(definitionsService.getRecipe).not.toHaveBeenCalled();
      expect(result.contract).toBe(contract);
    });

    it("non-NotFound error from findByFormId is re-thrown unchanged", async () => {
      const dto = noDraftDto();
      const boom = new Error("database exploded");
      definitionsService.findByFormId.mockRejectedValue(boom);

      await expect(service.run(dto)).rejects.toBe(boom);
      expect(definitionsService.getRecipe).not.toHaveBeenCalled();
    });
  });

  describe("validateActiveFields", () => {
    beforeEach(() => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());
    });

    it("does not throw when all active fields are valid", async () => {
      await expect(service.run(baseDto())).resolves.toBeDefined();
    });

    // #183: the check refuses a key outside this form's own prefix.
    it("checks the files against the submitted form's id", async () => {
      await service.run(baseDto());
      expect(
        module.get(FilesService).verifySubmissionFiles,
      ).toHaveBeenCalledWith(
        "passport-renewal",
        expect.any(Map),
        expect.anything(),
      );
    });

    // #2939: FilesService refuses a file GuardDuty hasn't tagged clean; the
    // pipeline must turn that into a 422 before anything is persisted.
    it("rejects with 422 when a file fails the malware scan check", async () => {
      const fileErrors = {
        "personal-info": { proof: [INFECTED_FILE_MESSAGE] },
      };
      vi.mocked(
        module.get(FilesService).verifySubmissionFiles,
      ).mockResolvedValue(fileErrors);
      const err = await service.run(baseDto()).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(UnprocessableEntityException);
      expect(
        JSON.stringify((err as UnprocessableEntityException).getResponse()),
      ).toContain(INFECTED_FILE_MESSAGE);
    });

    it("throws UnprocessableEntityException with per-field errors when required fields empty", async () => {
      const dto = baseDto();
      dto.values = { "personal-info": { "first-name": "", surname: "" } };

      await expect(service.run(dto)).rejects.toBeInstanceOf(
        UnprocessableEntityException,
      );
    });

    it("returns flat per-field errors for non-repeatable steps (backwards-compat)", async () => {
      const dto = baseDto();
      dto.values = { "personal-info": { "first-name": "", surname: "" } };
      await expect(service.run(dto)).rejects.toMatchObject({
        response: {
          errors: {
            "personal-info": expect.objectContaining({
              "first-name": expect.any(Array),
              surname: expect.any(Array),
            }),
          },
        },
      });
    });

    it("only validates active primitives — skips hidden fields", async () => {
      const contract = mockContract({
        steps: [
          {
            stepId: "personal-info",
            elements: [
              {
                ...primitiveText("first-name", true),
                behaviours: [
                  {
                    type: "fieldConditionalOn",
                    targetFieldId: "show-name",
                    operator: "equal",
                    value: "yes",
                  },
                ],
              },
              primitiveText("surname", true),
            ],
            behaviours: [],
          },
        ],
      } as unknown as Partial<ServiceContract>);

      definitionsService.findByFormId.mockResolvedValue(contract);

      const dto = baseDto();
      // first-name is hidden (show-name !== "yes"), so required check should be skipped
      dto.values = {
        "personal-info": { "first-name": "", surname: "Aurelius" },
      };

      await expect(service.run(dto)).resolves.toBeDefined();
    });

    // case-management#213: an omitted step used to be skipped, so `values: {}`
    // passed validation on every form and created a case with no data.
    it("rejects an empty payload, naming the required fields", async () => {
      const dto = { ...baseDto(), values: {} };

      await expect(service.run(dto)).rejects.toMatchObject({
        response: {
          errors: {
            "personal-info": {
              "first-name": expect.any(Array),
              surname: expect.any(Array),
            },
          },
        },
      });
    });

    it("rejects a visible step left out of an otherwise complete payload", async () => {
      definitionsService.findByFormId.mockResolvedValue(
        mockContract({
          steps: [
            {
              stepId: "personal-info",
              elements: [primitiveText("first-name", true)],
              behaviours: [],
            },
            {
              stepId: "contact",
              elements: [primitiveText("email", true)],
              behaviours: [],
            },
          ],
        } as unknown as Partial<ServiceContract>),
      );
      const dto = {
        ...baseDto(),
        values: { "personal-info": { "first-name": "Marcus" } },
      };

      await expect(service.run(dto)).rejects.toMatchObject({
        response: { errors: { contact: { email: expect.any(Array) } } },
      });
    });

    it("accepts an omitted step that is hidden or has no required fields, without storing it", async () => {
      definitionsService.findByFormId.mockResolvedValue(
        mockContract({
          steps: [
            {
              stepId: "personal-info",
              elements: [primitiveText("first-name", true)],
              behaviours: [],
            },
            {
              stepId: "extras",
              elements: [primitiveText("nickname")],
              behaviours: [],
            },
            {
              stepId: "spouse",
              elements: [primitiveText("spouse-name", true)],
              behaviours: [
                {
                  type: "stepConditionalOn",
                  targetStepId: "personal-info",
                  targetFieldId: "first-name",
                  operator: "equal",
                  value: "married",
                },
              ],
            },
          ],
        } as unknown as Partial<ServiceContract>),
      );
      const dto = {
        ...baseDto(),
        values: { "personal-info": { "first-name": "Marcus" } },
      };

      const { normalizedValues } = await service.run(dto);
      expect(normalizedValues).toEqual({
        "personal-info": { "first-name": "Marcus" },
      });
    });

    // jobstart-plus-programme: `disability-support` shows when
    // `disability-eligibility` is not "yes". When that field is hidden (applicant
    // under 25) the forms app strips its stale "yes" from the payload but still
    // hid the step from it, so the API must not demand the step's answers.
    it("accepts an omitted step whose condition rests on an answer the payload leaves out", async () => {
      definitionsService.findByFormId.mockResolvedValue(
        mockContract({
          steps: [
            {
              stepId: "applicant-details",
              elements: [
                primitiveText("applicant-dob", true),
                primitiveText("disability-eligibility"),
              ],
              behaviours: [],
            },
            {
              stepId: "disability-support",
              elements: [primitiveText("has-disability", true)],
              behaviours: [
                {
                  type: "stepConditionalOn",
                  targetStepId: "applicant-details",
                  targetFieldId: "disability-eligibility",
                  operator: "notEqual",
                  value: "yes",
                },
              ],
            },
          ],
        } as unknown as Partial<ServiceContract>),
      );
      const dto = {
        ...baseDto(),
        values: { "applicant-details": { "applicant-dob": "2006-06-15" } },
      };

      await expect(service.run(dto)).resolves.toBeDefined();
    });
  });

  describe("buildAuditTrail", () => {
    it("schemaVersion is 2", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const { auditTrail } = await service.run(baseDto());
      expect(auditTrail.schemaVersion).toBe(2);
    });

    it("stamps the v1 recipe's format as formSchemaVersion 1, apart from its own schemaVersion (#47)", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const { auditTrail } = await service.run(baseDto());
      expect(auditTrail.formSchemaVersion).toBe(1);
    });

    it("stamps a definition that carries schemaVersion as formSchemaVersion 2 (#47)", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue({
        ...mockContract(),
        schemaVersion: 2,
      } as ServiceContract);

      const { auditTrail } = await service.run(baseDto());
      expect(auditTrail.formSchemaVersion).toBe(2);
    });

    it("records activeFieldIds and hiddenFieldIds from ConditionResult", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const { auditTrail } = await service.run(baseDto());
      expect(auditTrail.activeFieldIds["personal-info"]).toEqual(
        expect.arrayContaining(["first-name", "surname"]),
      );
    });

    it("visitedPages derived from draft.lastActivePage", async () => {
      draftsService.findById.mockResolvedValue(
        mockDraft({ lastActivePage: 2 }),
      );
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const { auditTrail } = await service.run(baseDto());
      expect(auditTrail.visitedPages).toEqual([0, 1, 2]);
    });

    it("includes pinnedFormVersion and draftId", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const { auditTrail } = await service.run(baseDto());
      expect(auditTrail.pinnedFormVersion).toBe("1.0.0");
      expect(auditTrail.draftId).toBe("draft-001");
    });

    it("submittedAt is a valid ISO-8601 string", async () => {
      draftsService.findById.mockResolvedValue(mockDraft());
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const { auditTrail } = await service.run(baseDto());
      expect(new Date(auditTrail.submittedAt).toISOString()).toBe(
        auditTrail.submittedAt,
      );
    });

    it("visitedPages is empty when draft is null (no-draft path)", async () => {
      // Branch: `draft ? [...] : []` — the else arm
      definitionsService.findByFormId.mockResolvedValue(mockContract());

      const dto = { ...baseDto(), draftId: undefined };
      const { auditTrail } = await service.run(dto);
      expect(auditTrail.visitedPages).toEqual([]);
    });

    it("hiddenFieldIds is populated for a hidden step that has hiddenFieldIds entry", async () => {
      // Branch: `if (flat) hiddenFieldIds[stepId]` — the if-taken arm via a hidden step
      // We need a step that is conditionally hidden so hiddenFieldIds.get(stepId) returns a Set.
      // The correct step-level behaviour type is "stepConditionalOn".
      const contract = mockContract({
        steps: [
          {
            stepId: "trigger-step",
            elements: [primitiveText("show-toggle")],
            behaviours: [],
          },
          {
            stepId: "conditional-step",
            elements: [primitiveText("hidden-field")],
            behaviours: [
              {
                type: "stepConditionalOn",
                targetFieldId: "show-toggle",
                operator: "equal",
                value: "yes",
              } as any,
            ],
          },
        ],
      } as unknown as Partial<ServiceContract>);

      definitionsService.findByFormId.mockResolvedValue(contract);

      // The step is hidden because show-toggle !== "yes"
      const dto = {
        ...baseDto(),
        draftId: undefined,
        values: { "trigger-step": { "show-toggle": "no" } },
      };

      const { auditTrail } = await service.run(dto);
      // The step is hidden — hiddenStepIds should contain it
      expect(auditTrail.hiddenStepIds).toContain("conditional-step");
      // The branch `if (flat) hiddenFieldIds[stepId]` should have populated hiddenFieldIds
      expect(auditTrail.hiddenFieldIds["conditional-step"]).toContain(
        "hidden-field",
      );
    });
  });

  describe("validate — uncovered branch paths", () => {
    it("stepLevelErrors includes plural 'ies' message when min > 1", async () => {
      // Branch: `repeatable.min === 1 ? "y" : "ies"` — the "ies" arm
      // For a repeatable step, foldErrors wraps errors as { _step: [...], instances: [...] }
      const contract = mockContract({
        steps: [
          {
            stepId: "repeatable-step",
            elements: [primitiveText("field-a")],
            behaviours: [{ type: "repeatable", min: 2, max: 5 }],
          },
        ],
      } as unknown as Partial<ServiceContract>);
      definitionsService.findByFormId.mockResolvedValue(contract);
      draftsService.findById.mockResolvedValue(mockDraft());

      // Provide exactly one entry (below min of 2) so stepLevelErrors fires
      const dto = {
        ...baseDto(),
        values: {
          "repeatable-step": [{ "field-a": "entry-1" }],
        },
      };

      await expect(service.run(dto)).rejects.toMatchObject({
        response: expect.objectContaining({
          errors: expect.objectContaining({
            "repeatable-step": expect.objectContaining({
              _step: expect.arrayContaining([expect.stringContaining("ies")]),
            }),
          }),
        }),
      });
    });

    it("skips repeatable min check when step is not in submitted payload (!hasKey path)", async () => {
      // Branch: `if (!hasKey) continue` — step has repeatable but stepId absent from allValues
      const contract = mockContract({
        steps: [
          {
            stepId: "personal-info",
            elements: [
              primitiveText("first-name", true),
              primitiveText("surname", true),
            ],
            behaviours: [],
          },
          {
            stepId: "optional-repeatable",
            elements: [primitiveText("extra-field")],
            behaviours: [{ type: "repeatable", min: 1, max: 5 }],
          },
        ],
      } as unknown as Partial<ServiceContract>);
      definitionsService.findByFormId.mockResolvedValue(contract);
      draftsService.findById.mockResolvedValue(mockDraft());

      // Only provide the required step; omit optional-repeatable entirely
      const dto = {
        ...baseDto(),
        values: {
          "personal-info": { "first-name": "Marcus", surname: "Aurelius" },
        },
      };

      // Should resolve without stepLevel errors since the step key is absent
      await expect(service.run(dto)).resolves.toBeDefined();
    });

    it("stepLevelErrors uses singular 'entry' message when min === 1", async () => {
      // Branch: `repeatable.min === 1 ? "y" : "ies"` — the "y" arm
      const contract = mockContract({
        steps: [
          {
            stepId: "singular-step",
            elements: [primitiveText("field-b")],
            behaviours: [{ type: "repeatable", min: 1, max: 3 }],
          },
        ],
      } as unknown as Partial<ServiceContract>);
      definitionsService.findByFormId.mockResolvedValue(contract);
      draftsService.findById.mockResolvedValue(mockDraft());

      // Provide an empty array (count=0 < min=1)
      const dto = {
        ...baseDto(),
        values: {
          "singular-step": [],
        },
      };

      await expect(service.run(dto)).rejects.toMatchObject({
        response: expect.objectContaining({
          errors: expect.objectContaining({
            "singular-step": expect.objectContaining({
              _step: expect.arrayContaining([expect.stringContaining("entry")]),
            }),
          }),
        }),
      });
    });
  });

  describe("buildAuditTrail — multi-instance branches", () => {
    it("encodes activeFieldIds as string[][] for repeatable steps (multiple instances)", async () => {
      // Branch: `instArr.length !== 1` for activeFieldsByInstance
      // A repeatable step with multiple instances will have instArr.length > 1
      const contract = mockContract({
        steps: [
          {
            stepId: "repeatable-step",
            elements: [primitiveText("field-a"), primitiveText("field-b")],
            behaviours: [{ type: "repeatable", min: 1, max: 5 }],
          },
        ],
      } as unknown as Partial<ServiceContract>);
      definitionsService.findByFormId.mockResolvedValue(contract);
      draftsService.findById.mockResolvedValue(mockDraft());

      // Submit two instances
      const dto = {
        ...baseDto(),
        values: {
          "repeatable-step": [
            { "field-a": "a1", "field-b": "b1" },
            { "field-a": "a2", "field-b": "b2" },
          ],
        },
      };

      const { auditTrail } = await service.run(dto);

      // Should be an array of arrays (one inner array per instance)
      expect(Array.isArray(auditTrail.activeFieldIds["repeatable-step"])).toBe(
        true,
      );
      const perInstance = auditTrail.activeFieldIds[
        "repeatable-step"
      ] as string[][];
      expect(perInstance).toHaveLength(2);
      expect(perInstance[0]).toEqual(
        expect.arrayContaining(["field-a", "field-b"]),
      );
    });
  });

  // Answers by page key, then question key; a repeating page's entries a
  // list under its key (#7).
  describe("a v2 form (#57)", () => {
    const resolveV2 = (definition: PlacedForm) => {
      definitionsService.findV2ByFormId.mockResolvedValue({
        definition,
        served: {} as v2.ServedForm,
      });
    };
    const v2Dto = (values: SubmissionValues): SubmitDto => ({
      idempotencyKey: "idem-v2",
      formId: V2_ID,
      values,
    });

    // #5's worked example, hydrated as findV2ByFormId returns it. Applying
    // for yourself hides the person and business pages and the permission
    // question. `applying-for-who` is submitted under its key, `applying-for`.
    const workedExample = async () =>
      hydrateDefinition((await v2Definition()) as v2.FormDefinition);
    const vehicles = [
      { "application-type": "new", "vehicle-registration-number": "M 1234" },
      { "application-type": "renew", "vehicle-registration-number": "M 5678" },
    ];
    const answers = (): SubmissionValues => ({
      "applying-for": { "applying-for": "yourself" },
      "personal-and-contact-details": {
        "applicant-first-name": "Jane",
        "applicant-last-name": "Doe",
        "applicant-telephone": ["+1 246 418 1234"],
        "applicant-email": "jane@example.com",
        "applicant-address-line-1": "1 Bay Street",
        "applicant-parish": "st-michael",
      },
      "operator-address": {
        "operator-address-line-1": "2 Broad Street",
        "operator-parish": "st-michael",
        "operator-address-coordinates": "13.1,-59.6",
      },
      "vehicle-details": vehicles,
      declaration: { "declaration-confirmed": "confirmed" },
    });

    it("stores the shown answers in #7's shape, leaving hidden ones out", async () => {
      const definition = await workedExample();
      resolveV2(definition);
      const values = answers();
      values["applying-for"] = {
        "applying-for": "yourself",
        "has-permission": "yes",
      };
      values["person-details"] = { "person-first-name": "John" };

      const result = await service.run(v2Dto(values));

      expect(result.contract).toBe(definition);
      expect(result.normalizedValues).toEqual(answers());
    });

    it("records shown and hidden pages and questions by key, per repeat entry", async () => {
      resolveV2(await workedExample());

      const { auditTrail } = await service.run(v2Dto(answers()));

      expect(auditTrail).toMatchObject({
        schemaVersion: 2,
        formSchemaVersion: 2,
        pinnedFormVersion: null,
        draftId: null,
        activeStepIds: [
          "applying-for",
          "personal-and-contact-details",
          "operator-address",
          "vehicle-details",
          "check-your-answers",
          "declaration",
          "submission-confirmation",
        ],
        hiddenStepIds: ["person-details", "business-details"],
      });
      expect(auditTrail.activeFieldIds["applying-for"]).toEqual([
        "applying-for",
      ]);
      expect(auditTrail.hiddenFieldIds["applying-for"]).toEqual([
        "has-permission",
      ]);
      expect(auditTrail.activeFieldIds["vehicle-details"]).toEqual([
        ["application-type", "vehicle-registration-number"],
        ["application-type", "vehicle-registration-number"],
      ]);
      expect(auditTrail.hiddenFieldIds["vehicle-details"]).toEqual([[], []]);
      expect(auditTrail.activeFieldIds["business-details"]).toEqual([]);
      expect(auditTrail.hiddenFieldIds["business-details"]).toEqual([
        "business-name",
        "business-relationship",
      ]);
    });

    // A page's `min` is at least 1, so a shown repeating page with no
    // entries never passes. Left out of the payload, it is judged as having
    // none (#115's owner decision): clients send every shown repeating page.
    it.each([
      ["with no entries", { ...answers(), "vehicle-details": [] }],
      [
        "left out",
        Object.fromEntries(
          Object.entries(answers()).filter(
            ([key]) => key !== "vehicle-details",
          ),
        ),
      ],
    ])(
      "refuses a shown repeating page %s with a 422 under _step",
      async (_, values) => {
        resolveV2(await workedExample());

        await expect(service.run(v2Dto(values))).rejects.toMatchObject({
          status: 422,
          response: {
            errors: {
              "vehicle-details": {
                _step: ["Provide at least 1 entry"],
                instances: [],
              },
            },
          },
        });
      },
    );

    it("refuses more entries than a shown page's max with a 422 under _step", async () => {
      resolveV2(await workedExample());
      const values = {
        ...answers(),
        "vehicle-details": Array.from({ length: 21 }, () => vehicles[0]),
      };

      await expect(service.run(v2Dto(values))).rejects.toMatchObject({
        status: 422,
        response: {
          errors: {
            "vehicle-details": { _step: ["Provide at most 20 entries"] },
          },
        },
      });
    });

    // Owner decision on #214: a repeating question's answered items are
    // counted against its `min` and `max`, on the question. The worked
    // example's telephone repeats 1 to 3; the test raises its `min` to 2.
    describe("a repeating question's item count (#214)", () => {
      const phones = (n: number) => Array<string>(n).fill("+1 246 418 1234");
      const withPhones = (n: number) => ({
        ...answers(),
        "personal-and-contact-details": {
          ...answers()["personal-and-contact-details"],
          "applicant-telephone": phones(n),
        },
      });
      const atLeastTwo = async () => {
        const definition = await workedExample();
        for (const page of definition.steps)
          for (const element of page.elements)
            if (element.type === "question" && element.kind !== "hidden")
              if (element.repeat)
                element.repeat = { ...element.repeat, min: 2 };
        resolveV2(definition);
      };

      it.each([
        ["more than its max", 4, "Provide at most 3 entries"],
        ["fewer than its min", 1, "Provide at least 2 entries"],
      ])("refuses %s with a 422 on the question", async (_, count, message) => {
        await atLeastTwo();

        await expect(
          service.run(v2Dto(withPhones(count))),
        ).rejects.toMatchObject({
          status: 422,
          response: {
            errors: {
              "personal-and-contact-details": {
                "applicant-telephone": [message],
              },
            },
          },
        });
      });

      it("accepts a count within its min and max", async () => {
        await atLeastTwo();

        const result = await service.run(v2Dto(withPhones(3)));

        expect(
          result.normalizedValues["personal-and-contact-details"],
        ).toMatchObject({ "applicant-telephone": phones(3) });
      });
    });

    it.each([
      ["an unknown page key", { "no-such-page": {} }, "unknown_step"],
      [
        "a question's id where its key belongs",
        { "applying-for": { "applying-for-who": "yourself" } },
        "unknown_field",
      ],
      [
        "a repeating page's entry not in a list",
        { "vehicle-details": vehicles[0] },
        "expected_array_got_object",
      ],
      [
        "a page that doesn't repeat as a list",
        { "applying-for": [{ "applying-for": "yourself" }] },
        "expected_object_got_array",
      ],
      [
        "a client's own _calculated",
        { ...answers(), _calculated: { "next-age": 43 } },
        "unknown_step",
      ],
      [
        "more than 500 entries",
        { "vehicle-details": Array.from({ length: 501 }, () => vehicles[0]) },
        "too_many_instances",
      ],
    ])("rejects %s with a 400", async (_, values, reason) => {
      resolveV2(await workedExample());

      await expect(service.run(v2Dto(values))).rejects.toMatchObject({
        status: 400,
        response: { errors: [expect.objectContaining({ reason })] },
      });
    });

    // Questions the worked example lacks: a number, a date, a file and one
    // kept out of the submission.
    const question = (id: string, fields: object) => ({
      type: "question",
      id,
      label: id,
      ...fields,
    });
    const smallForm = (pages: object[], logic: object[] = []) =>
      ({
        schemaVersion: 2,
        id: "small-form",
        title: "Small form",
        mode: "application",
        locale: "en-GB",
        timeZone: "America/Barbados",
        settings: { visibility: "public", hiddenAnswers: "retain" },
        steps: [
          ...pages,
          {
            id: "check-your-answers",
            role: "review",
            title: "Check",
            elements: [],
          },
          { id: "done", role: "confirmation", title: "Done", elements: [] },
        ],
        logic,
      }) as unknown as PlacedForm;
    // Its key isn't its id, nor are its file question's and the repeating
    // page's: everything the answers are grouped by is the key (#7).
    const about = {
      id: "about",
      key: "applicant",
      role: "questions",
      title: "About you",
      elements: [
        question("age", { kind: "number" }),
        question("born", { kind: "date" }),
        question("note", { kind: "text", submit: false }),
        question("documents", { key: "proof", kind: "file", config: {} }),
      ],
    };
    const people = {
      id: "people",
      key: "persons",
      role: "questions",
      title: "People",
      repeat: { min: 1, addLabel: "Add another?" },
      elements: [question("person-name", { key: "name", kind: "text" })],
    };
    const upload = {
      key: `uploads/${V2_ID}/applicant/proof/2026/12/abc-id.pdf`,
      name: "id.pdf",
      size: 1024,
      type: "application/pdf",
    };

    it("stores parsed answers; a file item as only its key, name, size and type", async () => {
      resolveV2(smallForm([about]));
      const values = {
        applicant: {
          age: "42",
          born: "1984-02-29",
          note: "kept out",
          proof: [
            {
              ...upload,
              url: "https://signed.example",
              scanStatus: "clean",
              confirmToken: "secret",
              preview: "data:image/png;base64,AAAA",
            },
          ],
        },
      };

      const { normalizedValues } = await service.run(v2Dto(values));

      expect(normalizedValues).toStrictEqual({
        applicant: { age: 42, born: "1984-02-29", proof: [upload] },
      });
      expect(
        module.get(FilesService).verifySubmissionFiles,
      ).toHaveBeenCalledWith(
        V2_ID,
        new Map([["applicant", new Set(["proof"])]]),
        values,
      );
    });

    it("stores a file item on a repeating page as only its key, name, size and type", async () => {
      resolveV2(
        smallForm([
          {
            ...people,
            elements: [
              question("documents", { key: "proof", kind: "file", config: {} }),
            ],
          },
        ]),
      );

      const { normalizedValues } = await service.run(
        v2Dto({
          persons: [
            { proof: [{ ...upload, confirmToken: "secret", url: "u" }] },
            { proof: [{ ...upload, confirmToken: "secret2" }] },
          ],
        }),
      );

      expect(normalizedValues).toStrictEqual({
        persons: [{ proof: [upload] }, { proof: [upload] }],
      });
    });

    it("keys the stored values and the audit trail by page and question key, never id", async () => {
      resolveV2(
        smallForm(
          [about, people],
          [
            {
              id: "no-proof-for-children",
              when: { op: "lt", left: { answer: "age" }, right: 18 },
              actions: [
                { type: "setVisible", targets: ["documents"], value: false },
              ],
            },
          ],
        ),
      );

      const { normalizedValues, auditTrail } = await service.run(
        v2Dto({
          applicant: { age: 12, proof: [upload] },
          persons: [{ name: "Ann" }, { name: "Bo" }],
        }),
      );

      expect(normalizedValues).toEqual({
        applicant: { age: 12 },
        persons: [{ name: "Ann" }, { name: "Bo" }],
      });
      expect(auditTrail).toMatchObject({
        activeStepIds: ["applicant", "persons", "check-your-answers", "done"],
        hiddenStepIds: [],
        activeFieldIds: {
          applicant: ["age", "born", "note"],
          persons: [["name"], ["name"]],
        },
        hiddenFieldIds: { applicant: ["proof"], persons: [[], []] },
      });
      expect(
        module.get(FilesService).verifySubmissionFiles,
      ).toHaveBeenCalledWith(
        V2_ID,
        new Map([["applicant", new Set(["proof"])]]),
        expect.anything(),
      );
    });

    it("rejects answers under a page's or a question's id with a 400", async () => {
      resolveV2(smallForm([about, people]));

      const byId: SubmissionValues[] = [
        { about: { age: 42 } },
        { applicant: { documents: [upload] } },
        { people: [{ name: "Ann" }] },
        { persons: [{ "person-name": "Ann" }] },
      ];
      for (const values of byId)
        await expect(service.run(v2Dto(values))).rejects.toMatchObject({
          status: 400,
        });
    });

    it("refuses a file the check refuses with a 422 under the page and question keys", async () => {
      resolveV2(smallForm([about]));
      const bundle = { applicant: { proof: [INFECTED_FILE_MESSAGE] } };
      vi.mocked(
        module.get(FilesService).verifySubmissionFiles,
      ).mockResolvedValue(bundle);

      await expect(
        service.run(v2Dto({ applicant: { proof: [upload] } })),
      ).rejects.toMatchObject({ status: 422, response: { errors: bundle } });
    });

    it("gives errors #7's 422 body: by question key, and per entry on a repeating page", async () => {
      const error = (target: string, message: string) => ({
        type: "error",
        target,
        message,
      });
      const is = (id: string, value: unknown) => ({
        op: "eq",
        left: { answer: id },
        right: value,
      });
      resolveV2(
        smallForm(
          [about, people],
          [
            {
              id: "adult",
              when: { op: "lt", left: { answer: "age" }, right: 18 },
              actions: [
                error("age", "You must be 18 or older"),
                error("people", "Ask an adult to apply"),
              ],
            },
            {
              id: "not-x",
              scope: "people",
              when: is("person-name", "X"),
              actions: [error("person-name", "Enter a real name")],
            },
          ],
        ),
      );

      await expect(
        service.run(
          v2Dto({
            applicant: { age: 12 },
            persons: [{ name: "Ann" }, { name: "X" }],
          }),
        ),
      ).rejects.toMatchObject({
        status: 422,
        response: {
          errors: {
            applicant: { age: ["You must be 18 or older"] },
            persons: {
              _step: ["Ask an adult to apply"],
              instances: [{}, { name: ["Enter a real name"] }],
            },
          },
        },
      });
    });

    // v1's cases (this spec's and the integration spec's), judged by the
    // shared runtime's verdict (#59, #115).
    describe("judged by the shared runtime (#59)", () => {
      const required = (message: string) => ({
        required: { value: true, message },
      });
      const page = (id: string, elements: object[], fields: object = {}) => ({
        id,
        role: "questions",
        title: id,
        elements,
        ...fields,
      });
      const text = (id: string, fields: object = {}) =>
        question(id, { kind: "text", ...fields });
      const when = (id: string, op: string, value: unknown) => ({
        op,
        left: { answer: id },
        right: value,
      });
      const show = (target: string, condition: object, value = true) => ({
        id: `show-${target}`,
        when: condition,
        actions: [{ type: "setVisible", targets: [target], value }],
      });
      // The 422's errors, exactly; a run that passes has none.
      const errorsOf = async (values: SubmissionValues) =>
        (
          (await service.run(v2Dto(values)).catch((e: unknown) => e)) as {
            response?: { errors?: unknown };
          }
        ).response?.errors;
      const fullName = page("name", [
        text("full-name", required("Enter your full name")),
      ]);

      it("refuses an empty payload, naming the required questions", async () => {
        resolveV2(smallForm([fullName]));

        expect(await errorsOf({})).toEqual({
          name: { "full-name": ["Enter your full name"] },
        });
      });

      // #179's review: an omitted page that doesn't repeat gets the flat
      // shape, never `{ instances: [] }`.
      it("refuses a shown page left out of an otherwise complete payload", async () => {
        resolveV2(
          smallForm([
            fullName,
            page("contact", [text("email", required("Enter your email"))]),
          ]),
        );

        expect(await errorsOf({ name: { "full-name": "Ann" } })).toEqual({
          contact: { email: ["Enter your email"] },
        });
      });

      it("accepts a left-out page that is hidden or asks nothing required, without storing it", async () => {
        resolveV2(
          smallForm(
            [
              fullName,
              page("extras", [text("nickname")]),
              page("spouse", [text("spouse-name", required("Enter a name"))], {
                visible: false,
              }),
            ],
            [show("spouse", when("full-name", "eq", "married"))],
          ),
        );

        const { normalizedValues } = await service.run(
          v2Dto({ name: { "full-name": "Ann" } }),
        );

        expect(normalizedValues).toEqual({ name: { "full-name": "Ann" } });
      });

      // jobstart-plus-programme: a page that shows on an answer the payload
      // leaves out stays hidden, as v1's `withOmittedSteps` skips it.
      it("judges a left-out page that shows on an answer only once that answer is given", async () => {
        resolveV2(
          smallForm(
            [
              page("details", [text("eligibility")]),
              page("support", [text("needs", required("Enter your needs"))], {
                visible: false,
              }),
            ],
            [show("support", when("eligibility", "ne", "yes"))],
          ),
        );

        expect(await errorsOf({ details: {} })).toBeUndefined();
        expect(await errorsOf({ details: { eligibility: "no" } })).toEqual({
          support: { needs: ["Enter your needs"] },
        });
      });

      it.each([
        [
          "a hidden question isn't judged; setRequired relaxes one and requires another",
          { job: "none" },
          { work: { nickname: ["Enter a nickname"] } },
        ],
        [
          "a relaxed question's other rules still run when it is answered",
          { job: "none", nickname: "Al", middle: "A" },
          { work: { middle: ["Enter at least 2 letters"] } },
        ],
        [
          "without the conditions, the questions are judged as written",
          { job: "builder" },
          {
            work: {
              employer: ["Enter your employer"],
              middle: ["Enter your middle name"],
            },
          },
        ],
      ])("%s", async (_, answers, errors) => {
        const none = when("job", "eq", "none");
        resolveV2(
          smallForm(
            [
              page("work", [
                text("job"),
                text("employer", required("Enter your employer")),
                text("middle", {
                  ...required("Enter your middle name"),
                  validation: [
                    {
                      id: "short",
                      type: "minLength",
                      value: 2,
                      message: "Enter at least 2 letters",
                    },
                  ],
                }),
                text("nickname", {
                  required: { value: false, message: "Enter a nickname" },
                }),
              ]),
            ],
            [
              show("employer", none, false),
              {
                id: "no-job",
                when: none,
                actions: [
                  { type: "setRequired", target: "middle", value: false },
                  { type: "setRequired", target: "nickname", value: true },
                ],
              },
            ],
          ),
        );

        expect(await errorsOf({ work: answers })).toEqual(errors);
      });

      it("runs a rule whose bound reads another answer", async () => {
        resolveV2(
          smallForm([
            page("pay", [
              question("minimum-wage", { kind: "number" }),
              question("salary", {
                kind: "number",
                validation: [
                  {
                    id: "above-minimum",
                    type: "minimum",
                    value: { answer: "minimum-wage" },
                    message: "Enter more than the minimum wage",
                  },
                ],
              }),
            ]),
          ]),
        );

        expect(
          await errorsOf({ pay: { "minimum-wage": 100, salary: 90 } }),
        ).toEqual({ pay: { salary: ["Enter more than the minimum wage"] } });
        expect(
          await errorsOf({ pay: { "minimum-wage": 100, salary: 150 } }),
        ).toBeUndefined();
      });

      it("refuses a file of the wrong type or size before checking it is stored", async () => {
        resolveV2(
          smallForm([
            page("applicant", [
              question("documents", {
                key: "proof",
                kind: "file",
                config: {},
                validation: [
                  {
                    id: "pdf",
                    type: "fileTypes",
                    value: ["pdf"],
                    message: "The file must be a PDF",
                  },
                  {
                    id: "small",
                    type: "maxFileSize",
                    value: 1,
                    unit: "MB",
                    message: "The file must be smaller than 1MB",
                  },
                ],
              }),
            ]),
          ]),
        );
        const exe = { ...upload, name: "id.exe", type: "application/x-exe" };

        expect(
          await errorsOf({
            applicant: { proof: [{ ...exe, size: 2 * 1024 * 1024 }] },
          }),
        ).toEqual({
          applicant: {
            proof: [
              "The file must be a PDF",
              "The file must be smaller than 1MB",
            ],
          },
        });
        expect(
          module.get(FilesService).verifySubmissionFiles,
        ).not.toHaveBeenCalled();
      });

      it("refuses an answer it can't read with a 422, never dropping it", async () => {
        resolveV2(smallForm([about]));

        expect(await errorsOf({ applicant: { age: "forty" } })).toEqual({
          applicant: { age: ["Enter a number, like 1250 or 0.50"] },
        });
      });

      const members = (fields: object = {}, logic: object[] = []) =>
        smallForm(
          [
            page(
              "members",
              [
                text("has-job"),
                text("employer", required("Enter the employer")),
              ],
              {
                repeat: { min: 1, max: 3, addLabel: "Add another?" },
                ...fields,
              },
            ),
          ],
          logic,
        );

      it("judges each entry of a repeating page on its own", async () => {
        resolveV2(members());

        expect(await errorsOf({ members: [{ employer: "Acme" }, {}] })).toEqual(
          {
            members: { instances: [{}, { employer: ["Enter the employer"] }] },
          },
        );
      });

      it("runs an entry's own logic: a question hidden in one entry is neither judged nor stored", async () => {
        resolveV2(
          members({}, [
            {
              ...show("employer", when("has-job", "eq", "no"), false),
              scope: "members",
            },
          ]),
        );

        expect(
          await errorsOf({
            members: [{ "has-job": "no" }, { "has-job": "yes" }],
          }),
        ).toEqual({
          members: { instances: [{}, { employer: ["Enter the employer"] }] },
        });
        const { normalizedValues } = await service.run(
          v2Dto({
            members: [
              { "has-job": "no", employer: "Stale" },
              { "has-job": "yes", employer: "Acme" },
            ],
          }),
        );
        expect(normalizedValues).toEqual({
          members: [
            { "has-job": "no" },
            { "has-job": "yes", employer: "Acme" },
          ],
        });
      });

      it.each([
        ["with no entries", { members: [] }],
        ["left out", {}],
      ])(
        "doesn't count a hidden repeating page's entries when it is sent %s",
        async (_, values) => {
          resolveV2(members({ visible: false }));

          const { normalizedValues } = await service.run(v2Dto(values));

          expect(normalizedValues).toEqual({});
        },
      );

      // `today` and `submittedAt` are pinned once, in the form's time zone,
      // so the day stored is the audit trail's (#181).
      it("stores the submitted calculated values under _calculated, worked out on the server", async () => {
        resolveV2({
          ...smallForm([about]),
          calculated: [
            {
              id: "next-age",
              valueType: "number",
              expression: { op: "add", args: [{ answer: "age" }, 1] },
              submit: true,
            },
            {
              id: "received-on",
              valueType: "date",
              expression: { context: "today" },
              submit: true,
            },
          ],
        } as PlacedForm);
        vi.useFakeTimers({ toFake: ["Date"] });
        // 10 December in Barbados, 11 December in UTC.
        vi.setSystemTime(new Date("2026-12-11T02:00:00.000Z"));
        // The clock moves between the verdict and the audit trail: the trail
        // keeps the moment the verdict was given.
        vi.mocked(
          module.get(FilesService).verifySubmissionFiles,
        ).mockImplementationOnce(async () => {
          vi.setSystemTime(new Date("2026-12-11T05:00:00.000Z"));
          return {};
        });

        try {
          const { normalizedValues, auditTrail } = await service.run(
            v2Dto({ applicant: { age: 42 } }),
          );

          expect(normalizedValues).toEqual({
            applicant: { age: 42 },
            _calculated: { "next-age": 43, "received-on": "2026-12-10" },
          });
          expect(auditTrail.submittedAt).toBe("2026-12-11T02:00:00.000Z");
        } finally {
          vi.useRealTimers();
        }
      });
    });

    // Its processors are its definition's alone: never form_config's, which
    // findByFormId merges in (#9).
    it("reads a v2 form behind its visibility gate, never through findByFormId", async () => {
      resolveV2(await workedExample());

      await service.run(v2Dto(answers()));

      expect(definitionsService.findV2ByFormId).toHaveBeenLastCalledWith({
        formId: V2_ID,
      });
      expect(definitionsService.findByFormId).not.toHaveBeenCalled();
      expect(definitionsService.getRecipe).not.toHaveBeenCalled();
    });

    it("lets a preview submission past the gate", async () => {
      resolveV2(await workedExample());

      await service.run({ ...v2Dto(answers()), bypassVisibility: true });

      expect(definitionsService.findV2ByFormId).toHaveBeenCalledTimes(1);
      expect(definitionsService.findV2ByFormId).toHaveBeenCalledWith({
        formId: V2_ID,
        bypassVisibility: true,
      });
    });

    it("refuses a hidden v2 form with the unpublished-preview 400", async () => {
      const definition = await workedExample();
      definitionsService.findV2ByFormId
        .mockResolvedValueOnce({ definition, served: {} as v2.ServedForm })
        .mockResolvedValueOnce(null);

      await expect(service.run(v2Dto(answers()))).rejects.toThrow(
        /unpublished preview/,
      );
      expect(definitionsService.findByFormId).not.toHaveBeenCalled();
    });
  });
});
