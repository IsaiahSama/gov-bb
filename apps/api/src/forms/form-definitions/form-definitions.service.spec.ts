import type { Mock, Mocked } from "vitest";
import { NotFoundException } from "@nestjs/common";
import type { PublicFormSummary, v2 } from "@govtech-bb/form-types";
import { ServiceStatus } from "@/database/entities/service-status.entity";
import { RegistryService } from "@/registry/registry.service";
import {
  parseDefinition,
  RecipeFileLoaderService,
} from "./recipe-file-loader.service";
import { v2Definition } from "./__fixtures__/v2-definition";
import { FormConfigService } from "../form-config/form-config.service";
import { ServiceStatusService } from "@/services/service-status.service";
import {
  FormDefinitionsService,
  effectiveVisibility,
} from "./form-definitions.service";

// ---------------------------------------------------------------------------
// Helpers shared across describe blocks
// ---------------------------------------------------------------------------

function listEntry(
  formId: string,
  title: string,
  visibility: PublicFormSummary["visibility"] = "public",
): PublicFormSummary {
  return { formId, title, version: "1.0.0", visibility };
}

function makeServiceStatus(): Mocked<ServiceStatusService> {
  return {
    list: vi.fn().mockResolvedValue([]),
    getStatus: vi.fn().mockResolvedValue(null),
  } as unknown as Mocked<ServiceStatusService>;
}

function makeFindAllMocks(entries: PublicFormSummary[]) {
  const mocks = makeMocks();
  (mocks.fileLoader.findAll as Mock).mockReturnValue(entries);
  return mocks;
}

const MOCK_RECIPE = {
  formId: "passport-renewal",
  title: "Passport Renewal",
  description: "Renew your passport",
  version: "1.0.0",
  createdAt: new Date("2026-01-01"),
  updatedAt: new Date("2026-01-01"),
  steps: [],
  processors: [],
  meta: { visibility: "public" },
};

const MOCK_HYDRATED = {
  ...MOCK_RECIPE,
  steps: [],
};

const { processors: _processors, ...MOCK_HYDRATED_STRIPPED_BASE } =
  MOCK_HYDRATED;

// All client-path responses now carry `requiresPayment` (computed from the
// merged recipe + DB processors). The fixture mock has no payment processor in
// either source, so the expected stripped shape is the base + `false`.
const MOCK_HYDRATED_STRIPPED = {
  ...MOCK_HYDRATED_STRIPPED_BASE,
  requiresPayment: false,
};

function makeMocks() {
  const registry = {
    hydrateForm: vi.fn().mockResolvedValue(MOCK_HYDRATED),
  } as unknown as Mocked<RegistryService>;

  const fileLoader = {
    findAll: vi.fn(),
    findByFormId: vi.fn(),
  } as unknown as Mocked<RecipeFileLoaderService>;

  const formConfig = {
    resolveProcessors: vi.fn().mockResolvedValue([]),
  } as unknown as Mocked<FormConfigService>;

  const serviceStatus = makeServiceStatus();

  const service = new FormDefinitionsService(
    registry,
    fileLoader,
    formConfig,
    serviceStatus,
  );
  return {
    registry,
    fileLoader,
    formConfig,
    serviceStatus,
    service,
  };
}

