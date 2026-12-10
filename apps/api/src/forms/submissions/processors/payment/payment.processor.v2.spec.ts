import { BadRequestException, Logger } from "@nestjs/common";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type { Processor } from "@govtech-bb/form-types";
import { ExpressionsService } from "@/expressions/expressions.service";
import { submitV2 } from "@/forms/form-definitions/__fixtures__/v2-submission";
import { SubmissionsService } from "@/forms/submissions/submissions.service";
import { PaymentProcessor } from "./payment.processor";
import { DepartmentKeyResolver } from "./ezpay/department-keys";

// A v2 form's payment at submit (#21), over answers as the pipeline stores
// them: decided by `resolvePaymentV2`, then handed to EZPay by the processor.
const NAME = "Zebedee Quist";
const EMAIL = "zebedee@example.com";

const paidForm = {
  schemaVersion: 2,
  id: "school-fees",
  title: "School fees",
  mode: "application",
  locale: "en-GB",
  timeZone: "America/Barbados",
  settings: { visibility: "public", hiddenAnswers: "retain" },
  steps: [
    {
      id: "about",
      role: "questions",
      title: "About",
      elements: [
        { type: "question", id: "name", label: "Name", kind: "text" },
        // Optional, as no question here sets `required`.
        { type: "question", id: "email", label: "Email", kind: "text" },
        {
          type: "question",
          id: "band",
          label: "Band",
          kind: "choice",
          options: ["a", "b", "c"].map((value) => ({
            id: value,
            label: value,
            value,
          })),
          config: { selection: "single", presentation: "radio" },
        },
      ],
    },
    { id: "check-your-answers", role: "review", title: "Check", elements: [] },
    {
      id: "submission-confirmation",
      role: "confirmation",
      title: "Sent",
      elements: [],
    },
  ],
  logic: [],
  calculated: [
    {
      id: "fee",
      valueType: "number",
      // Band b is a fee waiver.
      expression: {
        op: "lookup",
        args: [{ answer: "band" }],
        entries: [
          { key: "a", value: 10 },
          { key: "b", value: 0 },
        ],
        fallback: 25,
      },
    },
  ],
  processors: [
    { type: "email", config: { recipient: "mda@example.gov.bb" } },
    {
      type: "payment",
      config: {
        provider: "ezpay",
        department: "education",
        // No code for band c: the payment can't be worked out.
        paymentCode: {
          op: "lookup",
          args: [{ answer: "band" }],
          entries: [
            { key: "a", value: "CODE-A" },
            { key: "b", value: "CODE-B" },
          ],
        },
        amount: { value: "fee" },
        description: { op: "concat", args: ["Fees for ", { answer: "name" }] },
        customerEmail: { answer: "email" },
        customerName: { answer: "name" },
      },
    },
  ],
} as unknown as PlacedForm;

const service = new SubmissionsService(
  {} as never,
  {} as never,
  {} as never,
  {} as never,
  new ExpressionsService(),
  {} as never,
  {} as never,
);

const ezpay = { createPayment: vi.fn() };
const events = { emit: vi.fn() };
const processor = new PaymentProcessor(
  ezpay as never,
  new DepartmentKeyResolver({ education: "not-a-real-key" }),
  {
    create: (draft: object) => draft,
    findOrCreate: async (draft: object) => ({ ...draft, id: "pay-1" }),
    save: async (payment: object) => payment,
  } as never,
  events as never,
);

const store = (about: Record<string, string>, form = paidForm) =>
  submitV2(form, { about });

beforeEach(() => {
  vi.clearAllMocks();
  ezpay.createPayment.mockResolvedValue({
    token: "tok",
    url: "https://ezpay.example/pay",
  });
});

describe("resolvePaymentV2 and the payment processor (#21)", () => {
  it("hands EZPay the amount, code, description and customer details its expressions give", async () => {
    const event = await store({ name: NAME, email: EMAIL, band: "a" });

    const payment = service.resolvePaymentV2(paidForm, event);
    const output = await processor.process({
      ...event,
      processors: [payment as unknown as Processor],
    });

    expect(ezpay.createPayment).toHaveBeenCalledWith(
      {
        paymentCode: "CODE-A",
        amount: 10,
        description: `Fees for ${NAME}`,
        reference: expect.any(String),
        customerEmail: EMAIL,
        customerName: NAME,
      },
      "not-a-real-key",
    );
    expect(events.emit).toHaveBeenCalledWith(
      "payment.required",
      expect.objectContaining({ customerEmail: EMAIL, amount: 10 }),
    );
    expect(output).toEqual({
      kind: "deferred",
      data: {
        paymentUrl: "https://ezpay.example/pay",
        paymentId: "pay-1",
        amount: 10,
        description: `Fees for ${NAME}`,
      },
    });
  });

  it("evaluates an answer-dependent amount through the form's calculated value", async () => {
    const event = await store({ name: NAME, email: EMAIL, band: "c" });
    const form = {
      ...paidForm,
      processors: [
        {
          type: "payment",
          config: {
            ...(paidForm.processors![1].config as object),
            paymentCode: "FIXED",
          },
        },
      ],
    } as PlacedForm;

    expect(service.resolvePaymentV2(form, event)?.config).toMatchObject({
      paymentCode: "FIXED",
      amount: 25,
    });
  });

  it("un-gates a fee waived to exactly 0, without asking for the customer details", async () => {
    const event = await store({ name: NAME, band: "b" });

    expect(service.resolvePaymentV2(paidForm, event)).toBeUndefined();
  });

  it("gates nothing on a form with no payment", async () => {
    const form = { ...paidForm, processors: [] } as PlacedForm;
    const event = await store({ name: NAME, email: EMAIL, band: "a" }, form);

    expect(service.resolvePaymentV2(form, event)).toBeUndefined();
  });

  it.each([
    [
      "a code its lookup has no entry for",
      { band: "c", email: EMAIL },
      "paymentCode",
    ],
    ["a blank customer email", { band: "a" }, "customerEmail"],
  ])(
    "refuses a payment it can't work out (%s), with no value in the error or log",
    async (_, answers, field) => {
      const error = vi
        .spyOn(Logger.prototype, "error")
        .mockImplementation(() => undefined);
      const event = await store({ name: NAME, ...answers });

      let thrown: unknown;
      try {
        service.resolvePaymentV2(paidForm, event);
      } catch (err) {
        thrown = err;
      }

      expect(thrown).toBeInstanceOf(BadRequestException);
      expect(error).toHaveBeenCalledTimes(1);
      expect(String(error.mock.calls[0][0])).toContain("school-fees");
      expect((error.mock.calls[0][1] as Error).message).toContain(
        `config.${field}`,
      );
      const said = JSON.stringify([
        (thrown as BadRequestException).getResponse(),
        error.mock.calls.map(([message, err]) => [
          message,
          String(err),
          (err as Error).message,
        ]),
      ]);
      for (const value of [NAME, EMAIL, "Zebedee"])
        expect(said).not.toContain(value);
      error.mockRestore();
    },
  );
});
