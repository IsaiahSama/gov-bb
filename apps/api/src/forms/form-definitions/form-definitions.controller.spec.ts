import type { Mock } from "vitest";

const { includeNonPublicFromAuth } = vi.hoisted(() => ({
  includeNonPublicFromAuth: vi.fn(),
}));
vi.mock("@/common/include-non-public", () => ({ includeNonPublicFromAuth }));

import { NotFoundException } from "@nestjs/common";
import { v2 } from "@govtech-bb/form-types";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { FormDefinitionsController } from "./form-definitions.controller";
import { FormDefinitionsService } from "./form-definitions.service";
import {
  parseDefinition,
  RecipeFileLoaderService,
} from "./recipe-file-loader.service";
import { v2Definition } from "./__fixtures__/v2-definition";

const mockService = {
  findAll: vi.fn(),
  findByFormId: vi.fn(),
  // Default: not a v2 form, so get() takes the v1 path.
  findV2ByFormId: vi.fn().mockResolvedValue(null),
  findMaintenanceFormIds: vi.fn(),
  findClosedFormIds: vi.fn(),
};

const mockOverridesService = {
  // Default: no override → short-circuit never fires.
  find: vi.fn().mockResolvedValue(null),
  // Default: nothing disabled → getAll filters nothing out.
  findAllFormIds: vi.fn().mockResolvedValue([]),
  disable: vi.fn(),
  enable: vi.fn(),
};

const mockConfigService = {
  get: vi.fn(),
};

const mockContentService = {
  // Default: the form is linked from no service page.
  categoryForForm: vi.fn().mockResolvedValue(undefined),
};