describe("FormDefinitionsService", () => {
  describe("findByFormId — processors stripping", () => {
    const HYDRATED_WITH_PROCESSORS = {
      ...MOCK_HYDRATED,
      processors: [{ type: "email", config: { to: "ops@example.com" } }],
    };

    it("strips processors by default (includeProcessors omitted)", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        HYDRATED_WITH_PROCESSORS,
      );

      const result = await service.findByFormId({ formId: "f" });

      expect("processors" in result).toBe(false);
    });

    it("strips processors when includeProcessors:false", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        HYDRATED_WITH_PROCESSORS,
      );

      const result = await service.findByFormId({
        formId: "f",
        includeProcessors: false,
      });

      expect("processors" in result).toBe(false);
    });

    it("keeps processors when includeProcessors:true", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        HYDRATED_WITH_PROCESSORS,
      );

      const result = await service.findByFormId({
        formId: "f",
        includeProcessors: true,
      });

      expect(result.processors).toEqual(HYDRATED_WITH_PROCESSORS.processors);
    });
  });

  // #965: payment forms (birth/death/marriage cert) were collected inline
  // by the chat because `processors` is stripped on the public contract, so
  // the chat's `needsPayment` check was always false. We now expose a safe
  // boolean `requiresPayment` derived server-side from the merged recipe +
  // form_config processors.
  describe("findByFormId — requiresPayment flag (#965)", () => {
    const PAYMENT = {
      type: "payment",
      config: { paymentCode: "X", amount: 5 },
    };
    const EMAIL = { type: "email", config: { to: "x@example.com" } };

    function hydratedWith(processors: unknown[]) {
      return { ...MOCK_HYDRATED, processors };
    }

    it("is true when the recipe has a payment processor", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(hydratedWith([PAYMENT]));

      const result = await service.findByFormId({ formId: "f" });

      expect(result.requiresPayment).toBe(true);
      expect("processors" in result).toBe(false);
    });

    it("is true when only the DB form_config adds a payment processor", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(hydratedWith([EMAIL]));
      (formConfig.resolveProcessors as Mock).mockResolvedValue([PAYMENT]);

      const result = await service.findByFormId({ formId: "f" });

      expect(result.requiresPayment).toBe(true);
    });

    it("is false when no payment processor is present in either source", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(hydratedWith([EMAIL]));

      const result = await service.findByFormId({ formId: "f" });

      expect(result.requiresPayment).toBe(false);
    });

    it("is also set when includeProcessors:true so both consumers see it", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(hydratedWith([PAYMENT]));

      const result = await service.findByFormId({
        formId: "f",
        includeProcessors: true,
      });

      expect(result.requiresPayment).toBe(true);
      expect(result.processors).toEqual([PAYMENT]);
    });
  });

  describe("findByFormId — DB processors from form_config (#716)", () => {
    const RECIPE_EMAIL = { type: "email", config: { to: "ops@example.com" } };
    const RECIPE_PAYMENT = {
      type: "payment",
      config: { paymentCode: "RECIPE", amount: 10 },
    };
    const DB_PAYMENT = {
      type: "payment",
      config: { paymentCode: "DB", amount: 25 },
    };

    function hydratedWith(processors: unknown[]) {
      return { ...MOCK_HYDRATED, processors };
    }

    it("appends DB processors after the recipe processors when includeProcessors:true", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        hydratedWith([RECIPE_EMAIL]),
      );
      (formConfig.resolveProcessors as Mock).mockResolvedValue([DB_PAYMENT]);

      const result = await service.findByFormId({
        formId: "passport-renewal",
        includeProcessors: true,
      });

      expect(formConfig.resolveProcessors).toHaveBeenCalledWith(
        "passport-renewal",
      );
      expect(result.processors).toEqual([RECIPE_EMAIL, DB_PAYMENT]);
    });

    it("drops recipe payment processors when the DB set has a payment (DB wins)", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        hydratedWith([RECIPE_EMAIL, RECIPE_PAYMENT]),
      );
      (formConfig.resolveProcessors as Mock).mockResolvedValue([DB_PAYMENT]);

      const result = await service.findByFormId({
        formId: "passport-renewal",
        includeProcessors: true,
      });

      // The recipe payment is gone; the non-payment recipe entry stays.
      expect(result.processors).toEqual([RECIPE_EMAIL, DB_PAYMENT]);
    });

    it("leaves the recipe untouched when the DB set is empty", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        hydratedWith([RECIPE_EMAIL, RECIPE_PAYMENT]),
      );
      (formConfig.resolveProcessors as Mock).mockResolvedValue([]);

      const result = await service.findByFormId({
        formId: "passport-renewal",
        includeProcessors: true,
      });

      expect(result.processors).toEqual([RECIPE_EMAIL, RECIPE_PAYMENT]);
    });

    it("does not drop recipe payments when the DB set has only non-payment processors", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        hydratedWith([RECIPE_PAYMENT]),
      );
      const dbEmail = { type: "email", config: { to: "db@example.com" } };
      (formConfig.resolveProcessors as Mock).mockResolvedValue([dbEmail]);

      const result = await service.findByFormId({
        formId: "passport-renewal",
        includeProcessors: true,
      });

      expect(result.processors).toEqual([RECIPE_PAYMENT, dbEmail]);
    });

    it("propagates when resolveProcessors throws on an invalid blob", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        hydratedWith([RECIPE_EMAIL]),
      );
      (formConfig.resolveProcessors as Mock).mockRejectedValue(
        new Error("invalid blob"),
      );

      await expect(
        service.findByFormId({
          formId: "passport-renewal",
          includeProcessors: true,
        }),
      ).rejects.toThrow("invalid blob");
    });

    it("calls resolveProcessors on the client path so requiresPayment can include DB-only payment processors (#965)", async () => {
      const { fileLoader, registry, formConfig, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      (registry.hydrateForm as Mock).mockResolvedValue(
        hydratedWith([RECIPE_EMAIL]),
      );

      await service.findByFormId({
        formId: "passport-renewal",
        includeProcessors: false,
      });

      expect(formConfig.resolveProcessors).toHaveBeenCalledWith(
        "passport-renewal",
      );
    });
  });

  describe("reads recipes from the file loader", () => {
    it("findByFormId delegates to the file loader (latest)", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);

      const result = await service.findByFormId({ formId: "passport-renewal" });

      expect(fileLoader.findByFormId).toHaveBeenCalledWith({
        formId: "passport-renewal",
      });
      expect(registry.hydrateForm).toHaveBeenCalledWith(MOCK_RECIPE);
      expect(result).toEqual(MOCK_HYDRATED_STRIPPED);
    });

    it("throws NotFoundException when the file loader returns null", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(null);

      await expect(service.findByFormId({ formId: "ghost" })).rejects.toThrow(
        NotFoundException,
      );
    });

    it("findAll delegates to the file loader", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findAll as Mock).mockReturnValue([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
          visibility: "public",
        },
      ]);

      const result = await service.findAll();

      expect(fileLoader.findAll).toHaveBeenCalled();
      expect(result).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
        },
      ]);
    });

    it("findMaintenanceFormIds delegates to the file loader", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findAll as Mock).mockReturnValue([
        {
          formId: "post-office-redirection-individual",
          title: "Post Office Redirection",
          version: "",
          visibility: "maintenance",
        },
      ]);

      const result = await service.findMaintenanceFormIds();

      expect(fileLoader.findAll).toHaveBeenCalled();
      expect(result).toEqual(["post-office-redirection-individual"]);
    });
  });

  describe("getRecipe (public)", () => {
    it("is exposed as a public method on the service", () => {
      const { service } = makeMocks();
      expect(typeof service.getRecipe).toBe("function");
    });

    it("returns the raw recipe from the file loader", async () => {
      const { fileLoader, registry, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);

      const result = await service.getRecipe({
        formId: "passport-renewal",
      });

      expect(fileLoader.findByFormId).toHaveBeenCalledWith({
        formId: "passport-renewal",
      });
      // Raw recipe — no hydration when called via getRecipe directly.
      expect(registry.hydrateForm).not.toHaveBeenCalled();
      expect(result).toBe(MOCK_RECIPE);
    });

    it("returns null when the file loader has no matching recipe", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(null);

      const result = await service.getRecipe({ formId: "ghost" });

      expect(result).toBeNull();
    });
  });

  describe("visibility gate (#1646)", () => {
    const PREVIEW_RECIPE = {
      ...MOCK_RECIPE,
      meta: { visibility: "preview" as const },
    };

    it("getRecipe returns null for a non-public recipe with no preview token", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(PREVIEW_RECIPE);

      const result = await service.getRecipe({ formId: "passport-renewal" });

      expect(result).toBeNull();
    });

    it("getRecipe returns the non-public recipe when bypassVisibility (serves the published file, gate skipped)", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(PREVIEW_RECIPE);

      const result = await service.getRecipe({
        formId: "passport-renewal",
        bypassVisibility: true,
      });

      expect(result).toBe(PREVIEW_RECIPE);
    });

    it("getRecipe still returns a public recipe", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);

      const result = await service.getRecipe({ formId: "passport-renewal" });

      expect(result).toBe(MOCK_RECIPE);
    });

    it("findByFormId throws NotFound for a non-public recipe (404 to the public)", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(PREVIEW_RECIPE);

      await expect(
        service.findByFormId({ formId: "passport-renewal" }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("findAll hides non-public forms from the list", async () => {
      const { service } = makeFindAllMocks([
        listEntry("public-form", "Public Form"),
        listEntry("preview-form", "Preview Form", "preview"),
      ]);

      const list = await service.findAll();

      expect(list.map((e) => e.formId)).toEqual(["public-form"]);
    });
  });

  describe("findAll includeNonPublic authoring mode (#1835)", () => {
    it("keeps non-public entries from the file loader's full list and stamps their visibility", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findAll as Mock).mockReturnValue([
        {
          formId: "public-form",
          title: "Public Form",
          version: "",
          visibility: "public",
        },
        {
          formId: "preview-form",
          title: "Preview Form",
          version: "",
          visibility: "preview",
        },
      ]);

      const list = await service.findAll(true);
      const byId = new Map(list.map((e) => [e.formId, e.visibility]));

      expect(fileLoader.findAll).toHaveBeenCalled();
      expect(byId.get("public-form")).toBe("public");
      expect(byId.get("preview-form")).toBe("preview");
    });
  });
});

