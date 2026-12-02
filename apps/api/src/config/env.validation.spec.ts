import { envValidationSchema } from "./env.validation";

// Minimal env satisfying every unconditionally-required var (no default,
// not optional): the four DB creds and the two EzPay vars. Mirrors the set
// the Joi schema required before this migration.
const baseEnv = {
  DB_HOST: "localhost",
  DB_USERNAME: "postgres",
  DB_PASSWORD: "postgres",
  DB_NAME: "modular_forms",
  EZPAY_BASE_URL: "https://test.ezpay.gov.bb",
  EZPAY_DEPARTMENT_API_KEYS: "{}",
};

// Adapter to the old Joi `.validate()` shape so the behavioural assertions read
// the same: { error, value }. envValidationSchema is now a Zod schema.
const validate = (env: Record<string, unknown>) => {
  const result = envValidationSchema.safeParse(env);
  return {
    error: result.success ? undefined : result.error,
    value: result.success ? result.data : undefined,
  };
};

describe("envValidationSchema", () => {
  describe("CORS_ORIGIN — production guard", () => {
    it("rejects '*' wildcard in production", () => {
      const { error } = validate({
        ...baseEnv,
        NODE_ENV: "production",
        CORS_ORIGIN: "*",
      });
      expect(error?.message).toMatch(/CORS_ORIGIN/);
      expect(error?.message).toMatch(/\*/);
    });

    it("rejects 'localhost' in production", () => {
      const { error } = validate({
        ...baseEnv,
        NODE_ENV: "production",
        CORS_ORIGIN: "http://localhost:3000",
      });
      expect(error?.message).toMatch(/CORS_ORIGIN/);
      expect(error?.message).toMatch(/localhost/);
    });

    it("rejects '127.0.0.1' in production", () => {
      const { error } = validate({
        ...baseEnv,
        NODE_ENV: "production",
        CORS_ORIGIN: "http://127.0.0.1:3000",
      });
      expect(error?.message).toMatch(/127\.0\.0\.1/);
    });

    it("rejects when one origin in a comma list is unsafe", () => {
      const { error } = validate({
        ...baseEnv,
        NODE_ENV: "production",
        CORS_ORIGIN: "https://gov.bb,http://localhost:3000",
      });
      expect(error?.message).toMatch(/localhost/);
    });

    it("accepts safe production origins", () => {
      const { error } = validate({
        ...baseEnv,
        NODE_ENV: "production",
        CORS_ORIGIN: "https://forms.gov.bb,https://staging.forms.gov.bb",
      });
      expect(error).toBeUndefined();
    });

    it("requires CORS_ORIGIN to be set in production", () => {
      const { error } = validate({ ...baseEnv, NODE_ENV: "production" });
      expect(error?.message).toMatch(/CORS_ORIGIN/);
    });

    it("defaults CORS_ORIGIN to localhost in development", () => {
      const { error, value } = validate({
        ...baseEnv,
        NODE_ENV: "development",
      });
      expect(error).toBeUndefined();
      expect(value?.CORS_ORIGIN).toBe("http://localhost:3000");
    });

    it("allows localhost in development", () => {
      const { error } = validate({
        ...baseEnv,
        NODE_ENV: "development",
        CORS_ORIGIN: "http://localhost:3000",
      });
      expect(error).toBeUndefined();
    });
  });

  describe("NODE_ENV", () => {
    it("defaults to development", () => {
      const { value } = validate({ ...baseEnv });
      expect(value?.NODE_ENV).toBe("development");
    });

    it("rejects unknown values", () => {
      const { error } = validate({ ...baseEnv, NODE_ENV: "staging" });
      expect(error?.message).toMatch(/NODE_ENV/);
    });
  });

  describe("required vars", () => {
    it("rejects a missing DB_HOST", () => {
      const { DB_HOST, ...rest } = baseEnv;
      void DB_HOST;
      const { error } = validate(rest);
      expect(error?.message).toMatch(/DB_HOST/);
    });

    it("rejects an empty-string required var (Joi `.required()` parity)", () => {
      const { error } = validate({ ...baseEnv, DB_NAME: "" });
      expect(error?.message).toMatch(/DB_NAME/);
    });

    it("rejects a non-URL EZPAY_BASE_URL", () => {
      const { error } = validate({ ...baseEnv, EZPAY_BASE_URL: "not-a-url" });
      expect(error?.message).toMatch(/EZPAY_BASE_URL/);
    });

    it("rejects a missing EZPAY_DEPARTMENT_API_KEYS", () => {
      const { EZPAY_DEPARTMENT_API_KEYS, ...rest } = baseEnv;
      void EZPAY_DEPARTMENT_API_KEYS;
      const { error } = validate(rest);
      expect(error?.message).toMatch(/EZPAY_DEPARTMENT_API_KEYS/);
    });
  });

  describe("SQS_QUEUE_URL — conditional on SQS_ENABLED", () => {
    it("requires SQS_QUEUE_URL when SQS_ENABLED=true", () => {
      const { error } = validate({ ...baseEnv, SQS_ENABLED: "true" });
      expect(error?.message).toMatch(/SQS_QUEUE_URL/);
    });

    it("accepts a valid SQS_QUEUE_URL when enabled", () => {
      const { error } = validate({
        ...baseEnv,
        SQS_ENABLED: "true",
        SQS_QUEUE_URL: "https://sqs.ca-central-1.amazonaws.com/123/q",
      });
      expect(error).toBeUndefined();
    });

    it("allows SQS_QUEUE_URL unset/empty when disabled", () => {
      const { error } = validate({ ...baseEnv, SQS_ENABLED: "false" });
      expect(error).toBeUndefined();
    });
  });

  describe("FORM_RECIPES_URL and FORM_RECIPES_SECRET — conditional on RECIPE_SOURCE (#3214)", () => {
    const recipesFromApiV2 = {
      FORM_RECIPES_URL: "https://api.example.gov.bb/v2",
      FORM_RECIPES_SECRET: "recipes-key",
    };

    it.each(["shadow", "api_v2"])(
      "requires both when RECIPE_SOURCE=%s",
      (source) => {
        const neither = validate({ ...baseEnv, RECIPE_SOURCE: source });
        expect(neither.error?.message).toMatch(/FORM_RECIPES_URL/);
        expect(neither.error?.message).toMatch(/FORM_RECIPES_SECRET/);

        const noSecret = validate({
          ...baseEnv,
          RECIPE_SOURCE: source,
          FORM_RECIPES_URL: recipesFromApiV2.FORM_RECIPES_URL,
        });
        expect(noSecret.error?.message).toMatch(/FORM_RECIPES_SECRET/);
        expect(noSecret.error?.message).not.toMatch(/FORM_RECIPES_URL/);

        const noUrl = validate({
          ...baseEnv,
          RECIPE_SOURCE: source,
          FORM_RECIPES_SECRET: recipesFromApiV2.FORM_RECIPES_SECRET,
        });
        expect(noUrl.error?.message).toMatch(/FORM_RECIPES_URL/);

        expect(
          validate({ ...baseEnv, RECIPE_SOURCE: source, ...recipesFromApiV2 })
            .error,
        ).toBeUndefined();
      },
    );

    it.each([undefined, "files", "db", "both"])(
      "needs neither when RECIPE_SOURCE=%s",
      (source) => {
        const { error, value } = validate({
          ...baseEnv,
          ...(source ? { RECIPE_SOURCE: source } : {}),
        });
        expect(error).toBeUndefined();
        expect(value).toMatchObject({
          FORM_RECIPES_URL: "",
          FORM_RECIPES_SECRET: "",
        });
      },
    );

    it("rejects a FORM_RECIPES_URL that isn't a URL", () => {
      const { error } = validate({ ...baseEnv, FORM_RECIPES_URL: "api_v2" });
      expect(error?.message).toMatch(/FORM_RECIPES_URL/);
    });
  });

  describe("EZPAY_WEBHOOK_SECRET — conditional on verify-signature", () => {
    it("requires the secret when EZPAY_WEBHOOK_VERIFY_SIGNATURE=true", () => {
      const { error } = validate({
        ...baseEnv,
        EZPAY_WEBHOOK_VERIFY_SIGNATURE: "true",
      });
      expect(error?.message).toMatch(/EZPAY_WEBHOOK_SECRET/);
    });

    it("does not require the secret when verification is off", () => {
      const { error } = validate({
        ...baseEnv,
        EZPAY_WEBHOOK_VERIFY_SIGNATURE: "false",
      });
      expect(error).toBeUndefined();
    });
  });

  describe("numeric coercion + bounds", () => {
    it("coerces numeric strings and applies defaults", () => {
      const { value } = validate({ ...baseEnv });
      expect(value?.API_PORT).toBe(3001);
      expect(value?.DB_PORT).toBe(5432);
      expect(value?.WEBHOOK_TIMEOUT_MS).toBe(10000);
      expect(value?.UPLOAD_MAX_SIZE_BYTES).toBe(10485760);
      expect(value?.UPLOAD_PRESIGN_TTL_SECONDS).toBe(900);
      expect(value?.UPLOAD_READ_URL_TTL_SECONDS).toBe(604800);
    });

    it("coerces an overridden numeric string", () => {
      const { value } = validate({ ...baseEnv, API_PORT: "8080" });
      expect(value?.API_PORT).toBe(8080);
    });

    it("enforces WEBHOOK_TIMEOUT_MS min 1000", () => {
      const { error } = validate({ ...baseEnv, WEBHOOK_TIMEOUT_MS: "500" });
      expect(error?.message).toMatch(/WEBHOOK_TIMEOUT_MS/);
    });

    it("enforces UPLOAD_PRESIGN_TTL_SECONDS min 60", () => {
      const { error } = validate({
        ...baseEnv,
        UPLOAD_PRESIGN_TTL_SECONDS: "10",
      });
      expect(error?.message).toMatch(/UPLOAD_PRESIGN_TTL_SECONDS/);
    });

    it("rejects a blank port (Joi.number() parity — not coerced to 0)", () => {
      expect(validate({ ...baseEnv, API_PORT: "" }).error?.message).toMatch(
        /API_PORT/,
      );
      expect(validate({ ...baseEnv, DB_PORT: "  " }).error?.message).toMatch(
        /DB_PORT/,
      );
    });
  });

  describe("booleans", () => {
    it("defaults DB_SYNCHRONIZE / DB_LOGGING / SQS_ENABLED to false", () => {
      const { value } = validate({ ...baseEnv });
      expect(value?.DB_SYNCHRONIZE).toBe(false);
      expect(value?.DB_LOGGING).toBe(false);
      expect(value?.SQS_ENABLED).toBe(false);
    });

    // Off until infra has granted s3:GetObjectTagging in that environment
    // (#2938); turning it on is a per-environment operator decision.
    it("defaults UPLOAD_MALWARE_SCAN_ENABLED to false and parses true", () => {
      expect(validate({ ...baseEnv }).value?.UPLOAD_MALWARE_SCAN_ENABLED).toBe(
        false,
      );
      expect(
        validate({ ...baseEnv, UPLOAD_MALWARE_SCAN_ENABLED: "true" }).value
          ?.UPLOAD_MALWARE_SCAN_ENABLED,
      ).toBe(true);
    });

    it('parses the literal "true"/"false"', () => {
      const { value } = validate({ ...baseEnv, DB_SYNCHRONIZE: "true" });
      expect(value?.DB_SYNCHRONIZE).toBe(true);
    });

    it("rejects a non-boolean string", () => {
      const { error } = validate({ ...baseEnv, DB_SYNCHRONIZE: "yes" });
      expect(error?.message).toMatch(/DB_SYNCHRONIZE/);
    });
  });

  describe("string defaults", () => {
    it("defaults the SES + feedback recipients", () => {
      const { value } = validate({ ...baseEnv });
      expect(value?.SES_FROM_ADDRESS).toBe("noreply@gov.bb");
      expect(value?.SES_DEFAULT_RECIPIENT).toBe("testing@govtech.bb");
      expect(value?.FEEDBACK_RECIPIENT).toBe("feedback@govtech.bb");
    });

    it("honours an explicit SES_DEFAULT_RECIPIENT override", () => {
      const { value } = validate({
        ...baseEnv,
        SES_DEFAULT_RECIPIENT: "ops@gov.bb",
      });
      expect(value?.SES_DEFAULT_RECIPIENT).toBe("ops@gov.bb");
    });

    it("defaults the allow-empty token + URL vars to empty string", () => {
      const { value } = validate({ ...baseEnv });
      expect(value?.FORMS_BASE_URL).toBe("");
      expect(value?.API_V2_URL).toBe("");
      expect(value?.TRACKER_LOOKUP_API_URL).toBe("");
      expect(value?.WEBHOOK_URL).toBe("");
      expect(value?.S3_BUCKET).toBe("");
      expect(value?.RECIPE_PREVIEW_TOKEN).toBe("");
      expect(value?.SMOKE_SUBMISSION_TOKEN).toBe("");
    });
  });

  describe("SQS_MAX_RECEIVE_COUNT (#2168)", () => {
    it("defaults to 3 and coerces an override", () => {
      expect(validate({ ...baseEnv }).value?.SQS_MAX_RECEIVE_COUNT).toBe(3);
      expect(
        validate({ ...baseEnv, SQS_MAX_RECEIVE_COUNT: "5" }).value
          ?.SQS_MAX_RECEIVE_COUNT,
      ).toBe(5);
    });

    it("rejects a value below 1", () => {
      expect(
        validate({ ...baseEnv, SQS_MAX_RECEIVE_COUNT: "0" }).error?.message,
      ).toMatch(/SQS_MAX_RECEIVE_COUNT/);
    });
  });

  describe("SLACK_ALERTS_WEBHOOK_URL (#2168)", () => {
    it("accepts a valid URL and an empty string (alerting off)", () => {
      expect(
        validate({
          ...baseEnv,
          SLACK_ALERTS_WEBHOOK_URL: "https://hooks.slack.com/services/x",
        }).error,
      ).toBeUndefined();
      expect(
        validate({ ...baseEnv, SLACK_ALERTS_WEBHOOK_URL: "" }).error,
      ).toBeUndefined();
    });

    it("rejects a non-URL value", () => {
      expect(
        validate({ ...baseEnv, SLACK_ALERTS_WEBHOOK_URL: "not-a-url" }).error
          ?.message,
      ).toMatch(/SLACK_ALERTS_WEBHOOK_URL/);
    });
  });

  describe("allowUnknown parity (.passthrough)", () => {
    it("preserves unknown vars used by the config factories", () => {
      const { error, value } = validate({
        ...baseEnv,
        AWS_REGION: "ca-central-1",
        AWS_DEFAULT_REGION: "ca-central-1",
        SES_ENDPOINT: "http://localhost:8005",
      });
      expect(error).toBeUndefined();
      expect(value?.AWS_REGION).toBe("ca-central-1");
      expect(value?.SES_ENDPOINT).toBe("http://localhost:8005");
    });
  });

  describe("CHAT_CALLER_TOKEN (#3623)", () => {
    it("defaults to empty, so no request gets the chat limit", () => {
      expect(validate(baseEnv).value?.CHAT_CALLER_TOKEN).toBe("");
    });

    it("keeps a configured token", () => {
      const { value } = validate({ ...baseEnv, CHAT_CALLER_TOKEN: "t0ken" });
      expect(value?.CHAT_CALLER_TOKEN).toBe("t0ken");
    });
  });
});
