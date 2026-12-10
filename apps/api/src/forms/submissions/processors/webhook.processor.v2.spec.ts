import type { Mock, MockInstance } from "vitest";
import { Logger } from "@nestjs/common";
import type { HttpService } from "@nestjs/axios";
import { of, throwError } from "rxjs";
import { createHmac } from "crypto";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
import { lookup } from "node:dns/promises";

import { WebhookProcessor } from "./webhook.processor";
import { WebhookConfigError } from "./webhook-errors";
import { NonRetryableError } from "./non-retryable-error";
import type { WebhookDestinationsService } from "@/forms/webhook-destinations/webhook-destinations.service";
import type { SubmissionCreatedEvent } from "../submissions.types";
import type { FormDefinitionsService } from "../../form-definitions/form-definitions.service";
import type { FormSubmissionRepository } from "../form-submission.repository";

// A v2 form's generic webhook (#19). Everything a log or error could leak.
const BASE = "https://mda.example.gov.bb/intake";
const KEY = "not-a-real-key";
const ANSWER = "Sam Lee";

const request = vi.fn();
const http = { request } as unknown as HttpService;
const mockLookup = lookup as unknown as Mock;
const processor = new WebhookProcessor(
  http,
  {} as WebhookDestinationsService,
  {} as FormDefinitionsService,
  {} as FormSubmissionRepository,
);

function sent(): {
  method: string;
  url: string;
  data: string;
  headers: Record<string, string>;
  timeout: number;
  maxRedirects: number;
} {
  return request.mock.calls[0][0];
}

/** A v2 submission whose processor at index 1 is a webhook with `config`. */
function payload(config: Record<string, unknown>): SubmissionCreatedEvent {
  return {
    submissionId: "sub-200",
    referenceCode: "MOH-TRP-2608-47E4AD6",
    formId: "apply-for-a-permit",
    idempotencyKey: "idem-200",
    processorIndex: 1,
    processors: [
      {
        type: "cams",
        config: {
          programmeCode: "TEMP_PERMIT",
          applicant: { name: ["name"], email: "email", phone: "phone" },
        },
      },
      {
        type: "webhook",
        config: { endpoint: { env: "FORM_WEBHOOK_MDA_URL" }, ...config },
      },
    ] as unknown as SubmissionCreatedEvent["processors"],
    values: {
      applicant: { name: ANSWER, age: 42 },
      children: [{ name: "Alex" }],
      _calculated: { fee: 25 },
    },
    meta: {
      schemaVersion: 2,
      pinnedFormVersion: null,
      draftId: null,
      activeStepIds: ["applicant", "children"],
      hiddenStepIds: [],
      activeFieldIds: { applicant: ["name", "age"], children: [["name"]] },
      hiddenFieldIds: {},
      visitedPages: [0, 1],
      submittedAt: "2026-12-10T09:00:00.000Z",
      formSchemaVersion: 2,
    },
  };
}

let logSpies: MockInstance[] = [];
const logs = () => logSpies.flatMap((spy) => spy.mock.calls.flat().map(String));

/** The error `process` throws, and that it neither logged nor said a secret. */
async function failure(p: SubmissionCreatedEvent) {
  const err = await processor.process(p).then(
    () => expect.fail("expected the delivery to fail"),
    (e: Error) => e,
  );
  for (const text of [err.message, ...logs()])
    for (const secret of ["mda.example", KEY, ANSWER])
      expect(text).not.toContain(secret);
  return err;
}

beforeEach(() => {
  vi.restoreAllMocks();
  request.mockReset().mockReturnValue(of({ status: 200, data: {} }));
  mockLookup.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
  logSpies = (["log", "warn", "error"] as const).map((level) =>
    vi.spyOn(Logger.prototype, level).mockImplementation(() => {}),
  );
  vi.stubEnv("FORM_WEBHOOK_MDA_URL", BASE);
  vi.stubEnv("FORM_WEBHOOK_MDA_KEY", KEY);
});

afterEach(() => vi.unstubAllEnvs());

