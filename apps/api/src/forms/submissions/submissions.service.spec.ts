import type { Mock } from "vitest";
import {
  BadRequestException,
  ConflictException,
  HttpStatus,
  NotImplementedException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "@/database/entities/form-submission.entity";
import { FormSubmissionRepository } from "./form-submission.repository";
import { SubmissionsService } from "./submissions.service";
import { SubmissionPipelineService } from "./submission-pipeline.service";
import { EventEmitter2 } from "@nestjs/event-emitter";
import { ProcessorFactory } from "./processors/processor-factory.service";
import type { ISubmissionProcessor } from "./processors/submission-processor.interface";
import type { SubmitDto } from "./submissions.types";
import { makeSubmissionEntity as makeEntity } from "./__fixtures__/form-submission";
import type { ExpressionsService } from "@/expressions/expressions.service";
import type { CatchmentRoutingService } from "@/catchment/catchment-routing.service";
import type { FormDefinitionsService } from "@/forms/form-definitions/form-definitions.service";
import { PARISH_ROUTING_POINTS } from "@/catchment/parish-routing-point";
import { z } from "zod";

function makeExpressions(
  impl: (cfg: Record<string, unknown>) => Record<string, unknown> = (cfg) =>
    cfg,
) {
  return {
    resolveConfig: vi.fn(impl),
    resolveProcessors: vi.fn(
      (
        processors: Array<{ type: string; config: Record<string, unknown> }>,
        _ctx,
      ) => processors.map((p) => ({ ...p, config: impl(p.config) })),
    ),
  } as unknown as ExpressionsService;
}

const expressions = makeExpressions();

function makeCatchmentRouting(
  impl: (input: { coordinates?: string; parish?: string }) => unknown = () =>
    null,
): CatchmentRoutingService {
  return { resolve: vi.fn(impl) } as unknown as CatchmentRoutingService;
}

const AUDIT_TRAIL = {
  schemaVersion: 1 as const,
  pinnedFormVersion: "1.0.0",
  draftId: "draft-001",
  activeStepIds: ["step-1"],
  hiddenStepIds: [],
  activeFieldIds: { "step-1": ["field1"] },
  hiddenFieldIds: {},
  visitedPages: [0],
  submittedAt: "2026-04-01T00:00:00.000Z",
};

interface MakeMocksOptions {
  existingEntity?: FormSubmissionEntity | null;
  gating?: ISubmissionProcessor[];
  nonGating?: ISubmissionProcessor[];
  // The raw processor configs the contract carries — what `rawProcessors`
  // resolves to. Defaults to [] (the previous hardcoded shape). Set this when a
  // test needs the service to inspect a config, e.g. the payment amount guard.
  processors?: Array<{ type: string; config: Record<string, unknown> }>;
  catchmentRouting?: CatchmentRoutingService;
}

function makeMocks(options: MakeMocksOptions = {}) {
  const {
    existingEntity = null,
    gating = [],
    nonGating = [],
    processors = [],
    catchmentRouting = makeCatchmentRouting(),
  } = options;

  const txRepo = {
    findOne: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockImplementation((data) => ({ ...data })),
    save: vi.fn().mockResolvedValue(makeEntity()),
  };

  const submissionRepo = {
    findOne: vi.fn().mockResolvedValue(existingEntity),
    create: txRepo.create,
    save: txRepo.save,
    count: vi.fn().mockResolvedValue(0),
  } as unknown as FormSubmissionRepository;

  const pipeline = {
    run: vi.fn().mockResolvedValue({
      draft: { formVersion: "1.0.0", lastActivePage: 0 },
      contract: { processors },
      auditTrail: AUDIT_TRAIL,
    }),
  } as unknown as SubmissionPipelineService;

  // Only the idempotency-replay path reads the recipe here, to re-derive the
  // polyclinic and trackable. Defaults to a non-routed contract.
  const formDefs = {
    findByFormId: vi.fn().mockResolvedValue({ processors }),
  } as unknown as FormDefinitionsService;

  const eventEmitter = {
    emit: vi.fn(),
  } as unknown as EventEmitter2;

  const processorFactory = {
    resolveSplit: vi.fn().mockReturnValue({ gating, nonGating }),
  } as unknown as ProcessorFactory;

  const service = new SubmissionsService(
    submissionRepo,
    pipeline,
    eventEmitter,
    processorFactory,
    expressions,
    catchmentRouting,
    formDefs,
  );
  return {
    txRepo,
    submissionRepo,
    pipeline,
    formDefs,
    eventEmitter,
    processorFactory,
    catchmentRouting,
    service,
  };
}

const BASE_DTO: SubmitDto = {
  idempotencyKey: "key-abc",
  formId: "test-form",
  formVersion: "1.0.0",
  draftId: "draft-001",
  values: { "step-1": { field1: "value1" } },
};

// All a replay's `data` carries: what the forms client reads, never the stored
// answers (`values`) or audit trail (`meta`) (#187). The rest are placeholders
// for forms bundles built before #187, until #199.
const replayData = (row: FormSubmissionEntity) => ({
  id: row.id,
  referenceCode: row.referenceCode,
  formId: row.formId,
  status: row.status,
  submittedAt: row.submittedAt,
  createdAt: row.createdAt,
  updatedAt: row.updatedAt,
  idempotencyKey: row.idempotencyKey,
  values: {},
  meta: null,
});

// The pre-#187 forms client's response schema (apps/forms
// form-submission.type.ts before #187). A bundle built before #187 parses a
// replay with this, and shows an error if it fails. Delete with #199.
const pre187ClientSchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
  idempotencyKey: z.string(),
  formId: z.string(),
  formVersion: z.string().nullable().optional(),
  status: z.string(),
  values: z.record(z.string(), z.unknown()),
  meta: z.unknown(),
  submittedAt: z.string().nullable(),
  referenceCode: z.string().optional(),
});