// ---------------------------------------------------------------------------
// service_status overrides (#1896) — a status row fully overrides the recipe
// seed; absent a row, the recipe visibility is unchanged.
// ---------------------------------------------------------------------------

describe("effectiveVisibility (#1896 level mapping)", () => {
  const RECIPE_VISIBILITIES = [
    "public",
    "preview",
    "draft",
    "maintenance",
  ] as const;

  it.each(RECIPE_VISIBILITIES)(
    "an 'enabled' row maps to public regardless of recipe visibility (%s)",
    (recipeVisibility) => {
      expect(effectiveVisibility(recipeVisibility, ServiceStatus.ENABLED)).toBe(
        "public",
      );
    },
  );

  it.each(RECIPE_VISIBILITIES)(
    "a 'form_disabled' row maps to maintenance regardless of recipe visibility (%s)",
    (recipeVisibility) => {
      expect(
        effectiveVisibility(recipeVisibility, ServiceStatus.FORM_DISABLED),
      ).toBe("maintenance");
    },
  );

  it.each(RECIPE_VISIBILITIES)(
    "a 'disabled' row maps to preview regardless of recipe visibility (%s)",
    (recipeVisibility) => {
      expect(
        effectiveVisibility(recipeVisibility, ServiceStatus.DISABLED),
      ).toBe("preview");
    },
  );

  it.each(RECIPE_VISIBILITIES)(
    "no row leaves the recipe visibility unchanged (%s)",
    (recipeVisibility) => {
      expect(effectiveVisibility(recipeVisibility, undefined)).toBe(
        recipeVisibility,
      );
      expect(effectiveVisibility(recipeVisibility, null)).toBe(
        recipeVisibility,
      );
    },
  );
});

