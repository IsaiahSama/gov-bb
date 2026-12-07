import "./tracing"; // must be first — initialises the OTEL SDK before any NestJS code
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { ConsoleLogger, ValidationPipe, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DocumentBuilder, SwaggerModule } from "@nestjs/swagger";
import { DataSource } from "typeorm";
import helmet from "helmet";
import { AppModule } from "./app.module";
import { useBodyParsers } from "./common/body-parsers";
import { GlobalExceptionFilter } from "./common/exception.filter";
import { ResponseInterceptor } from "./common/response.interceptor";
import { TracingInterceptor } from "./common/tracing.interceptor";
import { MetricsService } from "./telemetry/metrics.service";

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    // Colour only on a terminal. In ECS the output goes to CloudWatch and
    // Datadog, where each escape code glues onto the next word
    // ("<ESC>[32malert check" is indexed as "32malert"), so text searches and
    // log alerts on those words never match.
    logger: new ConsoleLogger({ colors: Boolean(process.stdout.isTTY) }),
  });

  // The API sits behind one hop, the ALB, which appends the client's address to
  // X-Forwarded-For. Trusting that one hop makes `req.ip` the citizen rather
  // than the balancer, so ThrottlerGuard keeps a bucket per citizen instead of
  // one shared by everyone on the task. Only the last entry (the ALB's) is
  // trusted, so a client cannot spoof its address by sending the header.
  app.set("trust proxy", 1);

  // Enable NestJS lifecycle shutdown hooks so onApplicationShutdown() fires on
  // SIGTERM/SIGINT (e.g. on deploy). Without this the SQS consumer can't drain
  // in-flight submissions gracefully — the process is just killed.
  app.enableShutdownHooks();

  const config = app.get(ConfigService);
  const metricsService = app.get(MetricsService);
  const port = config.get<number>("app.port") ?? 3001;

  useBodyParsers(app);
  const corsOrigin =
    config.get<string>("app.corsOrigin") ?? "http://localhost:3000";
  const corsOrigins: (string | RegExp)[] = corsOrigin
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean)
    .map((o) => {
      // Support regex patterns wrapped in slashes: /\.amplifyapp\.com$/
      const match = o.match(/^\/(.+)\/([gimsuy]*)$/);
      if (match) return new RegExp(match[1], match[2]);
      return o;
    });

  // contentSecurityPolicy is disabled because the only HTML this API serves is
  // Swagger UI at /api-docs, which needs inline scripts/styles. CSP for the
  // forms app lives in apps/forms (see Amplify customHeaders).
  app.use(helmet({ contentSecurityPolicy: false }));

  app.enableCors({
    origin: corsOrigins,
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Idempotency-Key",
      "X-Recipe-Preview",
      "X-Recipe-Draft",
      "X-Smoke-Submission",
      "X-Journey-Id",
    ],
    credentials: true,
  });

  app.useGlobalFilters(new GlobalExceptionFilter(metricsService));
  app.useGlobalInterceptors(
    new ResponseInterceptor(),
    new TracingInterceptor(),
  );
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }),
  );

  // Run any pending migrations before accepting traffic. Idempotent —
  // TypeORM tracks applied migrations in its own table.
  const dataSource = app.get(DataSource);
  const logger = new Logger("Bootstrap");
  const pending = await dataSource.showMigrations();
  if (pending) {
    logger.log("Running pending database migrations…");
    await dataSource.runMigrations();
    logger.log("Migrations complete");
  }

  const swaggerConfig = new DocumentBuilder()
    .setTitle("Modular Forms API")
    .setDescription(
      "REST API for managing form definitions, drafts, and submissions.",
    )
    .setVersion("1.0")
    .addBearerAuth(
      {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Enter your Bearer token",
      },
      "bearer",
    )
    .addTag("Health", "Liveness and readiness checks")
    .addTag("Form Definitions", "Retrieve published form schemas")
    .addTag("Form Drafts", "Save and resume in-progress form submissions")
    .addTag("Submissions", "Finalise drafts into permanent form submissions")
    .build();

  const document = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup("api-docs", app, document, {
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: "alpha",
      operationsSorter: "alpha",
    },
    customSiteTitle: "Modular Forms API Docs",
  });

  await app.listen(port);
}

bootstrap();
