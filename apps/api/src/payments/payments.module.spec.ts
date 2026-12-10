import { Global, Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { getDataSourceToken } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { PaymentsModule } from "./payments.module";
import { PaymentWebhookService } from "./payment-webhook.service";
import { AbandonedPaymentCleanupService } from "./abandoned-payment-cleanup.service";
import { SlackNotifierService } from "../notifications/slack-notifier.service";

const dataSource = {
  getRepository: () => ({}),
  createEntityManager: () => ({}),
  options: {},
  entityMetadatas: [],
};

@Global()
@Module({
  providers: [
    { provide: getDataSourceToken(), useValue: dataSource },
    { provide: DataSource, useValue: dataSource },
  ],
  exports: [getDataSourceToken(), DataSource],
})
class FakeDatabaseModule {}

// The #229 alerts need Slack and the queue URL (for the env tag) wired into
// PaymentsModule, which no service spec sees: they provide both by hand.
describe("PaymentsModule", () => {
  beforeEach(() => {
    vi.stubEnv("EZPAY_BASE_URL", "https://ezpay.invalid");
    vi.stubEnv("EZPAY_DEPARTMENT_API_KEYS", "{}");
    vi.stubEnv(
      "SQS_QUEUE_URL",
      "https://sqs.invalid/123/modular-forms-submissions-staging",
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the payment alerts Slack and the queue URL", async () => {
    const module = await Test.createTestingModule({
      imports: [
        FakeDatabaseModule,
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        EventEmitterModule.forRoot(),
        PaymentsModule,
      ],
    }).compile();

    for (const service of [
      module.get(PaymentWebhookService),
      module.get(AbandonedPaymentCleanupService),
    ]) {
      const wired = service as unknown as {
        slack: unknown;
        sqsConf: { queueUrl: string };
      };
      expect(wired.slack).toBeInstanceOf(SlackNotifierService);
      expect(wired.sqsConf.queueUrl).toBe(
        "https://sqs.invalid/123/modular-forms-submissions-staging",
      );
    }
    await module.close();
  });
});