describe("FormDefinitionsService — service_status overrides (#1896)", () => {
  describe("findAll (list path)", () => {
    it("hides a public form when its row is disabled", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("public-form", "Public Form"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "public-form", status: ServiceStatus.DISABLED },
      ]);

      const list = await service.findAll();

      expect(list).toEqual([]);
    });

    it("hides a public form when its row is form_disabled", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("public-form", "Public Form"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "public-form", status: ServiceStatus.FORM_DISABLED },
      ]);

      const list = await service.findAll();

      expect(list).toEqual([]);
    });

    it("exposes a preview form when its row is enabled", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("preview-form", "Preview Form", "preview"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "preview-form", status: ServiceStatus.ENABLED },
      ]);

      const list = await service.findAll();

      expect(list).toEqual([
        { formId: "preview-form", title: "Preview Form", version: "1.0.0" },
      ]);
    });

    it("falls back to the recipe visibility when no row exists for the form", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("public-form", "Public Form"),
      ]);
      serviceStatus.list.mockResolvedValue([]);

      const list = await service.findAll();

      expect(list).toEqual([
        { formId: "public-form", title: "Public Form", version: "1.0.0" },
      ]);
    });

    it("ignores a status row whose slug matches no known formId", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("public-form", "Public Form"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "unrelated-content-slug", status: ServiceStatus.DISABLED },
      ]);

      const list = await service.findAll();

      expect(list).toEqual([
        { formId: "public-form", title: "Public Form", version: "1.0.0" },
      ]);
    });

    it("is byte-identical to the pre-#1896 public response when the status table is empty", async () => {
      const entities = [
        listEntry("passport-renewal", "Passport Renewal"),
        listEntry("birth-cert", "Birth Certificate"),
      ];
      const { serviceStatus, service } = makeFindAllMocks(entities);
      serviceStatus.list.mockResolvedValue([]);

      const result = await service.findAll();

      expect(result).toEqual([
        {
          formId: "passport-renewal",
          title: "Passport Renewal",
          version: "1.0.0",
        },
        { formId: "birth-cert", title: "Birth Certificate", version: "1.0.0" },
      ]);
    });

    it("stamps effective (not raw recipe) visibility on the authoring path", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("preview-form", "Preview Form", "preview"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "preview-form", status: ServiceStatus.ENABLED },
      ]);

      const list = await service.findAll(true);

      expect(list).toEqual([
        {
          formId: "preview-form",
          title: "Preview Form",
          version: "1.0.0",
          visibility: "public",
        },
      ]);
    });
  });

  describe("findMaintenanceFormIds (maintenance path)", () => {
    it("adds a public form to the maintenance list via a form_disabled row", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("public-form", "Public Form"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "public-form", status: ServiceStatus.FORM_DISABLED },
      ]);

      const ids = await service.findMaintenanceFormIds();

      expect(ids).toEqual(["public-form"]);
    });

    it("removes a recipe-maintenance form via an enabled row (overridden to public)", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("maintenance-form", "Maintenance Form", "maintenance"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "maintenance-form", status: ServiceStatus.ENABLED },
      ]);

      const ids = await service.findMaintenanceFormIds();

      expect(ids).toEqual([]);
    });

    it("removes a recipe-maintenance form via a disabled row (overridden to preview)", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("maintenance-form", "Maintenance Form", "maintenance"),
      ]);
      serviceStatus.list.mockResolvedValue([
        { slug: "maintenance-form", status: ServiceStatus.DISABLED },
      ]);

      const ids = await service.findMaintenanceFormIds();

      expect(ids).toEqual([]);
    });

    it("keeps a recipe-maintenance form with no overriding row", async () => {
      const { serviceStatus, service } = makeFindAllMocks([
        listEntry("maintenance-form", "Maintenance Form", "maintenance"),
      ]);
      serviceStatus.list.mockResolvedValue([]);

      const ids = await service.findMaintenanceFormIds();

      expect(ids).toEqual(["maintenance-form"]);
    });
  });

  describe("findClosedFormIds (#1936)", () => {
    const now = new Date("2026-07-10T12:00:00-04:00");

    it("returns public forms whose closingDateTime has passed", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findAll as Mock).mockReturnValue([
        {
          formId: "closed-form",
          title: "A",
          version: "",
          visibility: "public",
          closingDateTime: "2026-07-09T23:59:00-04:00",
        },
        {
          formId: "open-form",
          title: "B",
          version: "",
          visibility: "public",
          closingDateTime: "2030-01-01T00:00:00-04:00",
        },
        {
          formId: "no-deadline",
          title: "C",
          version: "",
          visibility: "public",
        },
      ]);

      const ids = await service.findClosedFormIds(now);

      expect(ids).toEqual(["closed-form"]);
    });

    it("excludes non-public forms even if their deadline has passed", async () => {
      const { fileLoader, service } = makeMocks();
      (fileLoader.findAll as Mock).mockReturnValue([
        {
          formId: "hidden",
          title: "A",
          version: "",
          visibility: "preview",
          closingDateTime: "2026-07-09T23:59:00-04:00",
        },
      ]);

      const ids = await service.findClosedFormIds(now);

      expect(ids).toEqual([]);
    });
  });

  describe("getRecipe (launch gate)", () => {
    const PREVIEW_RECIPE = {
      ...MOCK_RECIPE,
      meta: { visibility: "preview" as const },
    };

    it("nulls a public recipe when its row is disabled", async () => {
      const { fileLoader, serviceStatus, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      serviceStatus.getStatus.mockResolvedValue(ServiceStatus.DISABLED);

      const result = await service.getRecipe({ formId: "passport-renewal" });

      expect(result).toBeNull();
    });

    it("resolves a preview recipe when its row is enabled", async () => {
      const { fileLoader, serviceStatus, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(PREVIEW_RECIPE);
      serviceStatus.getStatus.mockResolvedValue(ServiceStatus.ENABLED);

      const result = await service.getRecipe({ formId: "passport-renewal" });

      expect(result).toBe(PREVIEW_RECIPE);
    });

    it("bypassVisibility still resolves a recipe hidden by a disabled row", async () => {
      const { fileLoader, serviceStatus, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);
      serviceStatus.getStatus.mockResolvedValue(ServiceStatus.DISABLED);

      const result = await service.getRecipe({
        formId: "passport-renewal",
        bypassVisibility: true,
      });

      expect(result).toBe(MOCK_RECIPE);
    });

    it("does not read service_status when bypassVisibility skips the gate", async () => {
      const { fileLoader, serviceStatus, service } = makeMocks();
      (fileLoader.findByFormId as Mock).mockReturnValue(MOCK_RECIPE);

      await service.getRecipe({
        formId: "passport-renewal",
        bypassVisibility: true,
      });

      expect(serviceStatus.getStatus).not.toHaveBeenCalled();
    });
  });
});

