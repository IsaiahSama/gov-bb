import { Injectable } from "@nestjs/common";
import { RecipeFileLoaderService } from "./recipe-file-loader.service";
import { RegistryService } from "@/registry/registry.service";
import { hydrateDefinition } from "@/registry/hydrate-definition";
import { FormConfigService } from "../form-config/form-config.service";
import { ServiceStatusService } from "@/services/service-status.service";
import { ServiceStatus } from "@/database/entities/service-status.entity";
import { AppError } from "@/common/errors";
import { getRecipeVisibility, isFormClosed, v2 } from "@govtech-bb/form-types";
import type { PlacedForm } from "@govtech-bb/form-runtime";
import type {
  Processor,
  PublicFormSummary,
  RecipeVisibility,
  ServiceContract,
  ServiceContractRecipe,
} from "@govtech-bb/form-types";

/**
 * Level mapping (#1896): a `service_status` row FULLY overrides the recipe's
 * `meta.visibility` seed — `enabled` can even raise a preview/draft recipe to
 * public (the admin's explicit, audited choice). No row (`status` undefined
 * or null) falls back to the recipe visibility unchanged, so an un-flagged
 * service behaves exactly as today. `disabled` maps to `preview`. Exported
 * for direct unit testing (see isLeafName for the
 * precedent).
 */
export function effectiveVisibility(
  recipeVisibility: RecipeVisibility,
  status: ServiceStatus | null | undefined,
): RecipeVisibility {
  switch (status) {
    case ServiceStatus.ENABLED:
      return "public";
    case ServiceStatus.FORM_DISABLED:
      return "maintenance";
    case ServiceStatus.DISABLED:
      return "preview";
    default:
      return recipeVisibility;
  }
}

/**
 * A loaded v2 form (#55). `definition` is hydrated and keeps its processors,
 * for the API's own use. It shares its inline elements with the loader's
 * stored definition (#53). `served` is what `GET /form-definitions/:formId`
 * sends (#10). Every request gets the same two objects, so never change
 * either: copy what you add to, as the controller does with `category`.
 */
export interface V2Form {
  definition: PlacedForm;
  served: v2.ServedForm;
}

@Injectable()
export class FormDefinitionsService {
  // Each loaded v2 definition's form, built on its first request, as
  // `toServed` parses (#10). Keyed by the loader's object, so a reload or an
  // api_v2 install builds afresh and the old entries are dropped.
  private readonly v2Forms = new WeakMap<v2.FormDefinition, V2Form>();

  constructor(
    private readonly registryService: RegistryService,
    private readonly recipeFileLoader: RecipeFileLoaderService,
    private readonly formConfigService: FormConfigService,
    private readonly serviceStatusService: ServiceStatusService,
  ) {}

  /** `slug → status` for every service, fetched once per request (#1896). */
  private async getStatusMap(): Promise<Map<string, ServiceStatus>> {
    const rows = await this.serviceStatusService.list();
    return new Map(rows.map((row) => [row.slug, row.status]));
  }

  /**
   * List the published forms. `includeNonPublic` is the token-gated authoring
   * path (#1835): when set, non-public forms are kept and each entry carries
   * its *effective* visibility (#1896: recipe visibility overridden by any
   * `service_status` row). Default (the public index) omits non-public forms
   * and stamps no visibility, so the public list contract is unchanged.
   */
  async findAll(includeNonPublic = false): Promise<PublicFormSummary[]> {
    return this.gateEntries(
      this.recipeFileLoader.findAll(),
      await this.getStatusMap(),
      includeNonPublic,
    );
  }

  /**
   * Apply the #1896 service_status gate to a raw (any-visibility) entry list:
   * each entry's recipe visibility is overridden by its status row (if any),
   * then filtered/stamped exactly like the old #1646/#1835 gate.
   */
  private gateEntries(
    entries: PublicFormSummary[],
    statusMap: Map<string, ServiceStatus>,
    includeNonPublic: boolean,
  ): PublicFormSummary[] {
    const result: PublicFormSummary[] = [];
    for (const entry of entries) {
      const visibility = effectiveVisibility(
        entry.visibility ?? "preview",
        statusMap.get(entry.formId),
      );
      if (visibility !== "public" && !includeNonPublic) continue;
      if (includeNonPublic) {
        result.push({ ...entry, visibility });
      } else {
        const { visibility: _visibility, ...rest } = entry;
        result.push(rest);
      }
    }
    return result;
  }

  /**
   * Form IDs currently under maintenance (#1694), by *effective* visibility
   * (#1896): recipe-maintenance forms with no overriding row, plus any form
   * whose row says `form_disabled`, minus forms whose row overrides
   * maintenance away. Maintenance forms are
   * non-public (so absent from findAll), but advertised here so landing can
   * show an "under maintenance" notice.
   */
  async findMaintenanceFormIds(): Promise<string[]> {
    return this.maintenanceIds(
      this.recipeFileLoader.findAll(),
      await this.getStatusMap(),
    );
  }

  private maintenanceIds(
    entries: PublicFormSummary[],
    statusMap: Map<string, ServiceStatus>,
  ): string[] {
    return entries
      .filter(
        (e) =>
          effectiveVisibility(
            e.visibility ?? "preview",
            statusMap.get(e.formId),
          ) === "maintenance",
      )
      .map((e) => e.formId);
  }