describe("WebhookProcessor: a v2 form's webhook", () => {
  it("posts v1's envelope, with #7's answers and the v2 trail, to the endpoint and path", async () => {
    const p = payload({
      endpoint: { env: "FORM_WEBHOOK_MDA_URL", path: "v1/cases" },
      method: "PUT",
      timeoutMs: 5000,
    });
    await processor.process(p);

    expect(request).toHaveBeenCalledTimes(1);
    expect(sent()).toMatchObject({
      method: "PUT",
      url: `${BASE}/v1/cases`,
      timeout: 5000,
      maxRedirects: 0,
    });
    expect(JSON.parse(sent().data)).toEqual({
      event: "submission.created",
      version: "1",
      timestamp: expect.any(String),
      data: {
        submissionId: "sub-200",
        formId: "apply-for-a-permit",
        values: p.values,
        meta: p.meta,
        submittedAt: "2026-12-10T09:00:00.000Z",
      },
    });
    expect(sent().headers).toEqual({
      "Content-Type": "application/json",
      "X-Idempotency-Key": "sub-200:1",
    });
  });

  it("defaults to POST with a 10-second timeout", async () => {
    await processor.process(payload({}));
    expect(sent()).toMatchObject({ method: "POST", timeout: 10_000 });
  });

  it("logs the endpoint's env var name, never its URL", async () => {
    await processor.process(payload({}));
    const lines = logs();
    expect(lines.join("\n")).toContain("FORM_WEBHOOK_MDA_URL");
    expect(lines.join("\n")).not.toContain("mda.example");
  });

  it("signs the exact body with the hmac secret from its env var", async () => {
    vi.stubEnv("FORM_WEBHOOK_SIGNING", "signing-secret");
    await processor.process(
      payload({ auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_SIGNING" } }),
    );
    const expected =
      "sha256=" +
      createHmac("sha256", "signing-secret").update(sent().data).digest("hex");
    expect(sent().headers["X-Webhook-Signature"]).toBe(expected);
  });

  it("puts the hmac signature under a configured header", async () => {
    vi.stubEnv("FORM_WEBHOOK_SIGNING", "signing-secret");
    await processor.process(
      payload({
        auth: {
          scheme: "hmac",
          secretEnv: "FORM_WEBHOOK_SIGNING",
          signatureHeader: "X-Sig",
        },
      }),
    );
    expect(sent().headers["X-Sig"]).toMatch(/^sha256=/);
    expect(sent().headers["X-Webhook-Signature"]).toBeUndefined();
  });

  it("sends the API key from its endpoint's paired env var", async () => {
    await processor.process(
      payload({
        auth: {
          scheme: "apiKey",
          header: "X-API-Key",
          secretEnv: "FORM_WEBHOOK_MDA_KEY",
        },
      }),
    );
    expect(sent().headers["X-API-Key"]).toBe(KEY);
  });

  it("sends no auth header with auth none", async () => {
    await processor.process(
      payload({ auth: { scheme: "none" }, headers: { "X-Tenant": "moh" } }),
    );
    expect(sent().headers).toEqual({
      "X-Tenant": "moh",
      "Content-Type": "application/json",
      "X-Idempotency-Key": "sub-200:1",
    });
  });

  it("doesn't let a custom header set a reserved one, in any case", async () => {
    await processor.process(
      payload({
        auth: {
          scheme: "apiKey",
          header: "X-API-Key",
          secretEnv: "FORM_WEBHOOK_MDA_KEY",
        },
        headers: {
          "content-type": "text/plain",
          "CONTENT-TYPE": "text/plain",
          "x-idempotency-key": "spoofed",
          "X-Idempotency-KEY": "spoofed",
          "x-api-key": "spoofed",
          "X-Api-Key": "spoofed",
          " Content-Type": "text/plain",
          "X-Idempotency-Key ": "spoofed",
          "X-API-Key\t": "spoofed",
        },
      }),
    );
    expect(sent().headers).toEqual({
      "Content-Type": "application/json",
      "X-Idempotency-Key": "sub-200:1",
      "X-API-Key": KEY,
    });
  });

  describe("fails loud, never skipping", () => {
    it("when the endpoint's env var isn't set", async () => {
      vi.stubEnv("FORM_WEBHOOK_MDA_URL", "");
      const err = await failure(payload({}));
      expect(err).toBeInstanceOf(WebhookConfigError);
      expect(err.message).toContain("FORM_WEBHOOK_MDA_URL not set");
      expect(request).not.toHaveBeenCalled();
    });

    it.each([
      [
        "hmac",
        { scheme: "hmac", secretEnv: "FORM_WEBHOOK_SIGNING" },
        "FORM_WEBHOOK_SIGNING",
      ],
      [
        "apiKey",
        {
          scheme: "apiKey",
          header: "X-API-Key",
          secretEnv: "FORM_WEBHOOK_MDA_KEY",
        },
        "FORM_WEBHOOK_MDA_KEY",
      ],
    ])("when the %s secret's env var isn't set", async (_, auth, env) => {
      vi.stubEnv(env, "");
      const err = await failure(payload({ auth }));
      expect(err).toBeInstanceOf(WebhookConfigError);
      expect(err.message).toContain(`${env} not set`);
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe("re-checks the queued snapshot with v2's schema", () => {
    it("drops an API key sent to another endpoint (#208), unretried", async () => {
      vi.stubEnv("FORM_WEBHOOK_OTHER_KEY", "other-mda-key");
      const err = await failure(
        payload({
          auth: {
            scheme: "apiKey",
            header: "X-API-Key",
            secretEnv: "FORM_WEBHOOK_OTHER_KEY",
          },
        }),
      );
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(err.message).toContain("secretEnv must be FORM_WEBHOOK_MDA_KEY");
      expect(request).not.toHaveBeenCalled();
    });

    it.each([
      ["a literal url", { url: "https://evil.example/x" }],
      [
        "an env var outside FORM_WEBHOOK_",
        { endpoint: { env: "DB_PASSWORD" } },
      ],
      [
        "an unevaluated header expression",
        { headers: { "X-Name": { answer: "name" } } },
      ],
    ])("drops %s", async (_, config) => {
      const err = await failure(payload(config));
      expect(err).toBeInstanceOf(NonRetryableError);
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe("checks the endpoint is a public https URL (#287)", () => {
    it.each([
      ["http", "http://mda.example.gov.bb/intake", {}, "is not https"],
      [
        "a host on a private address",
        BASE,
        {},
        "resolves to a private address",
      ],
      [
        "the metadata address",
        "https://169.254.169.254/latest",
        {},
        "points at a private address",
      ],
      ["an unreadable URL", "mda.example.gov.bb", {}, "is not a valid URL"],
      [
        "an unreadable base URL with a path",
        "mda.example.gov.bb",
        { endpoint: { env: "FORM_WEBHOOK_MDA_URL", path: "cases" } },
        "is not a valid URL",
      ],
    ])("refuses %s, retryably", async (_, url, config, reason) => {
      vi.stubEnv("FORM_WEBHOOK_MDA_URL", url);
      mockLookup.mockResolvedValue([{ address: "10.0.0.5", family: 4 }]);
      const err = await failure(payload(config));
      expect(err).not.toBeInstanceOf(NonRetryableError);
      expect(err.message).toBe(
        `[webhook] FORM_WEBHOOK_MDA_URL ${reason} — submission sub-200 not delivered`,
      );
      expect(request).not.toHaveBeenCalled();
    });

    it("refuses a host that can't be resolved, retryably", async () => {
      mockLookup.mockRejectedValue(new Error(`getaddrinfo ENOTFOUND ${BASE}`));
      const err = await failure(payload({}));
      expect(err).not.toBeInstanceOf(NonRetryableError);
      expect(err.message).toContain(
        "FORM_WEBHOOK_MDA_URL could not be resolved",
      );
      expect(request).not.toHaveBeenCalled();
    });
  });

  describe("throws a retryable error when delivery fails", () => {
    it("on a non-2xx reply, without the reply or URL", async () => {
      request.mockReturnValue(
        of({ status: 422, data: { error: `bad name ${ANSWER}` } }),
      );
      const err = await failure(payload({}));
      expect(err).not.toBeInstanceOf(NonRetryableError);
      expect(err.message).toBe(
        "[webhook] FORM_WEBHOOK_MDA_URL answered HTTP 422 — submission sub-200 not delivered",
      );
    });

    it.each([
      [
        Object.assign(new Error(`connect ECONNREFUSED ${BASE}`), {
          code: "ECONNREFUSED",
        }),
        "ECONNREFUSED",
      ],
      [new TypeError(`fetch ${BASE} failed`), "TypeError"],
      [`${BASE} unreachable`, "unknown"],
    ])("on a network error, giving only its code: %#", async (thrown, code) => {
      request.mockReturnValue(throwError(() => thrown));
      const err = await failure(payload({}));
      expect(err).not.toBeInstanceOf(NonRetryableError);
      expect(err.message).toContain(`failed (${code})`);
    });
  });

  it("drops an index that isn't a webhook", async () => {
    const err = await failure({ ...payload({}), processorIndex: 0 });
    expect(err).toBeInstanceOf(NonRetryableError);
    expect(err.message).toContain(
      "processor 0 of submission sub-200 is not a v2 webhook: type cams",
    );
    expect(request).not.toHaveBeenCalled();
  });
});
