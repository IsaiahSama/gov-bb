/**
 * Document-level OpenAPI metadata. The operations come from the route schemas
 * themselves (`routes/contracts.ts`), the same Zod objects Fastify validates
 * requests and serialises responses with.
 *
 * OpenAPI 3.0.3, for which the Zod transform spells a nullable field
 * `nullable: true`.
 */

/** OpenAPI metadata and the employee-session security scheme. */
export const OPENAPI_DOCUMENT = {
  openapi: "3.0.3",
  info: {
    title: "api_v2",
    description:
      "Public markdown content, categories and search text, and " +
      "employee-authenticated editor operations. " +
      "Editor reads, writes, and the version token require a session from a Google Workspace account on an allowed domain.",
    version: "0.0.0",
  },
  tags: [
    { name: "pages", description: "Content pages, stored as markdown" },
    {
      name: "categories",
      description: "The categories and subcategories the site lists",
    },
    {
      name: "collections",
      description:
        "Data collections: facts many pages repeat, such as a department's phone number, kept once as records",
    },
    { name: "search", description: "The text search indexes" },
    {
      name: "forms",
      description: "Form recipes, as api v1 reads them; not for the site",
    },
    { name: "meta", description: "Freshness" },
    {
      name: "auth",
      description: "Google Workspace sign-in and sessions",
    },
    { name: "admin", description: "Who holds which role; admins only" },
  ],
  components: {
    securitySchemes: {
      previewToken: {
        type: "apiKey" as const,
        in: "header" as const,
        name: "x-preview-token",
        description:
          "The site's PREVIEW_SECRET, sent server to server. Optional on " +
          "site reads; with it, `preview` content is served too.",
      },
      formRecipesToken: {
        type: "apiKey" as const,
        in: "header" as const,
        name: "x-form-recipes-token",
        description:
          "api v1's FORM_RECIPES_SECRET, sent server to server. The only " +
          "credential the form recipes read accepts.",
      },
      editorSession: {
        type: "apiKey" as const,
        in: "cookie" as const,
        name: "better-auth.session_token",
        description:
          "HTTP-only employee session cookie; Secure-prefixed in production.",
      },
    },
  },
};
