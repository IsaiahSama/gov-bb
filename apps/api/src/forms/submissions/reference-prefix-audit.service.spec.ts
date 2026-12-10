import * as fs from "node:fs";
import * as path from "node:path";
import { EventEmitter2, EventEmitterModule } from "@nestjs/event-emitter";
import { Test } from "@nestjs/testing";
import { ReferencePrefixAuditService } from "./reference-prefix-audit.service";
import { FormConfigService } from "@/forms/form-config/form-config.service";
import {
  parseDefinition,
  RecipeFileLoaderService,
  type LoadedDefinition,
} from "@/forms/form-definitions/recipe-file-loader.service";
import {
  V2_ID,
  v2Definition,
} from "@/forms/form-definitions/__fixtures__/v2-definition";

function makeService(
  recipes: Record<string, string | undefined>,
  ministryKeys: Record<string, string>,
  formConfigOverride?: Partial<FormConfigService>,
) {
  const loader = {
    findAll: () => Object.keys(recipes).map((formId) => ({ formId })),
    findByFormId: ({ formId }: { formId: string }) => ({
      processors: [
        {
          type: "webhook",
          config: {
            mapping: {
              programmeCode: "X",
              ...(recipes[formId] ? { mdaCode: recipes[formId] } : {}),
            },
          },
        },
      ],
    }),
  } as unknown as RecipeFileLoaderService;

  const formConfig = {
    listMinistryKeysByForm: vi
      .fn()
      .mockResolvedValue(new Map(Object.entries(ministryKeys))),
    ...formConfigOverride,
  } as unknown as FormConfigService;

  return new ReferencePrefixAuditService(loader, formConfig);
}

describe("ReferencePrefixAuditService", () => {
  it("records no issues when the declared MDA codes are consistent", async () => {
    const service = makeService(
      { "temp-licence": "MOH", "eho-request": "MOH", byac: "MYS" },
      { "temp-licence": "health", "eho-request": "health", byac: "youth" },
    );

    await service.onApplicationBootstrap();

    expect(service.issues).toEqual([]);
  });

  it("records an issue when one ministry's forms disagree", async () => {
    const service = makeService(
      { "temp-licence": "MOH", "eho-request": "MHO" },
      { "temp-licence": "health", "eho-request": "health" },
    );

    await service.onApplicationBootstrap();

    expect(service.issues).toHaveLength(1);
    expect(service.issues[0]).toContain("health");
  });

  it("does not throw when mda_contact cannot be read at boot", async () => {
    const service = makeService({ "temp-licence": "MOH" }, {}, {
      listMinistryKeysByForm: vi
        .fn()
        .mockRejectedValue(new Error("connection refused")),
    } as unknown as Partial<FormConfigService>);

    await expect(service.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(service.issues).toEqual([]);
  });

  describe("v2 forms (#73)", () => {
    const V1_ID = "apply-for-offensive-waste-licence"; // declares mdaCode MOH

    /**
     * A set of a v1 recipe and #5's worked example (#88), a v2 form whose
     * CAMS connector declares `mdaCode`, with `first` ahead of its
     * processors, as the loader serves it.
     */
    async function formSet(
      mdaCode: string,
      first: unknown[] = [],
    ): Promise<Map<string, LoadedDefinition>> {
      const recipe = JSON.parse(
        fs.readFileSync(
          path.resolve(__dirname, `../form-definitions/recipes/${V1_ID}.json`),
          "utf8",
        ),
      );
      const definition = await v2Definition();
      definition.processors.find(
        (p: { type: string }) => p.type === "cams",
      ).config.mdaCode = mdaCode;
      definition.processors.unshift(...first);
      return new Map([
        [V1_ID, parseDefinition(recipe, V1_ID)],
        [V2_ID, parseDefinition(definition, V2_ID)],
      ]);
    }

    const formConfig = {
      listMinistryKeysByForm: async () =>
        new Map([
          [V1_ID, "health"],
          [V2_ID, "health"],
        ]),
    } as unknown as FormConfigService;

    // Never read: each test serves its own set.
    const emptyLoader = () =>
      new RecipeFileLoaderService(path.join(__dirname, "no-recipes"));

    it("reads a v2 form's MDA code off its CAMS connector", async () => {
      const loader = emptyLoader();
      loader.replaceAll(await formSet("MHO"));
      const service = new ReferencePrefixAuditService(loader, formConfig);

      await service.onApplicationBootstrap();

      expect(service.issues).toEqual([
        `ministry "health" has conflicting mdaCodes: MOH (${V1_ID}) vs MHO (${V2_ID})`,
      ]);
    });

    it("reads the connector's MDA code past a generic webhook ahead of it", async () => {
      const loader = emptyLoader();
      loader.replaceAll(
        await formSet("MHO", [
          {
            type: "webhook",
            config: { endpoint: { env: "FORM_WEBHOOK_X" } },
          },
        ]),
      );
      const service = new ReferencePrefixAuditService(loader, formConfig);

      await service.onApplicationBootstrap();

      expect(service.issues).toEqual([
        `ministry "health" has conflicting mdaCodes: MOH (${V1_ID}) vs MHO (${V2_ID})`,
      ]);
    });

    it("audits again when api_v2 installs a new set", async () => {
      const loader = emptyLoader();
      loader.replaceAll(await formSet("MOH"));
      const moduleRef = await Test.createTestingModule({
        imports: [EventEmitterModule.forRoot()],
        providers: [
          ReferencePrefixAuditService,
          { provide: RecipeFileLoaderService, useValue: loader },
          { provide: FormConfigService, useValue: formConfig },
        ],
      }).compile();
      await moduleRef.init();
      const service = moduleRef.get(ReferencePrefixAuditService);
      expect(service.issues).toEqual([]);

      // What ApiV2RecipesService does on an install.
      loader.replaceAll(await formSet("MHO"));
      moduleRef.get(EventEmitter2).emit("form-recipes.installed");

      await vi.waitFor(() => expect(service.issues).toHaveLength(1));
      await moduleRef.close();
    });
  });
});
