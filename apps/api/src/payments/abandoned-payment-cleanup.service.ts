import { Inject, Injectable, Logger } from "@nestjs/common";
import type { ConfigType } from "@nestjs/config";
import { Cron, CronExpression } from "@nestjs/schedule";
import { DataSource, In, LessThan } from "typeorm";
import {
  PaymentEntity,
  PaymentStatus,
} from "../database/entities/payment.entity";
import {
  FormSubmissionEntity,
  FormSubmissionStatus,
} from "../database/entities/form-submission.entity";
import sqsConfig from "../config/sqs.config";
import { SlackNotifierService } from "../notifications/slack-notifier.service";
import { alertPaidNotSent } from "./payment-webhook.service";

const DEFAULT_TTL_HOURS = 72;

/** How long after a payment turns SUCCESS its submission may still be
 *  PENDING_PAYMENT before the sweep reports it. Sending it on takes seconds,
 *  and an EzPay webhook retry or the return redirect come within minutes. */
const PAID_NOT_SENT_AFTER_MS = 60 * 60 * 1000;
// Session-scoped advisory-lock key so only one API task posts the sweep.
const PAID_NOT_SENT_LOCK_KEY = 91338;
const MIN_LOCK_HOLD_MS = 60_000;

@Injectable()
export class AbandonedPaymentCleanupService {
  private readonly logger = new Logger(AbandonedPaymentCleanupService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly slack: SlackNotifierService,
    @Inject(sqsConfig.KEY)
    private readonly sqsConf: ConfigType<typeof sqsConfig>,
  ) {}

  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async scheduled(): Promise<void> {
    try {
      await this.runOnce({ ttlHours: DEFAULT_TTL_HOURS });
    } catch (err) {
      this.logger.error("Abandoned payment cleanup failed", err);
    }
    try {
      await this.reportPaidNotSent();
    } catch (err) {
      this.logger.error("Paid-not-sent sweep failed", err);
    }
  }

  async runOnce({
    ttlHours,
  }: {
    ttlHours: number;
  }): Promise<{ cancelled: number }> {
    const cutoff = new Date(Date.now() - ttlHours * 60 * 60 * 1000);
    const repo = this.dataSource.getRepository(PaymentEntity);

    const stale = await repo.find({
      where: {
        status: In([PaymentStatus.PENDING, PaymentStatus.INITIATED]),
        createdAt: LessThan(cutoff),
      },
    });
    if (stale.length === 0) return { cancelled: 0 };

    for (const p of stale) p.status = PaymentStatus.CANCELLED;
    await repo.save(stale);

    this.logger.log(
      `Cancelled ${stale.length} abandoned payment(s) older than ${ttlHours}h`,
    );
    return { cancelled: stale.length };
  }

  /**
   * Alerts, doesn't retry, every paid submission still PENDING_PAYMENT an hour
   * after payment (#229): sending it on threw, or the process died between
   * saving SUCCESS and sending it on. Reported again each day until someone
   * resolves it. A smoke submission never opens a payment, so none is here.
   *
   * Every API task fires the cron, so a Postgres advisory lock lets only one
   * post. The winner holds it for at least a minute so a task that is a little
   * late still finds it taken (as slack-stats/weekly-digest.service.ts).
   */
  async reportPaidNotSent(): Promise<{ alerted: number }> {
    const runner = this.dataSource.createQueryRunner();
    try {
      await runner.connect();
      const [{ pg_try_advisory_lock: locked }] = await runner.query(
        `SELECT pg_try_advisory_lock($1)`,
        [PAID_NOT_SENT_LOCK_KEY],
      );
      if (!locked) return { alerted: 0 }; // another task is posting it.
      try {
        const [alerted] = await Promise.all([
          this.alertWaiting(),
          new Promise((resolve) => setTimeout(resolve, MIN_LOCK_HOLD_MS)),
        ]);
        return { alerted };
      } finally {
        await runner.query(`SELECT pg_advisory_unlock($1)`, [
          PAID_NOT_SENT_LOCK_KEY,
        ]);
      }
    } finally {
      await runner.release();
    }
  }

  private async alertWaiting(): Promise<number> {
    const waiting = await this.dataSource
      .getRepository(PaymentEntity)
      .createQueryBuilder("payment")
      .innerJoin(
        FormSubmissionEntity,
        "submission",
        "submission.id = payment.submissionId",
      )
      .where("payment.status = :paid", { paid: PaymentStatus.SUCCESS })
      .andWhere("submission.status = :waiting", {
        waiting: FormSubmissionStatus.PENDING_PAYMENT,
      })
      .andWhere("payment.updatedAt < :cutoff", {
        cutoff: new Date(Date.now() - PAID_NOT_SENT_AFTER_MS),
      })
      .orderBy("payment.updatedAt", "ASC")
      .getMany();
    if (waiting.length === 0) return 0;

    await alertPaidNotSent(this.slack, this.sqsConf.queueUrl, waiting, {
      reason: `${waiting.length} still waiting over an hour after payment`,
    });
    return waiting.length;
  }
}