describe("SubmissionsService", () => {
  describe("submit", () => {
    it("throws BadRequestException when idempotencyKey is missing", async () => {
      const { service } = makeMocks();
      await expect(
        service.submit({ ...BASE_DTO, idempotencyKey: "" }),
      ).rejects.toThrow(BadRequestException);
    });

    it("throws BadRequestException when idempotencyKey is whitespace only", async () => {
      const { service } = makeMocks();
      await expect(
        service.submit({ ...BASE_DTO, idempotencyKey: "   " }),
      ).rejects.toThrow(BadRequestException);
    });

    it("persists nothing when the pipeline refuses the submission (e.g. a file that failed the malware scan, #2939)", async () => {
      const { pipeline, txRepo, eventEmitter, service } = makeMocks();
      vi.mocked(pipeline.run).mockRejectedValue(
        new UnprocessableEntityException({ errors: {} }),
      );
      await expect(service.submit(BASE_DTO)).rejects.toThrow(
        UnprocessableEntityException,
      );
      expect(txRepo.save).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });

    // Nothing dispatches v2 processors yet (#57): a v2 submission must never
    // be acknowledged while they are dropped or run as v1.
    it("refuses a checked v2 submission with a 501, storing and dispatching nothing", async () => {
      const { pipeline, txRepo, eventEmitter, processorFactory, service } =
        makeMocks({ processors: [{ type: "email", config: {} }] });
      vi.mocked(pipeline.run).mockResolvedValue({
        draft: null,
        contract: { schemaVersion: 2, processors: [] },
        auditTrail: { ...AUDIT_TRAIL, schemaVersion: 2, formSchemaVersion: 2 },
        normalizedValues: { "step-1": { field1: "value1" } },
      } as never);

      await expect(service.submit(BASE_DTO)).rejects.toThrow(
        NotImplementedException,
      );
      expect(txRepo.save).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
      expect(processorFactory.resolveSplit).not.toHaveBeenCalled();
    });

    it("creates a new submission when key is unique", async () => {
      const created = makeEntity();
      const { txRepo, service } = makeMocks();
      txRepo.save.mockResolvedValue(created);

      const result = await service.submit(BASE_DTO);

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: "key-abc",
          status: FormSubmissionStatus.SUBMITTED,
          submittedAt: expect.any(Date),
        }),
      );
      expect(result.outcome).toBe("created");
      expect(result.data).toBe(created);
    });

    it("emits submission.created event after successful create", async () => {
      const { service, eventEmitter } = makeMocks();
      await service.submit(BASE_DTO);
      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({
          submissionId: expect.any(String),
          idempotencyKey: "key-abc",
        }),
      );
    });

    it("stores and emits the pipeline's audit trail as is, so its formSchemaVersion reaches the row and every processor (#47)", async () => {
      const { txRepo, service, eventEmitter } = makeMocks();
      await service.submit(BASE_DTO);

      expect(txRepo.create.mock.calls[0][0].meta).toBe(AUDIT_TRAIL);
      const [, event] = (eventEmitter.emit as Mock).mock.calls.find(
        ([name]) => name === "submission.created",
      )!;
      expect(event.meta).toBe(AUDIT_TRAIL);
    });

    it("emits the submission event with referenceCode set", async () => {
      const { service, eventEmitter } = makeMocks();
      await service.submit(BASE_DTO);
      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({
          referenceCode: expect.any(String),
        }),
      );
    });

    it("logs one submission_accepted business line, without values or reference", async () => {
      const write = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);
      try {
        const { service } = makeMocks();
        await service.submit(BASE_DTO);

        const lines = write.mock.calls
          .map((c) => String(c[0]))
          .filter((s) => s.includes('"submission_accepted"'));
        expect(lines).toHaveLength(1);
        const line = JSON.parse(lines[0]);
        expect(line).toMatchObject({
          log_type: "business_event",
          event: "submission_accepted",
          form_id: "test-form",
          payment_required: false,
          smoke: false,
        });
        expect(line).not.toHaveProperty("values");
        expect(line).not.toHaveProperty("reference_code");
        expect(line).not.toHaveProperty("journey_id");
      } finally {
        write.mockRestore();
      }
    });

    // #3507: the same journey_id as the /journey events, so one query joins a
    // journey's form-submit to this line.
    it("adds journey_id to the submission_accepted line when the request had one", async () => {
      const write = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);
      try {
        const { service } = makeMocks();
        const journeyId = "3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e";
        await service.submit({ ...BASE_DTO, journeyId });

        const line = JSON.parse(
          write.mock.calls
            .map((c) => String(c[0]))
            .find((s) => s.includes('"submission_accepted"'))!,
        );
        expect(line).toMatchObject({
          event: "submission_accepted",
          journey_id: journeyId,
        });
      } finally {
        write.mockRestore();
      }
    });

    it("does not log submission_accepted for a replayed key", async () => {
      const write = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);
      try {
        const existing = makeEntity({ status: FormSubmissionStatus.COMPLETE });
        const { service } = makeMocks({ existingEntity: existing });
        await service.submit(BASE_DTO);

        expect(
          write.mock.calls.some((c) =>
            String(c[0]).includes('"submission_accepted"'),
          ),
        ).toBe(false);
      } finally {
        write.mockRestore();
      }
    });

    it("regenerates and retries the reference on a unique-collision (23505)", async () => {
      const created = makeEntity();
      const txRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation((data) => ({ ...data })),
        save: vi.fn().mockResolvedValue(created),
      };
      txRepo.save.mockRejectedValueOnce({
        code: "23505",
        constraint: "UQ_form_submissions_reference_code",
      });
      const submissionRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: txRepo.create,
        save: txRepo.save,
      } as unknown as FormSubmissionRepository;

      const service = new SubmissionsService(
        submissionRepo,
        {
          run: vi.fn().mockResolvedValue({
            draft: { formVersion: "1.0.0", lastActivePage: 0 },
            contract: { processors: [] },
            auditTrail: AUDIT_TRAIL,
          }),
        } as unknown as SubmissionPipelineService,
        { emit: vi.fn() } as unknown as EventEmitter2,
        {
          resolveSplit: vi.fn().mockReturnValue({ gating: [], nonGating: [] }),
        } as unknown as ProcessorFactory,
        expressions,
        makeCatchmentRouting(),
        {} as FormDefinitionsService,
      );

      const result = await service.submit(BASE_DTO);

      expect(txRepo.save).toHaveBeenCalledTimes(2); // first insert threw 23505, second succeeded
      expect(result.outcome).toBe("created");
    });

    it("emits the submission event with raw processors (resolution happens in the listener)", async () => {
      const customExpressions = makeExpressions(() => ({ resolved: true }));
      const rawProcessors = [{ type: "email", config: { to: "raw@x" } }];
      const customPipeline = {
        run: vi.fn().mockResolvedValue({
          draft: { formVersion: "1.0.0", lastActivePage: 0 },
          contract: { processors: rawProcessors },
          auditTrail: AUDIT_TRAIL,
        }),
      } as unknown as SubmissionPipelineService;

      const txRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation((data) => ({ ...data })),
        save: vi.fn().mockResolvedValue(makeEntity({ id: "uuid-resolved" })),
      };
      const submissionRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: txRepo.create,
        save: txRepo.save,
        count: vi.fn().mockResolvedValue(0),
      } as unknown as FormSubmissionRepository;

      const eventEmitter = { emit: vi.fn() } as unknown as EventEmitter2;
      const processorFactory = {
        resolveSplit: vi.fn().mockReturnValue({ gating: [], nonGating: [] }),
      } as unknown as ProcessorFactory;

      const service = new SubmissionsService(
        submissionRepo,
        customPipeline,
        eventEmitter,
        processorFactory,
        customExpressions,
        makeCatchmentRouting(),
        {} as FormDefinitionsService,
      );

      await service.submit(BASE_DTO);

      expect(
        customExpressions.resolveProcessors as Mock,
      ).not.toHaveBeenCalled();

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ processors: rawProcessors }),
      );
    });

    it('returns outcome "duplicate" when key exists with non-processing status', async () => {
      const existing = makeEntity({ status: FormSubmissionStatus.COMPLETE });
      const { pipeline, service, submissionRepo } = makeMocks({
        existingEntity: existing,
      });

      const result = await service.submit(BASE_DTO);

      expect(pipeline.run).not.toHaveBeenCalled();
      expect(result.outcome).toBe("duplicate");
      expect(result.data).toEqual(replayData(existing));
      expect(submissionRepo.findOne).toHaveBeenCalledWith({
        where: { idempotencyKey: "key-abc", formId: "test-form" },
      });
    });

    // #187: anyone holding a leaked key and the form id gets the replay,
    // whatever body they send, so it must not carry the citizen's answers or
    // the audit trail back. Both replay paths answer through `replay()`.
    it.each(["pre-check", "same-key race"])(
      "sends no values or meta back in a %s replay (#187)",
      async (path) => {
        const stored = makeEntity({
          meta: AUDIT_TRAIL as unknown as Record<string, unknown>,
        });
        const { service, submissionRepo, txRepo } = makeMocks({
          existingEntity: path === "pre-check" ? stored : null,
        });
        if (path === "same-key race") {
          (submissionRepo.findOne as Mock)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce(stored);
          txRepo.save.mockRejectedValueOnce({
            code: "23505",
            constraint: "UQ_form_submissions_idempotency_key",
          });
        }

        const result = await service.submit(BASE_DTO);

        expect(result.outcome).toBe("duplicate");
        expect(result.data.values).toEqual({});
        expect(result.data.meta).toBeNull();
        expect(result.data).toEqual(replayData(stored));
      },
    );

    // Until #199: an open tab with a forms bundle built before #187 must still
    // parse a replay, or it tells the citizen nothing was saved.
    it.each([
      ["submitted", makeEntity()],
      [
        "pending payment",
        makeEntity({
          status: FormSubmissionStatus.PENDING_PAYMENT,
          submittedAt: null,
        }),
      ],
    ])(
      "sends a %s replay the pre-#187 client can parse (#187)",
      async (_, stored) => {
        const { service } = makeMocks({ existingEntity: stored });

        const result = await service.submit(BASE_DTO);

        expect(
          pre187ClientSchema.safeParse(JSON.parse(JSON.stringify(result.data)))
            .success,
        ).toBe(true);
      },
    );

    // A retry / refresh of an already-accepted submission used to come back with
    // no `resolvedPolyclinic`, so the confirmation page rendered the generic
    // "your local polyclinic" for a submission that HAD routed. The polyclinic
    // is derivable from the stored values, so re-derive it on the replay.
    it("re-derives resolvedPolyclinic on an idempotency replay", async () => {
      const existing = makeEntity({
        status: FormSubmissionStatus.SUBMITTED,
        values: {
          "event-details": { "event-address-coordinates": "13.0824,-59.5158" },
        },
      });
      const catchmentRouting = makeCatchmentRouting(() => ({
        polyclinic: "Randal Phillips Polyclinic",
        programmeCode: "TEMP_RESTAURANT_PERMIT_RANDAL_PHILLIPS",
        polyclinicContact:
          "Randal Phillips Polyclinic - [(246) 536-4338](tel:+12465364338), [RPPC.EHD@health.gov.bb](mailto:RPPC.EHD@health.gov.bb)",
      }));
      const { formDefs, service } = makeMocks({
        existingEntity: existing,
        catchmentRouting,
      });
      formDefs.findByFormId = vi.fn().mockResolvedValue({
        processors: [],
        catchmentRouting: {
          coordinatesField: "event-details.event-address-coordinates",
          parishField: "event-details.event-parish",
        },
      });

      const result = await service.submit(BASE_DTO);

      expect(result.outcome).toBe("duplicate");
      expect(result.resolvedPolyclinic).toBe("Randal Phillips Polyclinic");
      expect(result.resolvedPolyclinicContact).toBe(
        "Randal Phillips Polyclinic - [(246) 536-4338](tel:+12465364338), [RPPC.EHD@health.gov.bb](mailto:RPPC.EHD@health.gov.bb)",
      );
    });

    // A replay must never fail because the ROUTING lookup failed — the API has
    // already accepted that submission. Degrade to the generic confirmation copy
    // and warn, rather than turning a refresh into an error.
    it("still replays when the recipe can no longer be resolved", async () => {
      const existing = makeEntity({ status: FormSubmissionStatus.SUBMITTED });
      const { formDefs, service } = makeMocks({ existingEntity: existing });
      formDefs.findByFormId = vi
        .fn()
        .mockRejectedValue(new Error("recipe gone"));

      const result = await service.submit(BASE_DTO);

      expect(result.outcome).toBe("duplicate");
      expect(result.resolvedPolyclinic).toBeUndefined();
    });

    it('returns outcome "in_progress" when key exists with PROCESSING status', async () => {
      const existing = makeEntity({ status: FormSubmissionStatus.PROCESSING });
      const { pipeline, service } = makeMocks({ existingEntity: existing });

      const result = await service.submit(BASE_DTO);

      expect(pipeline.run).not.toHaveBeenCalled();
      expect(result.outcome).toBe("in_progress");
      expect(result.data).toEqual(replayData(existing));
    });

    it('returns outcome "duplicate" for SUBMITTED status', async () => {
      const { service } = makeMocks({
        existingEntity: makeEntity({ status: FormSubmissionStatus.SUBMITTED }),
      });
      const result = await service.submit(BASE_DTO);
      expect(result.outcome).toBe("duplicate");
    });

    it('returns outcome "duplicate" for ERROR status', async () => {
      const { service } = makeMocks({
        existingEntity: makeEntity({ status: FormSubmissionStatus.ERROR }),
      });
      const result = await service.submit(BASE_DTO);
      expect(result.outcome).toBe("duplicate");
    });

    it("uses dto.formVersion when draft is null (no draftId path)", async () => {
      // Branch: `draft?.formVersion ?? dto.formVersion` — draft is null
      const { txRepo, pipeline, service } = makeMocks();
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: { processors: [] },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {},
      });

      const dto = { ...BASE_DTO, draftId: undefined };
      const result = await service.submit(dto);

      expect(result.outcome).toBe("created");
      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ formVersion: BASE_DTO.formVersion }),
      );
    });

    it("rejects a submission after the form's closing datetime (#1936)", async () => {
      const { pipeline, service } = makeMocks();
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          closingDateTime: "2020-01-01T00:00:00-04:00",
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {},
      });

      await expect(
        service.submit({ ...BASE_DTO, idempotencyKey: "closed-1" }),
      ).rejects.toThrow("Applications for this form have closed");
    });

    it("allows a submission before the closing datetime (#1936)", async () => {
      const { pipeline, service } = makeMocks();
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          closingDateTime: "2999-01-01T00:00:00-04:00",
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {},
      });

      const result = await service.submit({
        ...BASE_DTO,
        idempotencyKey: "open-1",
      });

      expect(result.outcome).toBe("created");
    });

    it("allows a smoke submission even after the closing datetime (#1936)", async () => {
      const { pipeline, service } = makeMocks();
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          closingDateTime: "2020-01-01T00:00:00-04:00",
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {},
      });

      const result = await service.submit({
        ...BASE_DTO,
        idempotencyKey: "smoke-1",
        isSmokeSubmission: true,
      });

      expect(result.outcome).toBe("created");
    });

    it("uses empty processors array when contract.processors is undefined", async () => {
      // Branch: `contract.processors ?? []`
      const { processorFactory, pipeline, service } = makeMocks();
      pipeline.run = vi.fn().mockResolvedValue({
        draft: { formVersion: "1.0.0", lastActivePage: 0 },
        contract: { processors: undefined },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {},
      });

      await service.submit(BASE_DTO);

      // resolveSplit called with [] (the ?? fallback)
      expect(processorFactory.resolveSplit as Mock).toHaveBeenCalledWith([]);
    });

    it("answers a same-key race as a replay of the winning row, with no side effects", async () => {
      const write = vi
        .spyOn(process.stdout, "write")
        .mockImplementation(() => true);
      try {
        const winner = makeEntity({ id: "race-entity" });
        const { service, submissionRepo, txRepo, eventEmitter } = makeMocks();

        // The pre-check misses; the insert then hits the idempotency-key constraint.
        (submissionRepo.findOne as Mock)
          .mockResolvedValueOnce(null)
          .mockResolvedValueOnce(winner);
        txRepo.save.mockRejectedValueOnce({
          code: "23505",
          constraint: "UQ_form_submissions_idempotency_key",
        });

        const result = await service.submit(BASE_DTO);

        expect(txRepo.save).toHaveBeenCalledTimes(1);
        expect(result.data).toEqual(replayData(winner));
        expect(submissionRepo.findOne).toHaveBeenLastCalledWith({
          where: { idempotencyKey: "key-abc", formId: "test-form" },
        });
        expect(result.outcome).toBe("duplicate");
        expect(result.statusCode).toBe(HttpStatus.OK);
        expect(eventEmitter.emit).not.toHaveBeenCalled();
        expect(
          write.mock.calls.some((c) =>
            String(c[0]).includes('"submission_accepted"'),
          ),
        ).toBe(false);
      } finally {
        write.mockRestore();
      }
    });

    it("does not run the payment again for a same-key race", async () => {
      const winner = makeEntity({
        id: "race-entity",
        status: FormSubmissionStatus.PENDING_PAYMENT,
        submittedAt: null,
      });
      const payment = {
        type: "payment",
        gatesPipeline: true,
        process: vi.fn().mockResolvedValue({ kind: "deferred", data: {} }),
      } as unknown as ISubmissionProcessor;
      const { service, submissionRepo, txRepo } = makeMocks({
        gating: [payment],
        processors: [{ type: "payment", config: { amount: 10 } }],
      });
      (submissionRepo.findOne as Mock)
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce(winner);
      txRepo.save.mockRejectedValueOnce({
        code: "23505",
        constraint: "UQ_form_submissions_idempotency_key",
      });

      const result = await service.submit(BASE_DTO);

      expect(payment.process).not.toHaveBeenCalled();
      expect(result.outcome).toBe("duplicate");
      // The forms client keeps the citizen on its payment branch from these.
      expect(result.data).toMatchObject({
        id: "race-entity",
        referenceCode: "TF-2606-ABCDEFG",
        formId: "test-form",
        status: FormSubmissionStatus.PENDING_PAYMENT,
        submittedAt: null,
      });
      expect(result.data).toEqual(replayData(winner));
    });

    // #182: the key is unique on its own, so a key stored for another form
    // can't be reused here. Refuse it, and never answer with the other form's
    // row (another citizen's response data).
    it("refuses a key stored for another form with 409, never replaying that row", async () => {
      const other = makeEntity({ id: "other-form-row", formId: "other-form" });
      const { service, submissionRepo, txRepo, formDefs, eventEmitter } =
        makeMocks();
      // Answers like the database: the stored row only when every condition matches.
      (submissionRepo.findOne as Mock).mockImplementation(
        async ({ where }: { where: Partial<FormSubmissionEntity> }) =>
          Object.entries(where).every(
            ([k, v]) => other[k as keyof FormSubmissionEntity] === v,
          )
            ? other
            : null,
      );
      txRepo.save.mockRejectedValueOnce({
        code: "23505",
        constraint: "UQ_form_submissions_idempotency_key",
      });

      await expect(service.submit(BASE_DTO)).rejects.toBeInstanceOf(
        ConflictException,
      );
      expect(formDefs.findByFormId).not.toHaveBeenCalled();
      expect(eventEmitter.emit).not.toHaveBeenCalled();
    });
  });

  describe("smoke submission (isSmokeSubmission drops processors)", () => {
    const rawProcessors = [
      { type: "email", config: { to: "school@mes.gov.bb" } },
      { type: "webhook", config: { url: "https://hook" } },
    ];

    function makeSmokeMocks() {
      const txRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation((data) => ({ ...data })),
        save: vi.fn().mockResolvedValue(makeEntity()),
      };
      const submissionRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: txRepo.create,
        save: txRepo.save,
        count: vi.fn().mockResolvedValue(0),
      } as unknown as FormSubmissionRepository;
      const pipeline = {
        run: vi.fn().mockResolvedValue({
          draft: { formVersion: "1.0.0", lastActivePage: 0 },
          contract: { processors: rawProcessors },
          auditTrail: AUDIT_TRAIL,
          normalizedValues: {},
        }),
      } as unknown as SubmissionPipelineService;
      const eventEmitter = { emit: vi.fn() } as unknown as EventEmitter2;
      // resolveSplit echoes its argument so we can prove the choke point fed []
      const processorFactory = {
        resolveSplit: vi.fn().mockImplementation((procs: unknown[]) => ({
          gating: [],
          nonGating: procs,
        })),
      } as unknown as ProcessorFactory;
      const service = new SubmissionsService(
        submissionRepo,
        pipeline,
        eventEmitter,
        processorFactory,
        expressions,
        makeCatchmentRouting(),
        {} as FormDefinitionsService,
      );
      return { txRepo, service, eventEmitter, processorFactory };
    }

    it("feeds an empty processor list to resolveSplit when flag is set", async () => {
      const { service, processorFactory } = makeSmokeMocks();

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(processorFactory.resolveSplit as Mock).toHaveBeenCalledWith([]);
    });

    it("emits submission.created carrying no processors when flag is set", async () => {
      const { service, eventEmitter } = makeSmokeMocks();

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ processors: [] }),
      );
    });

    it("emits submission.created with isSmokeSubmission so formId-driven consumers can short-circuit", async () => {
      const { service, eventEmitter } = makeSmokeMocks();

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ isSmokeSubmission: true }),
      );
    });

    // #3533 (amends ADR 0087): the ONE exception — a mapped webhook on a reserved
    // test programme code survives a smoke submission, so E2E J4 can reach a CaMS
    // test programme. Everything else still drops.
    // `catchmentResolvedCode`, when set, makes the contract catchment-routed and
    // the routing service resolve that composed code — the code the webhook
    // actually sends (#3533).
    function makeSmokeMocksWithProcessors(
      procs: unknown[],
      catchmentResolvedCode?: string,
    ) {
      const txRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: vi.fn().mockImplementation((data) => ({ ...data })),
        save: vi.fn().mockResolvedValue(makeEntity()),
      };
      const submissionRepo = {
        findOne: vi.fn().mockResolvedValue(null),
        create: txRepo.create,
        save: txRepo.save,
        count: vi.fn().mockResolvedValue(0),
      } as unknown as FormSubmissionRepository;
      const pipeline = {
        run: vi.fn().mockResolvedValue({
          draft: { formVersion: "1.0.0", lastActivePage: 0 },
          contract: {
            processors: procs,
            ...(catchmentResolvedCode
              ? {
                  catchmentRouting: {
                    coordinatesField: "loc.coords",
                    parishField: "loc.parish",
                  },
                }
              : {}),
          },
          auditTrail: AUDIT_TRAIL,
          // A catchment-routed contract needs a routable coordinate, or submit
          // rejects before the gate. The resolver is mocked, so any valid
          // coordinate string reaches it.
          normalizedValues: catchmentResolvedCode
            ? { loc: { coords: "13.0975,-59.6167" } }
            : {},
        }),
      } as unknown as SubmissionPipelineService;
      const eventEmitter = { emit: vi.fn() } as unknown as EventEmitter2;
      const processorFactory = {
        resolveSplit: vi.fn().mockImplementation((p: unknown[]) => ({
          gating: [],
          nonGating: p,
        })),
      } as unknown as ProcessorFactory;
      const catchmentRouting = catchmentResolvedCode
        ? makeCatchmentRouting(() => ({
            programmeCode: catchmentResolvedCode,
            polyclinic: "Branford Taitt",
            polyclinicContact: "contact",
          }))
        : makeCatchmentRouting();
      const service = new SubmissionsService(
        submissionRepo,
        pipeline,
        eventEmitter,
        processorFactory,
        expressions,
        catchmentRouting,
        {} as FormDefinitionsService,
      );
      return { service, eventEmitter };
    }

    it("keeps a webhook on a TEST programme code and drops email/payment (#3533)", async () => {
      const testWebhook = {
        type: "webhook",
        config: { mapping: { programmeCode: "E2E_MAINTENANCE_CHECK" } },
      };
      const { service, eventEmitter } = makeSmokeMocksWithProcessors([
        { type: "email", config: { to: "x@y" } },
        { type: "payment", config: { amount: 10 } },
        testWebhook,
      ]);

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ processors: [testWebhook] }),
      );
    });

    it("drops a webhook on a REAL programme code (#3533)", async () => {
      const { service, eventEmitter } = makeSmokeMocksWithProcessors([
        { type: "webhook", config: { mapping: { programmeCode: "BYAC" } } },
      ]);

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ processors: [] }),
      );
    });

    it("drops every mapped webhook when catchment resolves a REAL code, even with an E2E mapping present (#3533)", async () => {
      // The catchment override is composed from the FIRST mapped webhook and
      // WebhookProcessor applies it to every mapped webhook, so the gate must
      // classify the SENT code, not the static per-webhook mapping. First webhook
      // is real → the composed code is real → all dropped, even the E2E one.
      const { service, eventEmitter } = makeSmokeMocksWithProcessors(
        [
          {
            type: "webhook",
            config: { mapping: { programmeCode: "ENV_HEALTH_REAL" } },
          },
          { type: "webhook", config: { mapping: { programmeCode: "E2E_J4" } } },
        ],
        "ENV_HEALTH_REAL_BRANFORD_TAITT",
      );

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ processors: [] }),
      );
    });

    it("keeps mapped webhooks when catchment resolves a TEST code (#3533)", async () => {
      const webhooks = [
        { type: "webhook", config: { mapping: { programmeCode: "E2E_J4" } } },
      ];
      const { service, eventEmitter } = makeSmokeMocksWithProcessors(
        webhooks,
        "E2E_J4_BRANFORD_TAITT",
      );

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ processors: webhooks }),
      );
    });

    it("persists status SUBMITTED with submittedAt when flag is set", async () => {
      const { service, txRepo } = makeSmokeMocks();

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: FormSubmissionStatus.SUBMITTED,
          submittedAt: expect.any(Date),
        }),
      );
    });

    it("does NOT drop processors when the flag is absent (unchanged path)", async () => {
      const { service, processorFactory } = makeSmokeMocks();

      await service.submit(BASE_DTO);

      expect(processorFactory.resolveSplit as Mock).toHaveBeenCalledWith(
        rawProcessors,
      );
    });

    it("does NOT drop processors when the flag is explicitly false", async () => {
      const { service, processorFactory } = makeSmokeMocks();

      await service.submit({ ...BASE_DTO, isSmokeSubmission: false });

      expect(processorFactory.resolveSplit as Mock).toHaveBeenCalledWith(
        rawProcessors,
      );
    });
  });

  describe("with gating processor present", () => {
    function makeGatingProcessor(
      kind: "deferred" | "completed" = "deferred",
      data?: {
        paymentUrl: string;
        paymentId: string;
        amount: number;
        description: string;
      },
    ): ISubmissionProcessor {
      return {
        type: "payment",
        gatesPipeline: true,
        process: vi.fn().mockResolvedValue(
          kind === "deferred"
            ? {
                kind: "deferred",
                data: data ?? {
                  paymentUrl: "https://pay.example/abc",
                  paymentId: "pay-1",
                  amount: 1000,
                  description: "Form fee",
                },
              }
            : { kind: "completed" },
        ),
      } as unknown as ISubmissionProcessor;
    }

    it("saves submission with PENDING_PAYMENT status and no submittedAt", async () => {
      const gating = makeGatingProcessor();
      const { txRepo, service } = makeMocks({ gating: [gating] });

      await service.submit(BASE_DTO);

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: "key-abc",
          status: FormSubmissionStatus.PENDING_PAYMENT,
        }),
      );
      const createArg = txRepo.create.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(createArg.submittedAt).toBeUndefined();
    });

    it("does NOT emit submission.created", async () => {
      const gating = makeGatingProcessor();
      const { service, eventEmitter } = makeMocks({ gating: [gating] });

      await service.submit(BASE_DTO);

      expect(eventEmitter.emit as Mock).not.toHaveBeenCalled();
    });

    it("returns deferred payload with statusCode 200", async () => {
      const deferredData = {
        paymentUrl: "https://pay.example/xyz",
        paymentId: "pay-xyz",
        amount: 2500,
        description: "Application fee",
      };
      const gating = makeGatingProcessor("deferred", deferredData);
      const { service } = makeMocks({ gating: [gating] });

      const result = await service.submit(BASE_DTO);

      expect(result.outcome).toBe("created");
      expect(result.statusCode).toBe(HttpStatus.OK);
      expect(result.message).toBe("Payment required");
      expect(result.deferred).toEqual(deferredData);
    });

    it("calls each gating processor sequentially", async () => {
      const order: string[] = [];
      const first = {
        type: "payment",
        gatesPipeline: true,
        process: vi.fn().mockImplementation(async () => {
          order.push("first:start");
          await Promise.resolve();
          order.push("first:end");
          return {
            kind: "deferred",
            data: {
              paymentUrl: "u",
              paymentId: "p1",
              amount: 1,
              description: "d",
            },
          };
        }),
      } as unknown as ISubmissionProcessor;
      const second = {
        type: "payment",
        gatesPipeline: true,
        process: vi.fn().mockImplementation(async () => {
          order.push("second:start");
          await Promise.resolve();
          order.push("second:end");
          return { kind: "completed" };
        }),
      } as unknown as ISubmissionProcessor;

      const { service } = makeMocks({ gating: [first, second] });
      await service.submit(BASE_DTO);

      expect(first.process).toHaveBeenCalledTimes(1);
      expect(second.process).toHaveBeenCalledTimes(1);
      expect(order).toEqual([
        "first:start",
        "first:end",
        "second:start",
        "second:end",
      ]);
    });

    it("captures the FIRST deferred result when multiple gating processors return deferred", async () => {
      const firstData = {
        paymentUrl: "first",
        paymentId: "p1",
        amount: 1,
        description: "first",
      };
      const secondData = {
        paymentUrl: "second",
        paymentId: "p2",
        amount: 2,
        description: "second",
      };
      const first = makeGatingProcessor("deferred", firstData);
      const second = makeGatingProcessor("deferred", secondData);
      const { service } = makeMocks({ gating: [first, second] });

      const result = await service.submit(BASE_DTO);

      expect(result.deferred).toEqual(firstData);
      expect(second.process).toHaveBeenCalled();
    });

    it("propagates errors from gating processors", async () => {
      const failing = {
        type: "payment",
        gatesPipeline: true,
        process: vi.fn().mockRejectedValue(new Error("boom")),
      } as unknown as ISubmissionProcessor;
      const { service } = makeMocks({ gating: [failing] });

      await expect(service.submit(BASE_DTO)).rejects.toThrow("boom");
    });
  });

  describe("zero-amount payment is a no-op (#1449)", () => {
    // A gating payment handler that WOULD defer if invoked. The guard's job is
    // that it is never invoked when the resolved fee is 0.
    function makePaymentHandler(): ISubmissionProcessor {
      return {
        type: "payment",
        gatesPipeline: true,
        process: vi.fn().mockResolvedValue({
          kind: "deferred",
          data: {
            paymentUrl: "u",
            paymentId: "p",
            amount: 0,
            description: "d",
          },
        }),
      } as unknown as ISubmissionProcessor;
    }

    const paymentConfig = (amount: number) => ({
      type: "payment",
      config: { amount, paymentCode: "X", department: "D", description: "Fee" },
    });

    it("treats amount 0 as no payment: SUBMITTED, emits submission.created, never gates", async () => {
      const payment = makePaymentHandler();
      const { service, txRepo, eventEmitter } = makeMocks({
        gating: [payment],
        processors: [paymentConfig(0)],
      });

      const result = await service.submit(BASE_DTO);

      // Saved as a normal submission, not PENDING_PAYMENT.
      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({ status: FormSubmissionStatus.SUBMITTED }),
      );
      const createArg = txRepo.create.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(createArg.submittedAt).toBeInstanceOf(Date);

      // Normal async path runs; the payment gate never fires.
      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.any(Object),
      );
      expect(payment.process).not.toHaveBeenCalled();

      // No payment outcome surfaced to the caller.
      expect(result.statusCode).toBe(HttpStatus.CREATED);
      expect(result.message).toBe("Submission created");
      expect(result.deferred).toBeUndefined();
    });

    it("still gates when the fee resolves to > 0", async () => {
      const payment = makePaymentHandler();
      const { service, txRepo, eventEmitter } = makeMocks({
        gating: [payment],
        processors: [paymentConfig(1000)],
      });

      await service.submit(BASE_DTO);

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: FormSubmissionStatus.PENDING_PAYMENT,
        }),
      );
      expect(payment.process).toHaveBeenCalledTimes(1);
      expect(eventEmitter.emit as Mock).not.toHaveBeenCalled();
    });

    it("drops only the zero-amount payment, leaving any other gating processor intact", async () => {
      // A hypothetical second gating processor type. The zero-amount guard must
      // remove only the payment from the gating set, not clear all gating — so
      // this one still runs and still gates the pipeline.
      const otherGate = {
        type: "spreadsheet",
        gatesPipeline: true,
        process: vi.fn().mockResolvedValue({ kind: "completed" }),
      } as unknown as ISubmissionProcessor;
      const payment = makePaymentHandler();
      const { service, txRepo, eventEmitter } = makeMocks({
        gating: [otherGate, payment],
        processors: [paymentConfig(0)],
      });

      await service.submit(BASE_DTO);

      // Still gated by the other processor.
      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          status: FormSubmissionStatus.PENDING_PAYMENT,
        }),
      );
      expect(otherGate.process).toHaveBeenCalledTimes(1);
      // The zero-amount payment was dropped — never invoked.
      expect(payment.process).not.toHaveBeenCalled();
      // Gating path does not emit submission.created.
      expect(eventEmitter.emit as Mock).not.toHaveBeenCalled();
    });
  });

  describe("catchment routing (temp restaurant licence)", () => {
    it("attaches resolvedCatchment to the emitted event when catchmentRouting is set", async () => {
      const resolution = {
        polyclinic: "Sir Winston Scott Polyclinic",
        programmeCode: "C",
        polyclinicContact:
          "Sir Winston Scott Polyclinic - [(246) 536-3476](tel:+12465363476), [EHD.WSPC@health.gov.bb](mailto:EHD.WSPC@health.gov.bb)",
      };
      const catchmentRouting = makeCatchmentRouting(() => resolution);
      const { pipeline, service, eventEmitter } = makeMocks({
        catchmentRouting,
      });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: { formVersion: "1.0.0", lastActivePage: 0 },
        contract: {
          processors: [],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": {
            "event-address-coordinates": "13.0975,-59.6167",
          },
        },
      });

      await service.submit(BASE_DTO);

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({
          resolvedCatchment: expect.objectContaining({
            polyclinic: "Sir Winston Scott Polyclinic",
            polyclinicContact:
              "Sir Winston Scott Polyclinic - [(246) 536-3476](tel:+12465363476), [EHD.WSPC@health.gov.bb](mailto:EHD.WSPC@health.gov.bb)",
          }),
        }),
      );
    });

    // #2329: the per-polyclinic CMS code is composed from the recipe's own
    // webhook mapping.programmeCode, so the resolver has to be handed it.
    it("passes the recipe's webhook programmeCode to the catchment resolver", async () => {
      const catchmentRouting = makeCatchmentRouting();
      const { pipeline, service } = makeMocks({ catchmentRouting });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [
            {
              type: "webhook",
              config: { mapping: { programmeCode: "TEMP_RESTAURANT_PERMIT" } },
            },
          ],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": { "event-parish": "st-philip" },
        },
      });

      await service.submit(BASE_DTO);

      expect(catchmentRouting.resolve as Mock).toHaveBeenCalledWith(
        expect.objectContaining({
          programmeCode: "TEMP_RESTAURANT_PERMIT",
          parish: "st-philip",
        }),
      );
    });

    // The programme code is the form's identity, not a side effect of which
    // processors fire — a smoke submission drops every processor, so reading
    // it from the dropped list would silently un-route the form.
    it("reads the programmeCode from the contract even for a smoke submission", async () => {
      const catchmentRouting = makeCatchmentRouting();
      const { pipeline, service } = makeMocks({ catchmentRouting });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [
            {
              type: "webhook",
              config: { mapping: { programmeCode: "TEMP_RESTAURANT_PERMIT" } },
            },
          ],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": { "event-parish": "st-philip" },
        },
      });

      await service.submit({ ...BASE_DTO, isSmokeSubmission: true });

      expect(catchmentRouting.resolve as Mock).toHaveBeenCalledWith(
        expect.objectContaining({ programmeCode: "TEMP_RESTAURANT_PERMIT" }),
      );
    });

    // #2137/#2152 regression: the parish→coordinate fallback used to live in
    // apps/forms and read `catchmentRouting`, which the API strips from the
    // client contract — so it never ran. A free-typed address left the CMS with
    // no coordinate at all. The fill is server-side now.
    it("fills an empty coordinate from the parish routing point before resolving", async () => {
      const catchmentRouting = makeCatchmentRouting(() => null);
      const { pipeline, service } = makeMocks({ catchmentRouting });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": { "event-parish": "christ-church" },
        },
      });

      await service.submit(BASE_DTO);

      expect(catchmentRouting.resolve as Mock).toHaveBeenCalledWith(
        expect.objectContaining({
          coordinates: PARISH_ROUTING_POINTS["christ-church"],
        }),
      );
    });

    // The coordinate has to reach the CMS, not just the router — the webhook
    // reads it out of the persisted/emitted values.
    it("persists the filled coordinate so the webhook payload carries it", async () => {
      const { pipeline, service, txRepo, eventEmitter } = makeMocks({
        catchmentRouting: makeCatchmentRouting(() => null),
      });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": { "event-parish": "christ-church" },
        },
      });

      await service.submit(BASE_DTO);

      expect(txRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          values: {
            "event-details": {
              "event-parish": "christ-church",
              "event-address-coordinates":
                PARISH_ROUTING_POINTS["christ-church"],
            },
          },
        }),
      );
      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({
          values: expect.objectContaining({
            "event-details": expect.objectContaining({
              "event-address-coordinates":
                PARISH_ROUTING_POINTS["christ-church"],
            }),
          }),
        }),
      );
    });

    it("leaves a real geocoded coordinate alone", async () => {
      const catchmentRouting = makeCatchmentRouting(() => null);
      const { pipeline, service } = makeMocks({ catchmentRouting });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": {
            "event-parish": "christ-church",
            "event-address-coordinates": "13.0824,-59.5158",
          },
        },
      });

      await service.submit(BASE_DTO);

      expect(catchmentRouting.resolve as Mock).toHaveBeenCalledWith(
        expect.objectContaining({ coordinates: "13.0824,-59.5158" }),
      );
    });

    // A catchment-routed form with no coordinate AND no routable parish would
    // reach the CMS with no programme code and show the citizen the generic
    // "your local polyclinic". Reject it instead of routing it nowhere.
    it("rejects the submission when there is neither a coordinate nor a routable parish", async () => {
      const { pipeline, service, txRepo } = makeMocks({
        catchmentRouting: makeCatchmentRouting(() => null),
      });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: { "event-details": {} },
      });

      await expect(service.submit(BASE_DTO)).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        response: {
          errors: {
            "event-details": {
              "event-parish": expect.arrayContaining([expect.any(String)]),
            },
          },
        },
      });
      expect(txRepo.create).not.toHaveBeenCalled();
    });

    // A value that is not a "lat,lng" pair is unusable to the point-in-polygon,
    // so it must not satisfy the guard just by being non-empty — that would send
    // the CMS junk and resolve no polyclinic.
    it("rejects a malformed coordinate the parish cannot rescue", async () => {
      const { pipeline, service, txRepo } = makeMocks({
        catchmentRouting: makeCatchmentRouting(() => null),
      });
      pipeline.run = vi.fn().mockResolvedValue({
        draft: null,
        contract: {
          processors: [],
          catchmentRouting: {
            coordinatesField: "event-details.event-address-coordinates",
            parishField: "event-details.event-parish",
          },
        },
        auditTrail: AUDIT_TRAIL,
        normalizedValues: {
          "event-details": { "event-address-coordinates": "not-a-coordinate" },
        },
      });

      await expect(service.submit(BASE_DTO)).rejects.toMatchObject({
        status: HttpStatus.UNPROCESSABLE_ENTITY,
      });
      expect(txRepo.create).not.toHaveBeenCalled();
    });

    it("does not reject a form that declares no catchmentRouting", async () => {
      const { service } = makeMocks();

      await expect(service.submit(BASE_DTO)).resolves.toMatchObject({
        outcome: "created",
      });
    });

    it("leaves resolvedCatchment undefined when the contract has no catchmentRouting block", async () => {
      const { service, eventEmitter } = makeMocks();

      await service.submit(BASE_DTO);

      expect(eventEmitter.emit as Mock).toHaveBeenCalledWith(
        "submission.created",
        expect.objectContaining({ resolvedCatchment: undefined }),
      );
    });
  });
});

