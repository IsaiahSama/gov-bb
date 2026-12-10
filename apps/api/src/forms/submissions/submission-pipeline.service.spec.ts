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
import type { ServiceContract } from "@govtech-bb/form-types";
import type { FormDraftEntity } from "@/database/entities/form-draft.entity";
import type { SubmitDto } from "./submissions.types";
import { INFECTED_FILE_MESSAGE } from "@/files/malware-scan-status";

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
          useValue: { findByFormId: vi.fn(), getRecipe: vi.fn() },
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
});
