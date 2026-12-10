import { Test, TestingModule } from "@nestjs/testing";
import { DataSource, In, LessThan } from "typeorm";
import { AbandonedPaymentCleanupService } from "./abandoned-payment-cleanup.service";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "../database/entities/form-submission.entity";
import { SlackNotifierService } from "../notifications/slack-notifier.service";
import sqsConfig from "../config/sqs.config";

describe("AbandonedPaymentCleanupService.runOnce", () => {
  let service: AbandonedPaymentCleanupService;
  let module: TestingModule;
  const qb = {
    innerJoin: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    andWhere: vi.fn().mockReturnThis(),
    orderBy: vi.fn().mockReturnThis(),
    getMany: vi.fn(),
  };
  const paymentsRepo = {
    find: vi.fn(),
    save: vi.fn(),
    createQueryBuilder: vi.fn(() => qb),
  };
  const slack = { notify: vi.fn() };
  let locked = true;
  const runner = {
    connect: vi.fn(),
    release: vi.fn(),
    query: vi.fn(async (sql: string) =>
      sql.includes("pg_try_advisory_lock")
        ? [{ pg_try_advisory_lock: locked }]
        : [],
    ),
  };
  const dataSource = {
    getRepository: vi.fn().mockReturnValue(paymentsRepo),
    createQueryRunner: () => runner,
  } as unknown as DataSource;

  // The sweep holds its lock for at least a minute.
  async function settle<T>(run: Promise<T>): Promise<T> {
    await vi.advanceTimersByTimeAsync(60_000);
    return run;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    module = await Test.createTestingModule({
      providers: [
        AbandonedPaymentCleanupService,
        { provide: DataSource, useValue: dataSource },
        { provide: SlackNotifierService, useValue: slack },
        {
          provide: sqsConfig.KEY,
          useValue: {
            queueUrl: "https://sqs/123/modular-forms-submissions-prod",
          },
        },
      ],
    }).compile();
    service = module.get(AbandonedPaymentCleanupService);
    locked = true;
    qb.getMany.mockReset().mockResolvedValue([]);
    vi.useFakeTimers();
  });

  afterEach(async () => {
    vi.useRealTimers();
    if (module) await module.close();
  });

  it("returns 0 when no stale payments exist", async () => {
    paymentsRepo.find.mockResolvedValue([]);

    const result = await service.runOnce({ ttlHours: 72 });

    expect(result.cancelled).toBe(0);
    expect(paymentsRepo.save).not.toHaveBeenCalled();
  });

  it("cancels stale PENDING/INITIATED payments without touching submission rows", async () => {
    const stale = [
      { id: "p-1", submissionId: "s-1", status: PaymentStatus.PENDING },
      { id: "p-2", submissionId: "s-2", status: PaymentStatus.INITIATED },
    ];
    paymentsRepo.find.mockResolvedValue(stale);
    paymentsRepo.save.mockImplementation(async (e) => e);

    const result = await service.runOnce({ ttlHours: 72 });

    expect(paymentsRepo.find).toHaveBeenCalledWith({
      where: {
        status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
        createdAt: LessThan(expect.any(Date)),
      },
    });
    expect(paymentsRepo.save).toHaveBeenCalledWith(
      expect.arrayContaining([
        expect.objectContaining({ id: "p-1", status: PaymentStatus.CANCELLED }),
        expect.objectContaining({ id: "p-2", status: PaymentStatus.CANCELLED }),
      ]),
    );
    // Only the payment repository is touched. Submission rows are intentionally
    // left in PENDING_PAYMENT (per decision 3 in the plan).
    expect(dataSource.getRepository).toHaveBeenCalledTimes(1);
    expect(dataSource.getRepository).toHaveBeenCalledWith(PaymentEntity);
    expect(result.cancelled).toBe(2);
  });

  it("uses the provided ttlHours to compute the cutoff", async () => {
    paymentsRepo.find.mockResolvedValue([]);

    const before = Date.now();
    await service.runOnce({ ttlHours: 12 });
    const after = Date.now();

    const where = paymentsRepo.find.mock.calls[0][0].where;
    const cutoff = where.createdAt._value as Date;
    const cutoffMs = cutoff.getTime();
    expect(cutoffMs).toBeGreaterThanOrEqual(before - 12 * 60 * 60 * 1000);
    expect(cutoffMs).toBeLessThanOrEqual(after - 12 * 60 * 60 * 1000);
  });

  it("scheduled() swallows errors from runOnce and does not rethrow", async () => {
    // Branch: the catch block inside scheduled()
    paymentsRepo.find.mockRejectedValue(new Error("DB unavailable"));

    // scheduled() catches and logs — should not propagate
    await expect(settle(service.scheduled())).resolves.toBeUndefined();
  });

  describe("reportPaidNotSent (#229)", () => {
    it("alerts, in one message, every SUCCESS payment whose submission still waits an hour on", async () => {
      qb.getMany.mockResolvedValue([
        {
          id: "p-1",
          formId: "passport-renewal",
          referenceNumber: "ref-1",
          status: PaymentStatus.SUCCESS,
          expectedAmount: "50.00",
        },
        {
          id: "p-2",
          formId: "fishing-licence",
          referenceNumber: "ref-2",
          status: PaymentStatus.SUCCESS,
          expectedAmount: "50.00",
        },
      ]);

      const before = Date.now();
      const result = await settle(service.reportPaidNotSent());

      expect(result).toEqual({ alerted: 2 });
      expect(runner.query).toHaveBeenLastCalledWith(
        "SELECT pg_advisory_unlock($1)",
        [91338],
      );
      expect(runner.release).toHaveBeenCalled();
      expect(dataSource.getRepository).toHaveBeenCalledWith(PaymentEntity);
      expect(qb.innerJoin).toHaveBeenCalledWith(
        FormSubmissionEntity,
        "submission",
        "submission.id = payment.submissionId",
      );
      expect(qb.where).toHaveBeenCalledWith("payment.status = :paid", {
        paid: PaymentStatus.SUCCESS,
      });
      expect(qb.andWhere).toHaveBeenCalledWith("submission.status = :waiting", {
        waiting: FormSubmissionStatus.PENDING_PAYMENT,
      });
      const [, { cutoff }] = qb.andWhere.mock.calls[1];
      expect(cutoff.getTime()).toBeLessThanOrEqual(before - 60 * 60 * 1000);
      expect(slack.notify).toHaveBeenCalledTimes(1);
      expect(slack.notify).toHaveBeenCalledWith(
        ":rotating_light: Paid submission not sent on — 2 still waiting over an hour after payment. " +
          "The payment is SUCCESS and the submission is still PENDING_PAYMENT. env=prod\n" +
          "form=passport-renewal reference=ref-1 payment=p-1 status=success\n" +
          "form=fishing-licence reference=ref-2 payment=p-2 status=success",
      );
    });

    it("doesn't alert when nothing is waiting", async () => {
      qb.getMany.mockResolvedValue([]);

      expect(await settle(service.reportPaidNotSent())).toEqual({
        alerted: 0,
      });
      expect(slack.notify).not.toHaveBeenCalled();
    });

    it("skips when another task holds the lock", async () => {
      locked = false;
      qb.getMany.mockResolvedValue([
        { id: "p-1", formId: "f", referenceNumber: "r", status: "success" },
      ]);

      expect(await service.reportPaidNotSent()).toEqual({ alerted: 0 });
      expect(qb.getMany).not.toHaveBeenCalled();
      expect(slack.notify).not.toHaveBeenCalled();
      expect(runner.release).toHaveBeenCalled();
    });

    it("holds the lock for a minute even when the sweep is quick", async () => {
      const done = service.reportPaidNotSent();
      const unlocked = () =>
        runner.query.mock.calls.some(([sql]) => sql.includes("unlock"));
      await vi.advanceTimersByTimeAsync(59_999);
      expect(unlocked()).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await done;
      expect(unlocked()).toBe(true);
    });

    it("lists the oldest 50, then how many more", async () => {
      qb.getMany.mockResolvedValue(
        Array.from({ length: 52 }, (_, i) => ({
          id: `p-${i}`,
          formId: "f",
          referenceNumber: `r-${i}`,
          status: PaymentStatus.SUCCESS,
        })),
      );

      await settle(service.reportPaidNotSent());

      expect(qb.orderBy).toHaveBeenCalledWith("payment.updatedAt", "ASC");
      const lines = (slack.notify.mock.calls[0][0] as string).split("\n");
      expect(lines).toHaveLength(1 + 50 + 1);
      expect(lines[50]).toBe(
        "form=f reference=r-49 payment=p-49 status=success",
      );
      expect(lines[51]).toBe("…and 2 more");
    });

    it("still cancels abandoned payments when the sweep fails", async () => {
      qb.getMany.mockRejectedValue(new Error("DB unavailable"));
      paymentsRepo.find.mockResolvedValue([
        { id: "p-1", submissionId: "s-1", status: PaymentStatus.PENDING },
      ]);

      await settle(service.scheduled());

      expect(paymentsRepo.save).toHaveBeenCalled();
    });

    it("runs from scheduled() even when the cleanup fails", async () => {
      paymentsRepo.find.mockRejectedValue(new Error("DB unavailable"));
      qb.getMany.mockResolvedValue([
        {
          id: "p-1",
          formId: "f",
          referenceNumber: "r",
          status: PaymentStatus.SUCCESS,
        },
      ]);

      await settle(service.scheduled());

      expect(slack.notify).toHaveBeenCalledTimes(1);
    });
  });
});
