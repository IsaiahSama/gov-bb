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
    getMany: vi.fn(),
  };
  const paymentsRepo = {
    find: vi.fn(),
    save: vi.fn(),
    createQueryBuilder: vi.fn(() => qb),
  };
  const slack = { notify: vi.fn() };
  const dataSource = {
    getRepository: vi.fn().mockReturnValue(paymentsRepo),
  } as unknown as DataSource;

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
  });

  afterEach(async () => {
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
    await expect(service.scheduled()).resolves.toBeUndefined();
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
      const result = await service.reportPaidNotSent();

      expect(result).toEqual({ alerted: 2 });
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

      expect(await service.reportPaidNotSent()).toEqual({ alerted: 0 });
      expect(slack.notify).not.toHaveBeenCalled();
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

      await service.scheduled();

      expect(slack.notify).toHaveBeenCalledTimes(1);
    });
  });
});