describe("reference-code prefix from the recipe (#2318)", () => {
  const mappedWebhook = (mapping: Record<string, unknown>) => ({
    type: "webhook",
    config: {
      mapping: {
        programmeCode: "TEMP_RESTAURANT_PERMIT",
        applicant: { name: "a.name", email: "a.email", phone: "a.phone" },
        ...mapping,
      },
    },
  });

  const mintedReference = (txRepo: { create: ReturnType<typeof vi.fn> }) =>
    (txRepo.create.mock.calls[0]![0] as { referenceCode: string })
      .referenceCode;

  it("mints MDA-PROG-YYMM-TAIL when the recipe declares both segments", async () => {
    const { service, txRepo } = makeMocks({
      processors: [
        mappedWebhook({ mdaCode: "MOH", programmeShortCode: "TRP" }),
      ],
    });

    await service.submit(BASE_DTO);

    expect(mintedReference(txRepo)).toMatch(
      /^MOH-TRP-\d{4}-[0-9A-HJKMNP-TV-Z]{7}$/,
    );
  });

  it("falls back to the formId prefix when the recipe declares neither", async () => {
    const { service, txRepo } = makeMocks({
      processors: [mappedWebhook({})],
    });

    await service.submit(BASE_DTO);

    // formId "test-form" → TF
    expect(mintedReference(txRepo)).toMatch(/^TF-\d{4}-[0-9A-HJKMNP-TV-Z]{7}$/);
  });
});

