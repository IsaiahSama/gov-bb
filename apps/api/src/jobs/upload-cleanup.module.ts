import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { DatabaseModule } from "../database/database.module";
import { configs } from "../config";
import { envValidationSchema } from "../config/env.validation";
import { UploadCleanupService } from "./upload-cleanup.service";

// A deliberately minimal context for the out-of-process cleanup job (#3740):
// config + TypeORM (via DatabaseModule) and the S3 client the service builds
// itself. It must NOT import AppModule — that would start the HTTP server, the
// SQS consumer and the @Cron jobs under the API task role, which has no
// s3:DeleteObject. The job runs as its own ECS task with a delete-capable role.
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: configs,
      validate: (config) => envValidationSchema.parse(config),
    }),
    DatabaseModule,
  ],
  providers: [UploadCleanupService],
})
export class UploadCleanupModule {}