describe("FormDefinitionsController", () => {
  let controller: FormDefinitionsController;
  let res: { setHeader: Mock; cookie: Mock };

  beforeEach(() => {
    vi.clearAllMocks();
    mockOverridesService.find.mockResolvedValue(null);
    mockOverridesService.findAllFormIds.mockResolvedValue([]);
    mockService.findV2ByFormId.mockResolvedValue(null);
    // Default: feature disabled (empty token) so existing tests exercise non-preview path.
    mockConfigService.get.mockReturnValue("");
    // Default: no authorized GitHub caller.
    includeNonPublicFromAuth.mockResolvedValue(false);
    mockContentService.categoryForForm.mockResolvedValue(undefined);
    res = { setHeader: vi.fn(), cookie: vi.fn() };
    controller = new FormDefinitionsController(
      mockService as never,
      mockOverridesService as never,
      mockConfigService as never,
      mockContentService as never,
    );
  });

  describe("getAll (GET /form-definitions)", () => {
    it("calls service.findAll and returns success response shape with version", async () => {
      const list = [
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
        },
      ];
      mockService.findAll.mockResolvedValue(list);

      const result = await controller.getAll();

      expect(mockService.findAll).toHaveBeenCalled();
      expect(result).toMatchObject({ status: "success", data: list });
    });

    it("excludes forms that have been disabled (tombstoned)", async () => {
      mockService.findAll.mockResolvedValue([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
        },
        { formId: "retired-form", title: "Retired Form", version: "2.0.0" },
      ]);
      mockOverridesService.findAllFormIds.mockResolvedValue(["retired-form"]);

      const result = await controller.getAll();

      expect(result.data).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
        },
      ]);
    });

    it("passes each form's category through unchanged", async () => {
      const list = [
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
          category: "Immigration Department",
        },
      ];
      mockService.findAll.mockResolvedValue(list);

      const result = await controller.getAll();

      expect(result).toMatchObject({ status: "success", data: list });
    });

    describe("X-Recipe-Preview token (authoring list, #1835)", () => {
      it("includes non-public forms and sets Cache-Control: no-store when the token is valid", async () => {
        mockConfigService.get.mockReturnValue("s3cret");
        mockService.findAll.mockResolvedValue([
          { formId: "public-form", title: "Public", version: "1.0.0" },
          {
            formId: "preview-form",
            title: "Preview",
            version: "1.0.0",
            visibility: "preview",
          },
        ]);

        const result = await controller.getAll("s3cret", res as never);

        expect(mockService.findAll).toHaveBeenCalledWith(true);
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
        expect(result.data.map((f) => f.formId)).toEqual([
          "public-form",
          "preview-form",
        ]);
      });

      it("returns the public-only list and sets no Cache-Control when the token is wrong", async () => {
        mockConfigService.get.mockReturnValue("s3cret");
        mockService.findAll.mockResolvedValue([
          { formId: "public-form", title: "Public", version: "1.0.0" },
        ]);

        await controller.getAll("nope", res as never);

        expect(mockService.findAll).toHaveBeenCalledWith(false);
        expect(res.setHeader).not.toHaveBeenCalled();
      });

      it("returns the public-only list when no token header is present", async () => {
        mockConfigService.get.mockReturnValue("s3cret");
        mockService.findAll.mockResolvedValue([
          { formId: "public-form", title: "Public", version: "1.0.0" },
        ]);

        await controller.getAll(undefined, res as never);

        expect(mockService.findAll).toHaveBeenCalledWith(false);
        expect(res.setHeader).not.toHaveBeenCalled();
      });

      it("fails closed (public-only) when RECIPE_PREVIEW_TOKEN is unset even if a header is sent", async () => {
        mockConfigService.get.mockReturnValue("");
        mockService.findAll.mockResolvedValue([
          { formId: "public-form", title: "Public", version: "1.0.0" },
        ]);

        await controller.getAll("s3cret", res as never);

        expect(mockService.findAll).toHaveBeenCalledWith(false);
        expect(res.setHeader).not.toHaveBeenCalled();
      });
    });

    describe("forwarded GitHub token (feature flagging, #2902)", () => {
      it("includes non-public forms and sets Cache-Control: no-store for an authorized caller", async () => {
        includeNonPublicFromAuth.mockResolvedValue(true);
        mockService.findAll.mockResolvedValue([
          {
            formId: "draft-form",
            title: "Draft",
            version: "1.0.0",
            visibility: "draft",
          },
        ]);

        const result = await controller.getAll(
          undefined,
          res as never,
          "Bearer gh_token",
        );

        expect(includeNonPublicFromAuth).toHaveBeenCalledWith(
          "Bearer gh_token",
        );
        expect(mockService.findAll).toHaveBeenCalledWith(true);
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
        expect(result.data.map((f) => f.formId)).toEqual(["draft-form"]);
      });

      it("returns the public-only list and sets no Cache-Control for an unauthorized token", async () => {
        includeNonPublicFromAuth.mockResolvedValue(false);
        mockService.findAll.mockResolvedValue([]);

        await controller.getAll(undefined, res as never, "Bearer not-real");

        expect(mockService.findAll).toHaveBeenCalledWith(false);
        expect(res.setHeader).not.toHaveBeenCalled();
      });

      it("skips the GitHub check when a valid preview token already grants the authoring list", async () => {
        mockConfigService.get.mockReturnValue("s3cret");
        mockService.findAll.mockResolvedValue([]);

        await controller.getAll("s3cret", res as never, "Bearer gh_token");

        expect(includeNonPublicFromAuth).not.toHaveBeenCalled();
        expect(mockService.findAll).toHaveBeenCalledWith(true);
      });
    });
  });

  describe("getMaintenance (GET /form-definitions/maintenance)", () => {
    it("returns the maintenance form IDs in the success shape", async () => {
      mockService.findMaintenanceFormIds.mockResolvedValue([
        "post-office-redirection-individual",
        "apply-for-conductor-licence",
      ]);

      const result = await controller.getMaintenance();

      expect(mockService.findMaintenanceFormIds).toHaveBeenCalled();
      expect(result).toMatchObject({
        status: "success",
        data: [
          "post-office-redirection-individual",
          "apply-for-conductor-licence",
        ],
      });
    });

    it("returns an empty list when nothing is under maintenance", async () => {
      mockService.findMaintenanceFormIds.mockResolvedValue([]);

      const result = await controller.getMaintenance();

      expect(result.data).toEqual([]);
    });
  });

  describe("getClosed (GET /form-definitions/closed)", () => {
    it("returns the closed form IDs in the success shape", async () => {
      mockService.findClosedFormIds.mockResolvedValue([
        "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
      ]);

      const result = await controller.getClosed();

      expect(mockService.findClosedFormIds).toHaveBeenCalled();
      expect(result).toMatchObject({
        status: "success",
        data: [
          "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
        ],
      });
    });

    it("returns an empty list when nothing is closed", async () => {
      mockService.findClosedFormIds.mockResolvedValue([]);

      const result = await controller.getClosed();

      expect(result.data).toEqual([]);
    });
  });

  describe("get (GET /form-definitions/:formId)", () => {
    it("calls service.findByFormId with no bypass and sets Cache-Control: no-store when the header is absent (#3903)", async () => {
      const contract = {
        formId: "passport-renewal",
        title: "Passport Renewal",
      };
      mockService.findByFormId.mockResolvedValue(contract);

      const result = await controller.get(
        "passport-renewal",
        undefined,
        res as never,
      );

      expect(mockService.findByFormId).toHaveBeenCalledWith({
        formId: "passport-renewal",
        bypassVisibility: false,
      });
      // A public response must not be stored either: Chrome reuses a stored
      // copy on Back, Forward and restored tabs, however old (#3886).
      expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
      expect(result).toMatchObject({ status: "success", data: contract });
    });

    it("adds the form's analytics category from the services index (#3250)", async () => {
      mockService.findByFormId.mockResolvedValue({
        formId: "passport-renewal",
        title: "Passport Renewal",
      });
      mockContentService.categoryForForm.mockResolvedValue(
        "travel-id-citizenship",
      );

      const result = await controller.get(
        "passport-renewal",
        undefined,
        res as never,
      );

      expect(mockContentService.categoryForForm).toHaveBeenCalledWith(
        "passport-renewal",
      );
      expect(result.data).toEqual({
        formId: "passport-renewal",
        title: "Passport Renewal",
        category: "travel-id-citizenship",
      });
    });

    it("drops a recipe's own category when no service page links the form", async () => {
      mockService.findByFormId.mockResolvedValue({
        formId: "passport-renewal",
        title: "Passport Renewal",
        category: "set-in-recipe",
      });

      const result = await controller.get(
        "passport-renewal",
        undefined,
        res as never,
      );

      expect(result.data.category).toBeUndefined();
    });

    it("propagates errors from service.findByFormId", async () => {
      mockService.findByFormId.mockRejectedValue(new Error("Not found"));

      await expect(
        controller.get("missing-form", undefined, res as never),
      ).rejects.toThrow("Not found");
      // Set before the lookup, so the error response is not stored either.
      expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    });

    describe("X-Recipe-Preview token (visibility bypass)", () => {
      it("passes bypassVisibility:true and sets Cache-Control: no-store when token is valid", async () => {
        mockConfigService.get.mockReturnValue("s3cret");
        const contract = {
          formId: "passport-renewal",
          title: "Passport Renewal",
        };
        mockService.findByFormId.mockResolvedValue(contract);

        await controller.get("passport-renewal", "s3cret", res as never);

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: true,
        });
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
      });

      it("passes bypassVisibility:false and still sets Cache-Control: no-store when token is wrong", async () => {
        mockConfigService.get.mockReturnValue("s3cret");
        const contract = {
          formId: "passport-renewal",
          title: "Passport Renewal",
        };
        mockService.findByFormId.mockResolvedValue(contract);

        await controller.get("passport-renewal", "nope", res as never);

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: false,
        });
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
      });

      it("fails closed when configuredToken is empty even if header matches", async () => {
        // RECIPE_PREVIEW_TOKEN not set → feature disabled, no ""==="" match.
        mockConfigService.get.mockReturnValue("");
        const contract = {
          formId: "passport-renewal",
          title: "Passport Renewal",
        };
        mockService.findByFormId.mockResolvedValue(contract);

        await controller.get("passport-renewal", "", res as never);

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: false,
        });
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
      });
    });

    it("throws 410 GONE for a disabled form even when a valid preview token is supplied", async () => {
      mockConfigService.get.mockReturnValue("s3cret");
      mockOverridesService.find.mockResolvedValue({
        formId: "passport-renewal",
        reason: "Step 3 is broken",
        disabledBy: "alice@govtech.bb",
        disabledAt: new Date("2026-05-22T09:00:00.000Z"),
      });

      await expect(
        controller.get("passport-renewal", "s3cret", res as never),
      ).rejects.toMatchObject({
        status: 410,
        response: { disabled: true, reason: "Step 3 is broken" },
      });

      // The service must NOT be called — the kill switch fires first.
      expect(mockService.findByFormId).not.toHaveBeenCalled();
      // …and no cookie is minted for a tombstoned form.
      expect(res.cookie).not.toHaveBeenCalled();
      // Set before the kill switch fires, so the 410 is not stored either.
      expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
    });

    describe("shared preview cookie (#1646 Phase 3)", () => {
      // 4 hours, in milliseconds (express res.cookie maxAge unit). Mirrors
      // landing's 4h grant; both emit Max-Age=14400 in the Set-Cookie header.
      const FOUR_HOURS_MS = 4 * 60 * 60 * 1000;

      it("mints the shared cookie scoped to PREVIEW_COOKIE_DOMAIN when X-Recipe-Preview is valid", async () => {
        mockConfigService.get.mockImplementation(
          (key: string) =>
            ({
              RECIPE_PREVIEW_TOKEN: "s3cret",
              PREVIEW_COOKIE_DOMAIN: ".sandbox.alpha.gov.bb",
              NODE_ENV: "production",
            })[key] ?? "",
        );
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get("passport-renewal", "s3cret", res as never);

        expect(res.cookie).toHaveBeenCalledWith("preview", "preview", {
          domain: ".sandbox.alpha.gov.bb",
          httpOnly: true,
          sameSite: "lax",
          secure: true,
          maxAge: FOUR_HOURS_MS,
          path: "/",
        });
      });

      it("omits Domain (host-only) and is insecure outside production when domain is unset", async () => {
        mockConfigService.get.mockImplementation(
          (key: string) =>
            ({ RECIPE_PREVIEW_TOKEN: "s3cret", NODE_ENV: "development" })[
              key
            ] ?? "",
        );
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get("passport-renewal", "s3cret", res as never);

        expect(res.cookie).toHaveBeenCalledWith(
          "preview",
          "preview",
          expect.objectContaining({ domain: undefined, secure: false }),
        );
      });

      it("treats a `preview` cookie (no header) as a visibility bypass and mints no new cookie", async () => {
        // Token unset → the header path is disabled; the cookie alone must still
        // bypass, proving the grant is cookie PRESENCE, not the secret.
        mockConfigService.get.mockReturnValue("");
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get(
          "passport-renewal",
          undefined,
          res as never,
          "preview=preview",
        );

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: true,
        });
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
        expect(res.cookie).not.toHaveBeenCalled();
      });

      it("treats a `draft`-level cookie as a visibility bypass", async () => {
        mockConfigService.get.mockReturnValue("");
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get(
          "passport-renewal",
          undefined,
          res as never,
          "preview=draft",
        );

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: true,
        });
      });

      it("reads the legacy `1` cookie value as a bypass", async () => {
        mockConfigService.get.mockReturnValue("");
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get(
          "passport-renewal",
          undefined,
          res as never,
          "preview=1",
        );

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: true,
        });
      });

      it("parses the `preview` cookie out of a multi-cookie header", async () => {
        mockConfigService.get.mockReturnValue("");
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get(
          "passport-renewal",
          undefined,
          res as never,
          "session=abc; preview=preview; theme=dark",
        );

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: true,
        });
      });

      it("does not bypass when no `preview` cookie is present", async () => {
        mockConfigService.get.mockReturnValue("");
        mockService.findByFormId.mockResolvedValue({
          formId: "passport-renewal",
        });

        await controller.get(
          "passport-renewal",
          undefined,
          res as never,
          "session=abc; theme=dark",
        );

        expect(mockService.findByFormId).toHaveBeenCalledWith({
          formId: "passport-renewal",
          bypassVisibility: false,
        });
        expect(res.setHeader).toHaveBeenCalledWith("Cache-Control", "no-store");
        expect(res.cookie).not.toHaveBeenCalled();
      });
    });
  });
});

