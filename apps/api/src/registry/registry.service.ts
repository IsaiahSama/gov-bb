import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import NodeCache from "node-cache";
import { CustomComponent } from "./entities/custom-component.entity";
import { hydrateForm, type CustomComponentEntry } from "./hydrate-form";
import type {
  ServiceContract,
  ServiceContractRecipe,
} from "@govtech-bb/form-types";

const CACHE_TTL_SECONDS = 60;
const CACHE_KEY = "__custom_components__";

@Injectable()
export class RegistryService {
  private readonly logger = new Logger(RegistryService.name);

  private readonly cache = new NodeCache({ stdTTL: CACHE_TTL_SECONDS });

  constructor(
    @InjectRepository(CustomComponent)
    private readonly customComponentRepo: Repository<CustomComponent>,
  ) {}

  async hydrateForm(recipe: ServiceContractRecipe): Promise<ServiceContract> {
    return hydrateForm(recipe, await this.getCustomComponents());
  }

  /**
   * The DB-backed custom components `hydrateForm` resolves refs against before
   * the built-in registry. Cached for 60s so hydration doesn't hit the
   * database on every request.
   */
  private async getCustomComponents(): Promise<CustomComponentEntry[]> {
    const cached = this.cache.get<CustomComponentEntry[]>(CACHE_KEY);
    if (cached) return cached;

    this.logger.debug("Custom components stale — reloading");

    const customs = await this.customComponentRepo.find();
    const custom: CustomComponentEntry[] = customs.map((c) => ({
      ref: `components/${c.namespace}/${c.type}`,
      definition: c.definition,
    }));

    this.cache.set(CACHE_KEY, custom);
    this.logger.debug(`Loaded ${customs.length} custom component(s)`);

    return custom;
  }
}
