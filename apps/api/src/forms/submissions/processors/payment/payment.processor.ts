import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import { EventEmitter2 } from "@nestjs/event-emitter";
import type {
  Processor,
  ResolvedPaymentProcessorConfig,
  v2,
} from "@govtech-bb/form-types";
import type {
  ISubmissionProcessor,
  ProcessorOutput,
} from "../submission-processor.interface";
import {
  formSchemaVersionOf,
  type PaymentRequiredEvent,
  type SubmissionCreatedEvent,
} from "@/forms/submissions/submissions.types";
import { readAnswer } from "@/forms/submissions/answers";
import { EzpayClient } from "./ezpay/ezpay.client";
import { DepartmentKeyResolver } from "./ezpay/department-keys";
import { PaymentRepository } from "@/payments/payment.repository";
import {
  PaymentProvider,
  PaymentStatus,
} from "@/database/entities/payment.entity";

@Injectable()
export class PaymentProcessor implements ISubmissionProcessor {
  readonly type = "payment" as const;
  readonly gatesPipeline = true;
  private readonly logger = new Logger(PaymentProcessor.name);

  constructor(
    private readonly ezpay: EzpayClient,
    private readonly deptKeys: DepartmentKeyResolver,
    private readonly paymentRepo: PaymentRepository,
    private readonly events: EventEmitter2,
  ) {}

  async process(payload: SubmissionCreatedEvent): Promise<ProcessorOutput> {
    const paymentCount = payload.processors.filter(
      (p) => p.type === "payment",
    ).length;
    if (paymentCount > 1) {
      // Payment processing has side effects (creates a Payment row, initiates
      // an EzPay session) that don't compose across multiple configs. Keep
      // first-wins semantics and surface the misconfiguration to operators.
      this.logger.warn(
        `PaymentProcessor: ${paymentCount} payment configs present on submission ${payload.submissionId} (form ${payload.formId}) — only the first will be used`,
      );
    }

    const cfg = this.extractConfig(payload.processors);

    if (
      typeof cfg.amount !== "number" ||
      !Number.isFinite(cfg.amount) ||
      cfg.amount < 0
    ) {
      throw new Error(
        `PaymentProcessor: amount must be a non-negative number, got ${JSON.stringify(cfg.amount)}`,
      );
    }

    // Round once, then send and store this same value: EzPay is otherwise
    // sent 10.005 while expectedAmount says "10.01", and the webhook's
    // half-cent match fails on a real payment (#230).
    const amount = roundToCents(cfg.amount);

    // A v2 payment arrives resolved (`resolvePaymentV2`, #21): its customer
    // details are its evaluated expressions, not answer paths.
    const v2Config =
      formSchemaVersionOf(payload.meta) === 2
        ? (cfg as unknown as V2PaymentConfig)
        : undefined;
    const customerEmail = v2Config
      ? v2Config.customerEmail
      : readAnswer(payload.values, cfg.customerEmailPath);
    const customerName = v2Config
      ? v2Config.customerName
      : readAnswer(payload.values, cfg.customerNamePath);
    if (typeof customerEmail !== "string" || !customerEmail) {
      throw new Error(
        `PaymentProcessor: customerEmailPath "${cfg.customerEmailPath}" not found in values`,
      );
    }
    if (typeof customerName !== "string" || !customerName) {
      throw new Error(
        `PaymentProcessor: customerNamePath "${cfg.customerNamePath}" not found in values`,
      );
    }

    const draft = this.paymentRepo.create({
      referenceNumber: randomUUID(),
      submissionId: payload.submissionId,
      formId: payload.formId,
      provider: PaymentProvider.EZPAY,
      department: cfg.department,
      paymentCode: cfg.paymentCode,
      expectedAmount: amount.toFixed(2),
      description: cfg.description,
      providerToken: null,
      providerUrl: null,
      status: PaymentStatus.PENDING,
    });

    const payment = await this.paymentRepo.findOrCreate(draft);

    if (payment.providerUrl) {
      this.logger.log(
        `Payment ${payment.id} already has provider URL — returning cached URL`,
      );
      return {
        kind: "deferred",
        data: {
          paymentUrl: payment.providerUrl,
          paymentId: payment.id,
          amount: Number(payment.expectedAmount),
          description: payment.description,
        },
      };
    }

    const apiKey = this.deptKeys.get(cfg.department);
    const { token, url } = await this.ezpay.createPayment(
      {
        paymentCode: cfg.paymentCode,
        amount,
        description: cfg.description,
        reference: payment.referenceNumber,
        customerEmail,
        customerName,
      },
      apiKey,
    );

    payment.providerToken = token;
    payment.providerUrl = url;
    payment.status = PaymentStatus.INITIATED;
    await this.paymentRepo.save(payment);

    this.logger.log(`Payment ${payment.id} initiated with EzPay`);

    // Notify the citizen that payment is required, with the pay link. Emitted
    // only here (fresh initiation), never on the cached-URL branch above, so a
    // resubmit of an already-initiated payment does not re-send the email. A
    // listener handles delivery asynchronously, so a slow/failed send can't
    // affect the deferred result returned to the submit request.
    const paymentRequired: PaymentRequiredEvent = {
      customerEmail,
      formId: payload.formId,
      formVersion: payload.formVersion,
      referenceCode: payload.referenceCode,
      submissionId: payload.submissionId,
      amount,
      description: cfg.description,
      paymentUrl: url,
    };
    this.events.emit("payment.required", paymentRequired);

    return {
      kind: "deferred",
      data: {
        paymentUrl: url,
        paymentId: payment.id,
        amount,
        description: cfg.description,
      },
    };
  }

  private extractConfig(
    processors: Processor[],
  ): ResolvedPaymentProcessorConfig {
    const p = processors.find(isPaymentProcessor);
    if (!p) {
      throw new Error("PaymentProcessor: no payment config in processors[]");
    }
    // ExpressionsService.resolveProcessors validates against
    // resolvedProcessorSchema before dispatch, so this cast is sound.
    return p.config as ResolvedPaymentProcessorConfig;
  }
}

// Half-up to cents on the amount's decimal value. Plain toFixed(2) rounds the
// binary float, so 1.005 becomes "1.00"; toPrecision(15) first drops the
// float noise (1.005 * 100 is 100.49999999999999).
function roundToCents(amount: number): number {
  return Math.round(Number((amount * 100).toPrecision(15))) / 100;
}

type V2PaymentConfig = Extract<
  v2.ResolvedProcessor,
  { type: "payment" }
>["config"];

function isPaymentProcessor(
  p: Processor,
): p is Extract<Processor, { type: "payment" }> {
  return p.type === "payment";
}