  /**
   * Form IDs whose application window has closed (#1936): *public* forms (by
   * effective visibility) with a `closingDateTime` at/past now, so landing can
   * hide "Start now" and show a closed notice. `now` is injectable for tests; defaults to the current
   * instant.
   */
  async findClosedFormIds(now: Date = new Date()): Promise<string[]> {
    return this.closedIds(
      this.recipeFileLoader.findAll(),
      await this.getStatusMap(),
      now,
    );
  }

  private closedIds(
    entries: PublicFormSummary[],
    statusMap: Map<string, ServiceStatus>,
    now: Date,
  ): string[] {
    return entries
      .filter(
        (e) =>
          effectiveVisibility(
            e.visibility ?? "preview",
            statusMap.get(e.formId),
          ) === "public" && isFormClosed(e.closingDateTime, now),
      )
      .map((e) => e.formId);
  }

  async findByFormId({
    formId,
    includeProcessors = false,
    bypassVisibility = false,
  }: {
    formId: string;
    includeProcessors?: boolean;
    bypassVisibility?: boolean;
  }): Promise<ServiceContract> {
    const recipe = await this.getRecipe({ formId, bypassVisibility });
    if (!recipe) {
      throw AppError.notFound("Form definition", { formId });
    }

    const contract = await this.registryService.hydrateForm(recipe);

    // Merge per-form, per-environment processors from `form_config` over the
    // recipe's (#716). DB wins on payment: the payment processor is first-wins
    // on duplicate `type: "payment"` entries (payment.processor.ts), so a pure
    // append would leave the committed recipe value silently winning. Drop
    // recipe payments first when the DB set has one.
    const dbProcessors = await this.formConfigService.resolveProcessors(formId);
    const recipeProcessors = (contract.processors ?? []) as Processor[];
    const dbHasPayment = dbProcessors.some((p) => p.type === "payment");
    const baseProcessors = dbHasPayment
      ? recipeProcessors.filter((p) => p.type !== "payment")
      : recipeProcessors;
    const mergedProcessors = [...baseProcessors, ...dbProcessors];

    // Safe public flag derived from the merged processor set. Exposed on every
    // response (client and submission paths) so the chat handoff check can
    // tell whether a form needs payment without seeing processor internals.
    // See issue #965.
    const requiresPayment = mergedProcessors.some((p) => p.type === "payment");

    if (!includeProcessors) {
      // Client path: strip processors, surface only the safe flag.
      const {
        processors: _processors,
        catchmentRouting: _catchmentRouting,
        ...stripped
      } = contract;
      return { ...stripped, requiresPayment } as ServiceContract;
    }

    // Submission path: keep processors. Only swap in the merged set when DB
    // actually contributes anything (matches pre-#965 behaviour for the empty
    // DB case).
    if (dbProcessors.length === 0) return { ...contract, requiresPayment };
    return { ...contract, processors: mergedProcessors, requiresPayment };
  }

  /**
   * Resolve a raw recipe by formId, applying the #1646 visibility gate on
   * *effective* visibility (#1896: recipe visibility overridden by any
   * `service_status` row for this formId): a non-public recipe resolves to
   * null for the public, so every consumer treats a hidden form as missing
   * (404). `bypassVisibility` (from a valid `RECIPE_PREVIEW_TOKEN` or the
   * preview cookie) skips the gate, in which case `service_status` isn't even
   * consulted.
   */
  async getRecipe({
    formId,
    bypassVisibility = false,
  }: {
    formId: string;
    bypassVisibility?: boolean;
  }): Promise<ServiceContractRecipe | null> {
    const recipe = this.recipeFileLoader.findByFormId({ formId });
    return recipe &&
      (await this.isVisible(
        formId,
        getRecipeVisibility(recipe),
        bypassVisibility,
      ))
      ? recipe
      : null;
  }

  /**
   * The v2 form stored as `formId`, behind `getRecipe`'s gate on its
   * `settings.visibility`; null for a v1 recipe, none, or a hidden form. Its
   * `requiresPayment` reads the definition's own processors: `form_config`
   * holds v1 processors, and v2 reads none of them (#9). v1 callers keep
   * `findByFormId`, which 404s a v2 form until they read v2 (#57).
   */
  async findV2ByFormId({
    formId,
    bypassVisibility = false,
  }: {
    formId: string;
    bypassVisibility?: boolean;
  }): Promise<V2Form | null> {
    const stored = this.recipeFileLoader.findV2ByFormId({ formId });
    if (
      !stored ||
      !(await this.isVisible(
        formId,
        stored.settings.visibility,
        bypassVisibility,
      ))
    ) {
      return null;
    }
    let form = this.v2Forms.get(stored);
    if (!form) {
      const definition = hydrateDefinition(stored);
      // Parsed, so `served` shares nothing with the stored definition.
      form = { definition, served: v2.toServed(definition) };
      this.v2Forms.set(stored, form);
    }
    return form;
  }

  /**
   * The #1646 gate on *effective* visibility (#1896): `visibility` overridden
   * by any `service_status` row for `formId`. `bypassVisibility` passes
   * without reading `service_status`.
   */
  private async isVisible(
    formId: string,
    visibility: RecipeVisibility,
    bypassVisibility: boolean,
  ): Promise<boolean> {
    if (bypassVisibility) return true;
    const status = await this.serviceStatusService.getStatus(formId);
    return effectiveVisibility(visibility, status) === "public";
  }
}
