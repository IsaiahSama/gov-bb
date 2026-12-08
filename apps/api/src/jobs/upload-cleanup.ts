import { NestFactory } from "@nestjs/core";
import { Logger } from "@nestjs/common";
import { UploadCleanupModule } from "./upload-cleanup.module";
import { UploadCleanupService } from "./upload-cleanup.service";

// Entry point for the scheduled ECS task: `node dist/src/jobs/upload-cleanup.js`
// (see apps/api/package.json `upload-cleanup`). A standalone application
// context — no HTTP server, no SQS consumer — so it runs under the job's own
// delete-capable role rather than the API's (#3740).
async function main(): Promise<void> {
  const app = await NestFactory.createApplicationContext(UploadCleanupModule, {
    // Plain levels, no colour: output goes to CloudWatch (see main.ts).
    logger: ["log", "warn", "error"],
  });
  try {
    const counts = await app.get(UploadCleanupService).run();
    // A delete failure (counts.failed > 0) surfaces as a failed ECS run.
    process.exitCode = counts.failed > 0 ? 1 : 0;
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  new Logger("upload-cleanup").error("Upload cleanup failed", err as Error);
  process.exitCode = 1;
});