describe("FormDefinitionsService — v2 definitions (#49)", () => {
  /**
   * The service over a real loader holding the worked example once per entry
   * of `forms`, under that id with those settings, and `rows` as
   * `service_status`.
   */
  async function serviceOver(
    forms: Record<string, Partial<v2.FormDefinition["settings"]>>,
    rows: Record<string, ServiceStatus> = {},
  ) {
    const definition = await v2Definition();
    const loader = new RecipeFileLoaderService();
    loader.replaceAll(
      new Map(
        Object.entries(forms).map(([id, settings]) => [
          id,
          parseDefinition(
            {
              ...definition,
              id,
              settings: { ...definition.settings, ...settings },
            },
            id,
          ),
        ]),
      ),
    );
    const { registry, formConfig, serviceStatus } = makeMocks();
    serviceStatus.list.mockResolvedValue(
      Object.entries(rows).map(([slug, status]) => ({ slug, status })) as never,
    );
    serviceStatus.getStatus.mockImplementation(
      async (slug: string) => rows[slug] ?? null,
    );
    const service = new FormDefinitionsService(
      registry,
      loader,
      formConfig,
      serviceStatus,
    );
    return {
      title: definition.title as string,
      registry,
      formConfig,
      loader,
      service,
    };
  }

  it("lists a public v2 form from its settings, and a preview one only with a token", async () => {
    const { title, service } = await serviceOver({
      "public-form": {
        visibility: "public",
        contact: { title: "Environmental Health" },
      },
      "preview-form": { visibility: "preview" },
    });

    expect(await service.findAll()).toEqual([
      {
        formId: "public-form",
        title,
        version: "",
        category: "Environmental Health",
      },
    ]);
    expect(
      (await service.findAll(true)).map(({ formId, visibility }) => [
        formId,
        visibility,
      ]),
    ).toEqual([
      ["public-form", "public"],
      ["preview-form", "preview"],
    ]);
  });

  it("lets a service_status row override a v2 form's visibility in the list", async () => {
    const { service } = await serviceOver(
      {
        "public-form": { visibility: "public" },
        "preview-form": { visibility: "preview" },
      },
      {
        "public-form": ServiceStatus.DISABLED,
        "preview-form": ServiceStatus.ENABLED,
      },
    );

    expect((await service.findAll()).map((form) => form.formId)).toEqual([
      "preview-form",
    ]);
  });

  it("lists a v2 form under maintenance by its settings or by a form_disabled row", async () => {
    const { service } = await serviceOver(
      {
        "maintenance-form": { visibility: "maintenance" },
        "public-form": { visibility: "public" },
        "lifted-form": { visibility: "maintenance" },
      },
      {
        "public-form": ServiceStatus.FORM_DISABLED,
        "lifted-form": ServiceStatus.ENABLED,
      },
    );

    expect(await service.findMaintenanceFormIds()).toEqual([
      "maintenance-form",
      "public-form",
    ]);
  });

  it("lists a public v2 form whose closingDateTime has passed as closed", async () => {
    const { service } = await serviceOver({
      "closed-form": {
        visibility: "public",
        closingDateTime: "2026-07-09T23:59:00-04:00",
      },
      "open-form": {
        visibility: "public",
        closingDateTime: "2030-01-01T00:00:00-04:00",
      },
      "hidden-form": {
        visibility: "preview",
        closingDateTime: "2026-07-09T23:59:00-04:00",
      },
    });

    expect(
      await service.findClosedFormIds(new Date("2026-07-10T12:00:00-04:00")),
    ).toEqual(["closed-form"]);
  });

  // The v1 readers (drafts, submissions, files, emails) can't read v2 yet (#57).
  it("keeps a v2 form from the v1 readers: getRecipe is null, with a token too, and findByFormId a 404", async () => {
    const { registry, service } = await serviceOver({
      "public-form": { visibility: "public" },
    });

    expect(await service.getRecipe({ formId: "public-form" })).toBeNull();
    expect(
      await service.getRecipe({
        formId: "public-form",
        bypassVisibility: true,
      }),
    ).toBeNull();
    await expect(
      service.findByFormId({ formId: "public-form", bypassVisibility: true }),
    ).rejects.toThrow(NotFoundException);
    expect(registry.hydrateForm).not.toHaveBeenCalled();
  });

  it("gives the API a v2 form's hydrated definition with its processors, built once (#55)", async () => {
    const { service } = await serviceOver({
      "public-form": { visibility: "public" },
    });
    const { processors } = await v2Definition();

    const form = await service.findV2ByFormId({ formId: "public-form" });

    expect(form?.definition.processors).toEqual(processors);
    expect(
      form?.definition.steps
        .flatMap(({ elements }) => elements)
        .filter((element) => "ref" in element),
    ).toEqual([]);
    expect(form?.served).not.toHaveProperty("processors");
    expect(await service.findV2ByFormId({ formId: "public-form" })).toBe(form);
  });

  // The form's form_config row still holds v1 processors, a payment among
  // them. v2 never reads them (#85); the form gets them back only if it is
  // switched back to v1, until cutover (#34).
  it("takes a v2 form's processors from its definition alone, and a form switched back to v1 still merges its form_config row (#85)", async () => {
    const DB_EMAIL = { type: "email", config: { to: "db@example.com" } };
    const DB_PAYMENT = {
      type: "payment",
      config: { paymentCode: "DB", amount: 25 },
    };
    const RECIPE_PAYMENT = {
      type: "payment",
      config: { paymentCode: "RECIPE", amount: 10 },
    };
    const { registry, formConfig, loader, service } = await serviceOver({
      "public-form": { visibility: "public" },
    });
    (formConfig.resolveProcessors as Mock).mockResolvedValue([
      DB_EMAIL,
      DB_PAYMENT,
    ]);
    const { processors } = await v2Definition();

    const form = await service.findV2ByFormId({ formId: "public-form" });

    expect(form?.served.requiresPayment).toBe(false);
    expect(form?.definition.processors).toEqual(processors);
    expect(formConfig.resolveProcessors).not.toHaveBeenCalled();

    loader.replaceAll(
      new Map([
        ["public-form", { ...MOCK_RECIPE, formId: "public-form" } as never],
      ]),
    );
    (registry.hydrateForm as Mock).mockResolvedValue({
      ...MOCK_HYDRATED,
      processors: [RECIPE_PAYMENT],
    });

    const contract = await service.findByFormId({
      formId: "public-form",
      includeProcessors: true,
    });

    expect(contract.processors).toEqual([DB_EMAIL, DB_PAYMENT]);
    expect(contract.requiresPayment).toBe(true);
    expect(formConfig.resolveProcessors).toHaveBeenCalledWith("public-form");
  });

  it("builds a v2 form afresh once a reload or api_v2 install replaces its definition (#55)", async () => {
    const { loader, service } = await serviceOver({
      "public-form": { visibility: "public" },
    });
    const first = await service.findV2ByFormId({ formId: "public-form" });
    const fixture = await v2Definition();

    loader.replaceAll(
      new Map([
        [
          "public-form",
          parseDefinition(
            {
              ...fixture,
              id: "public-form",
              title: "Renamed",
              settings: { ...fixture.settings, visibility: "public" },
            },
            "public-form",
          ),
        ],
      ]),
    );
    const next = await service.findV2ByFormId({ formId: "public-form" });

    expect(next).not.toBe(first);
    expect(next?.served.title).toBe("Renamed");
  });

  it("gates a v2 form on its settings.visibility: a service_status row overrides it, bypassVisibility passes it (#55)", async () => {
    const { service } = await serviceOver(
      {
        "public-form": { visibility: "public" },
        "preview-form": { visibility: "preview" },
        "enabled-form": { visibility: "preview" },
        "disabled-form": { visibility: "public" },
      },
      {
        "enabled-form": ServiceStatus.ENABLED,
        "disabled-form": ServiceStatus.DISABLED,
      },
    );
    const servedId = async (formId: string, bypassVisibility?: boolean) =>
      (await service.findV2ByFormId({ formId, bypassVisibility }))?.served.id ??
      null;

    expect(await servedId("public-form")).toBe("public-form");
    expect(await servedId("preview-form")).toBeNull();
    expect(await servedId("enabled-form")).toBe("enabled-form");
    expect(await servedId("disabled-form")).toBeNull();
    expect(await servedId("preview-form", true)).toBe("preview-form");
    expect(await servedId("disabled-form", true)).toBe("disabled-form");
    expect(await servedId("missing-form", true)).toBeNull();
  });
});
