import { createHash } from "node:crypto";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { StoredFormRecipe } from "../form-recipes";
import type { ContentStoreUnavailable } from "../modules/page";
import type { Redacted } from "../modules/redacted";
import type { Result } from "../modules/result";
import { SCHEMAS } from "./contracts";
import { EDITOR_READ, storageFailed } from "./responses";
import { headerOf, isSecret, matches } from "./site";

/** api v1's server sends its FORM_RECIPES_SECRET here. */
export const FORM_RECIPES_TOKEN = "x-form-recipes-token";

/**
 * What api v1 reads: every stored form recipe (#3213). Not a site route:
 * those take a caller with no token for the public, and a recipe has no
 * public. It carries who a submission is emailed to, so only the form recipes
 * token opens it; the preview token, which reviewers' browsers hold, does not.
 */
export const formRecipeRoutes: FastifyPluginAsyncZod<{
  recipes: () => Promise<Result<StoredFormRecipe[], ContentStoreUnavailable>>;
  secret: Redacted<string> | undefined;
}> = async (api, { recipes, secret }) => {
  // Before the handler, so a caller without the token costs no query and
  // learns nothing from a 304 either.
  api.addHook("onRequest", async (request, reply) => {
    const token = headerOf(request, FORM_RECIPES_TOKEN);
    if (!secret || !token || !isSecret(token, secret))
      return reply
        .header("Cache-Control", EDITOR_READ)
        .status(401)
        .send({ error: "invalid_form_recipes_token" });
  });
  // The tag is of the body this response would send, so it can never name
  // the recipes of another read.
  api.addHook("onSend", async (request, reply, payload) => {
    if (reply.statusCode !== 200 || typeof payload !== "string") return payload;
    const etag = `"${createHash("sha256").update(payload).digest("base64url")}"`;
    reply.header("ETag", etag);
    if (!matches(request.headers["if-none-match"], etag)) return payload;
    reply.code(304);
    return null;
  });

  api.route({
    method: "GET",
    url: "/form-recipes",
    schema: SCHEMAS.listFormRecipes,
    handler: async (request, reply) => {
      const stored = await recipes();
      if (!stored.ok)
        return reply.status(500).send(storageFailed(request.log, stored.error));
      reply.header("Cache-Control", EDITOR_READ);
      return {
        forms: stored.value.map(
          ({ formId, sha256, recipe, underMaintenance }) => ({
            form_id: formId,
            sha256,
            recipe,
            under_maintenance: underMaintenance,
          }),
        ),
      };
    },
  });
};
