import { STATUS_CODES } from "node:http";
import Fastify, {
  LogController,
  type FastifyBaseLogger,
  type FastifyError,
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";
import cors from "@fastify/cors";
import swagger from "@fastify/swagger";
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
} from "fastify-type-provider-zod";
import { OPENAPI_DOCUMENT } from "./openapi";
import type { StoredFormRecipe } from "./form-recipes";
import type { ContentStoreUnavailable } from "./modules/page";
import type { Redacted } from "./modules/redacted";
import type { Result } from "./modules/result";
import { authRoutes, type AuthHandler } from "./routes/auth";
import { editorRoutes } from "./routes/editor";
import { formRecipeRoutes } from "./routes/form-recipes";
import { siteRoutes } from "./routes/site";
import type { EmployeeGate } from "./services/editor-access";
import type { EditorTour } from "./services/editor-tour";
import type { IPeople } from "./services/people";
import type { ICategoryEditing } from "./services/category-editing";
import type { CollectionEditing } from "./services/collection-editing";
import type { EditorIndex } from "./services/editor-index";
import type { PageEditing } from "./services/page-editing";
import type { PageResolution } from "./services/page-resolution";
import type { SiteNavigation } from "./services/site-navigation";

/** A Scalar reference page over the generated spec, served under `basePath`. */
const docsHtml = (basePath: string) => `<!doctype html>
<html>
  <head>
    <title>api_v2</title>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
  </head>
  <body>
    <script id="api-reference" data-url="${basePath}/docs/openapi.json"></script>
    <script
      src="https://cdn.jsdelivr.net/npm/@scalar/api-reference@1.73.0/dist/browser/standalone.js"
      integrity="sha384-OKyMdsDX84ypSZEhVun8YElXk5c2GQaH3EXPOc6ItmVcLDUAvKHYwvDLvAgsqVtB"
      crossorigin="anonymous"
    ></script>
  </body>
</html>`;

/**
 * HTTP dependencies, constructed once by the process composition root. Each
 * route plugin receives exactly the ones it uses as its options; nothing is
 * decorated onto the Fastify instance.
 */
export interface AppOptions {
  readonly resolution: PageResolution;
  readonly navigation: SiteNavigation;
  readonly editing: PageEditing;
  readonly index: EditorIndex;
  readonly categories: ICategoryEditing;
  readonly collections: CollectionEditing;
  /** Every stored form recipe, for api v1's read. */
  readonly formRecipes: () => Promise<
    Result<StoredFormRecipe[], ContentStoreUnavailable>
  >;
  readonly access: EmployeeGate;
  /** Who has signed in and which roles they hold, for the admin routes. */
  readonly people: IPeople;
  /** When each person finished the editor's guided tour. */
  readonly tour: EditorTour;
  readonly auth: AuthHandler;
  readonly config: {
    readonly apiOrigin: string;
    readonly editorOrigin: string;
    /** Where every route is mounted: "" for the root, or e.g. "/v2" (#3745). */
    readonly basePath?: string;
  };
  /** The site's preview token; without it, preview reads are refused. */
  readonly previewSecret?: Redacted<string>;
  /** Landing's token; with it, site reads skip the rate limit. */
  readonly landingSecret?: Redacted<string>;
  /** api v1's token; without it, the form recipes read is refused. */
  readonly formRecipesSecret?: Redacted<string>;
  /** The root logger shared with database and authentication adapters. */
  readonly logger?: FastifyBaseLogger;
  /** Whether the database answers; `/health/db` reports it, never the load balancer. */
  readonly ready: () => Promise<boolean>;
}

/**
 * Fastify's request log, minus the incoming line and the url: its query can
 * carry OAuth codes, so a request is identified by its route pattern.
 */
class RequestLog extends LogController {
  override incomingRequest(): void {}

  override requestCompleted(
    _error: Error | null | undefined,
    request: FastifyRequest,
    reply: FastifyReply,
  ): void {
    request.log.info(
      {
        method: request.method,
        route: request.routeOptions.url,
        statusCode: reply.statusCode,
        responseTime: reply.elapsedTime,
      },
      "request completed",
    );
  }
}

/** Construct HTTP transport around explicit application capabilities. */
export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { logger, config } = options;
  const basePath = config.basePath ?? "";
  const app = Fastify({
    // The ALB is the only peer with a private address, so request.ip is the
    // client it forwards; a numeric hop count is disabled since Fastify 5.12.1.
    trustProxy: "uniquelocal",
    logController: new RequestLog(),
    ...(logger ? { loggerInstance: logger } : {}),
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(cors, {
    origin: (origin, callback) =>
      callback(null, !origin || origin === config.editorOrigin),
    credentials: true,
    methods: ["GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "If-None-Match"],
  });
  // Swagger must load before routes so its onRoute hook sees their schemas.
  await app.register(swagger, {
    openapi: OPENAPI_DOCUMENT,
    transform: jsonSchemaTransform,
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    // Fastify's own refusals (invalid JSON, wrong content type, too large,
    // schema validation) carry their 4xx status; only failures are 500s.
    const status = error.statusCode ?? 500;
    if (status < 500)
      return reply.status(status).send({
        error: (STATUS_CODES[status] ?? "error")
          .toLowerCase()
          .replaceAll(" ", "_"),
        message: error.message,
      });
    // The message can carry SQL parameters or tokens, so only the code is logged.
    request.log.error(
      { failure: "internal_error", code: error.code },
      "request failed",
    );
    return reply.status(500).send({ error: "internal_error" });
  });
  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send({
      error: "not_found",
      message: `No route for ${request.method} ${request.url.split("?")[0]}`,
    }),
  );

  // Every route sits under the base path, and nothing answers at the root
  // when there is one: the host's other paths belong to another API (#3745).
  await app.register(
    async (api) => {
      api.get("/docs/openapi.json", { schema: { hide: true } }, async () =>
        app.swagger(),
      );
      api.get("/docs", { schema: { hide: true } }, async (_request, reply) =>
        reply.type("text/html; charset=utf-8").send(docsHtml(basePath)),
      );
      api.get("/health", { schema: { hide: true } }, async () => ({
        status: "ok",
      }));
      api.get(
        "/health/db",
        { schema: { hide: true } },
        async (_request, reply) =>
          (await options.ready())
            ? { status: "ok" }
            : reply.status(503).send({ error: "database_unavailable" }),
      );
      await api.register(siteRoutes, {
        resolution: options.resolution,
        navigation: options.navigation,
        collections: options.collections,
        previewSecret: options.previewSecret,
        landingSecret: options.landingSecret,
      });
      await api.register(formRecipeRoutes, {
        recipes: options.formRecipes,
        secret: options.formRecipesSecret,
      });
      await api.register(editorRoutes, {
        editing: options.editing,
        index: options.index,
        categories: options.categories,
        collections: options.collections,
        access: options.access,
        people: options.people,
        tour: options.tour,
        editorOrigin: config.editorOrigin,
      });
      await api.register(authRoutes, {
        auth: options.auth,
        apiOrigin: config.apiOrigin,
      });
    },
    { prefix: basePath },
  );
  return app;
}
