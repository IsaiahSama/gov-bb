import { Module } from "@nestjs/common";
import { FormDefinitionsController } from "./form-definitions.controller";
import { FormDefinitionsService } from "./form-definitions.service";
import { RecipeFileLoaderService } from "./recipe-file-loader.service";
import { ApiV2RecipesService } from "./api-v2-recipes.service";
import { FormDisabledOverridesModule } from "../form-disabled-overrides/form-disabled-overrides.module";
import { FormConfigModule } from "../form-config/form-config.module";
import { RegistryModule } from "@/registry/registry.module";
import { ServiceStatusModule } from "@/services/service-status.module";
import { ContentModule } from "@/content/content.module";

@Module({
  imports: [
    RegistryModule,
    FormDisabledOverridesModule,
    FormConfigModule,
    ServiceStatusModule,
    ContentModule,
  ],
  controllers: [FormDefinitionsController],
  providers: [
    FormDefinitionsService,
    RecipeFileLoaderService,
    ApiV2RecipesService,
  ],
  exports: [
    FormDefinitionsService,
    RecipeFileLoaderService,
    ApiV2RecipesService,
  ],
})
export class FormDefinitionsModule {}
