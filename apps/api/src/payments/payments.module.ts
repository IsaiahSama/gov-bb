import { Module } from "@nestjs/common";
import { HttpModule } from "@nestjs/axios";
import { TypeOrmModule } from "@nestjs/typeorm";
import { ConfigModule, ConfigService } from "@nestjs/config";
import { PaymentEntity } from "../database/entities/payment.entity";
import { PaymentTransactionEntity } from "../database/entities/payment-transaction.entity";
import { PaymentRepository } from "./payment.repository";
import { EzpayClient } from "../forms/submissions/processors/payment/ezpay/ezpay.client";
import {
  EZPAY_CONFIG,
  EzpayConfig,
} from "../forms/submissions/processors/payment/ezpay/ezpay.config";
import { DepartmentKeyResolver } from "../forms/submissions/processors/payment/ezpay/department-keys";
import { PaymentWebhookController } from "./payment-webhook.controller";
import { PaymentReturnController } from "./payment-return.controller";
import { PaymentWebhookService } from "./payment-webhook.service";
import { PaymentReconciliationService } from "./payment-reconciliation.service";
import { AbandonedPaymentCleanupService } from "./abandoned-payment-cleanup.service";
import { FormDefinitionsModule } from "../forms/form-definitions/form-definitions.module";
import { NotificationsModule } from "../notifications/notifications.module";
import { CatchmentModule } from "../catchment/catchment.module";
import sqsConfig from "../config/sqs.config";

@Module({
  imports: [
    HttpModule,
    TypeOrmModule.forFeature([PaymentEntity, PaymentTransactionEntity]),
    FormDefinitionsModule,
    NotificationsModule,
    CatchmentModule,
    ConfigModule.forFeature(sqsConfig),
  ],
  controllers: [PaymentWebhookController, PaymentReturnController],
  providers: [
    PaymentRepository,
    {
      provide: EZPAY_CONFIG,
      useFactory: (cfg: ConfigService): EzpayConfig => ({
        baseUrl: cfg.getOrThrow<string>("EZPAY_BASE_URL"),
      }),
      inject: [ConfigService],
    },
    EzpayClient,
    {
      provide: DepartmentKeyResolver,
      useFactory: (cfg: ConfigService) =>
        DepartmentKeyResolver.fromJson(
          cfg.getOrThrow<string>("EZPAY_DEPARTMENT_API_KEYS"),
        ),
      inject: [ConfigService],
    },
    PaymentWebhookService,
    PaymentReconciliationService,
    AbandonedPaymentCleanupService,
  ],
  exports: [PaymentRepository, EzpayClient, DepartmentKeyResolver],
})
export class PaymentsModule {}