// GET /form-definitions/:formId for a v2 form, through the real service (#55).
describe("FormDefinitionsController — v2 forms (#55)", () => {
  // Added to the worked example's email and CAMS connector (with catchment
  // routing), so the form has one processor of each type.
  const moreProcessors: v2.Processor[] = [
    {
      type: "webhook",
      config: {
        endpoint: { env: "FORM_WEBHOOK_CASE_API_URL", path: "/cases" },
        auth: { scheme: "hmac", secretEnv: "FORM_WEBHOOK_CASE_KEY" },
      },
    },
    {
      type: "payment",
      config: {
        provider: "ezpay",
        department: "oag-registration",
        paymentCode: "awR2Da5z7K",
        amount: 5,
        description: "Licence fee",
        customerEmail: { answer: "applicant-email" },
        customerName: { answer: "applicant-first-name" },
      },
    },
  ];

  /**
   * GET for the worked example stored as `v2-form` with `visibility`, sent
   * `previewToken`. No `service_status` row; the services index links it
   * under "health". The registry and `form_config` are left out: v2 reads
   * neither.
   */
  async function getV2Form(
    visibility: v2.FormDefinition["settings"]["visibility"],
    previewToken?: string,
  ) {
    const fixture = await v2Definition();
    const definition = parseDefinition(
      {
        ...fixture,
        id: "v2-form",
        settings: { ...fixture.settings, visibility },
        processors: [...fixture.processors, ...moreProcessors],
      },
      "v2-form",
    ) as v2.FormDefinition;
    const loader = new RecipeFileLoaderService();
    loader.replaceAll(new Map([["v2-form", definition]]));
    const controller = new FormDefinitionsController(
      new FormDefinitionsService(
        {} as never,
        loader,
        {} as never,
        { getStatus: async () => null } as never,
      ),
      { find: async () => null } as never,
      {
        get: (key: string) => (key === "RECIPE_PREVIEW_TOKEN" ? "s3cret" : ""),
      } as never,
      { categoryForForm: async () => "health" } as never,
    );
    const res = { setHeader: vi.fn(), cookie: vi.fn() };
    const { data } = await controller.get(
      "v2-form",
      previewToken,
      res as never,
    );
    return { definition, data };
  }

  it("serves the served contract of the hydrated definition, with requiresPayment and category", async () => {
    const { definition, data } = await getV2Form("public");

    expect(data).toEqual({
      ...v2.toServed(hydrateDefinition(definition)),
      category: "health",
    });
    expect(data).toMatchObject({ schemaVersion: 2, requiresPayment: true });
    expect(v2.servedFormSchema.safeParse(data).error).toBeUndefined();
  });

  it("serves no processor of any type, and no CAMS or catchment config", async () => {
    const { definition, data } = await getV2Form("public");
    const served = JSON.stringify(data);

    expect(definition.processors?.map(({ type }) => type).sort()).toEqual([
      "cams",
      "email",
      "payment",
      "webhook",
    ]);
    for (const serverOnly of [
      '"processors"',
      "FORM_WEBHOOK_",
      "oag-registration",
      "awR2Da5z7K",
      "programmeCode",
      "OFFENSIVE_MATTER_LICENCE",
      "catchmentRouting",
      "Your application for an offensive matter licence",
    ])
      expect(served).not.toContain(serverOnly);
  });

  it("404s a preview v2 form, and serves it with the preview token", async () => {
    await expect(getV2Form("preview")).rejects.toThrow(NotFoundException);
    expect((await getV2Form("preview", "s3cret")).data).toMatchObject({
      id: "v2-form",
    });
  });
});
