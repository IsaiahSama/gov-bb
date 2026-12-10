import { applyDecorators } from "@nestjs/common";
import {
  ApiBody,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  getSchemaPath,
} from "@nestjs/swagger";
import { ApiWrappedResponse } from "@/common/swagger";
import { CreateSubmissionDto, FormSubmissionResponseDto } from "./dto";

// A v2 form's answers (#7), showing each kind's form as sent.
const V2_EXAMPLE = {
  formId: "apply-for-a-vehicle-permit",
  values: {
    "about-you": {
      "date-of-birth": "1990-04-21",
      "household-size": 3,
      parish: "st-michael",
      telephone: ["+1 246 555 0100"],
    },
    "supporting-documents": {
      "proof-of-address": [
        {
          key: "uploads/apply-for-a-vehicle-permit/supporting-documents/proof-of-address/2026/12/0b6f7c1e-bill.pdf",
          name: "bill.pdf",
          size: 48213,
          type: "application/pdf",
          confirmToken: "q3mVt0n2Jx8yZ7bC4kLw1sHfR6uPdE9aGiQoNcXvBzM",
        },
      ],
    },
    vehicles: [
      { "registration-number": "M 1234" },
      { "registration-number": "M 5678" },
    ],
  },
};

export function CreateSubmissionDocs() {
  return applyDecorators(
    ApiOperation({
      summary: "Submit a form",
      description:
        "Finalises a draft into a form submission. The `Idempotency-Key` header ensures " +
        "duplicate requests are safely detected — repeat calls with the same key for the " +
        "same form return the original submission's `id`, `referenceCode`, `formId`, " +
        "`status` and `submittedAt`, never its answers, without creating a new one; a key " +
        "already used by another form gets 409.",
    }),
    ApiHeader({
      name: "idempotency-key",
      description:
        "Client-generated unique key to deduplicate concurrent or retried requests",
      example: "req-abc-123",
      required: true,
    }),
    ApiExtraModels(CreateSubmissionDto),
    ApiBody({
      schema: { $ref: getSchemaPath(CreateSubmissionDto) },
      examples: {
        v1: {
          summary: "A v1 form",
          description:
            "Answers by step id, then field id. A repeatable step is a list of entries.",
          value: {
            formId: "passport-renewal",
            values: {
              personal: { firstName: "Jane" },
              jobs: [{ employer: "ACME" }],
            },
          },
        },
        v2: {
          summary: "A v2 form",
          description:
            "Answers by page key, then question key. A repeating page is a list of entries under its key, and a repeated question's answer is a list. Dates are ISO, numbers are numbers, a choice is its option's value, and a file is `{ key, name, size, type, confirmToken }`, with the `confirmToken` presign returned for the key (it is checked, never stored). Until v2 processors are dispatched, a v2 submission that passes its checks is refused with a 501.",
          value: V2_EXAMPLE,
        },
      },
    }),
    ApiWrappedResponse({
      status: 201,
      type: FormSubmissionResponseDto,
      description: "Submission created",
    }),
    ApiResponse({
      status: 200,
      description:
        "Either a new submission to a form that takes payment (`data.status` is `pending_payment`): " +
        "the whole stored submission, as for 201, with the payment link in `meta.deferred`. " +
        "Or a replay of an `Idempotency-Key` already used for this form: `data` has only `id`, " +
        "`referenceCode`, `formId`, `status` and `submittedAt`, never the stored answers or audit " +
        "trail. Until #199 a replay also carries `createdAt`, `updatedAt`, `idempotencyKey`, " +
        "`values: {}` and `meta: null`, for forms bundles built before #187.",
    }),
    ApiResponse({
      status: 202,
      description:
        "A replay of an `Idempotency-Key` whose submission is still being processed: the same " +
        "`data` as a 200 replay.",
    }),
    ApiResponse({
      status: 400,
      description: "Idempotency-Key header missing or request body invalid",
    }),
    ApiResponse({
      status: 409,
      description: "Idempotency-Key already used by another form's submission",
    }),
    ApiResponse({
      status: 501,
      description:
        "A v2 form: its processors are not dispatched yet, so nothing is stored",
    }),
    ApiResponse({
      status: 429,
      description: "Too many requests — rate limit exceeded",
    }),
  );
}