// Whether the form sends to CaMS, so the chat's receipt can offer tracking
// (#3419, govbb-chatbot#175). Read from the recipe, never from which processors
// happened to fire, so a smoke or payment-pending submission reports its form.
describe("trackable on the submit result (#3419)", () => {
  const CAMS = [
    { type: "webhook", config: { mapping: { programmeCode: "MOH" } } },
  ];
  const NOT_CAMS = [{ type: "webhook", config: { url: "https://hook" } }];

  it("is true for a new submission to a CaMS form", async () => {
    const { service } = makeMocks({ processors: CAMS });
    const result = await service.submit(BASE_DTO);
    expect(result.trackable).toBe(true);
  });

  it("is false for a new submission to any other form", async () => {
    const { service } = makeMocks({ processors: NOT_CAMS });
    const result = await service.submit(BASE_DTO);
    expect(result.trackable).toBe(false);
  });

  it("follows the recipe for a smoke submission, whose processors are dropped", async () => {
    const { service } = makeMocks({ processors: CAMS });
    const result = await service.submit({
      ...BASE_DTO,
      isSmokeSubmission: true,
    });
    expect(result.trackable).toBe(true);
  });

  it("is true for a CaMS form waiting on payment", async () => {
    const gating = {
      type: "payment",
      gatesPipeline: true,
      process: vi.fn().mockResolvedValue({ kind: "completed" }),
    } as unknown as ISubmissionProcessor;
    const { service } = makeMocks({ processors: CAMS, gating: [gating] });
    const result = await service.submit(BASE_DTO);
    expect(result.message).toBe("Payment required");
    expect(result.trackable).toBe(true);
  });

  it("is re-derived on an idempotency replay, so a retry shows the same receipt", async () => {
    const { formDefs, service } = makeMocks({
      existingEntity: makeEntity({ status: FormSubmissionStatus.SUBMITTED }),
      processors: CAMS,
    });
    const result = await service.submit(BASE_DTO);
    expect(result.outcome).toBe("duplicate");
    expect(result.trackable).toBe(true);
    // The submission was already accepted, so the visibility gate for new
    // submissions doesn't apply: a preview-only form (how CaMS forms are tested
    // in sandbox) must still resolve on a retry. Found end to end.
    expect(formDefs.findByFormId as Mock).toHaveBeenCalledWith({
      formId: "test-form",
      includeProcessors: true,
      bypassVisibility: true,
    });
  });

  it("is left out of a replay whose recipe no longer resolves: unknown, not false", async () => {
    const { formDefs, service } = makeMocks({
      existingEntity: makeEntity({ status: FormSubmissionStatus.SUBMITTED }),
    });
    formDefs.findByFormId = vi.fn().mockRejectedValue(new Error("recipe gone"));
    const result = await service.submit(BASE_DTO);
    expect(result.outcome).toBe("duplicate");
    expect("trackable" in result).toBe(false);
  });
});
