import type { FastifyReply, FastifyRequest } from "fastify";
import type { ICategoryEditing } from "../services/category-editing";
import type { CollectionEditing } from "../services/collection-editing";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Employee, SelfApproval } from "../modules/auth";
import {
  permissionsOf,
  roleCatalogue,
  type PermissionDenied,
} from "../modules/permissions";
import type {
  ContentStoreUnavailable,
  PageConflict,
  PageNotFound,
  PageRejected,
  RevisionNotFound,
  RevisionStateConflict,
} from "../modules/page";
import { Redacted } from "../modules/redacted";
import type { EmployeeGate } from "../services/editor-access";
import type { EditorTour } from "../services/editor-tour";
import type { IPeople } from "../services/people";
import type { EditorIndex } from "../services/editor-index";
import type { PageEditing } from "../services/page-editing";
import { editorCategoryRoutes } from "./categories";
import { editorCollectionRoutes } from "./collections";
import { SCHEMAS } from "./contracts";
import { EDITOR_READ, rejected, storageFailed } from "./responses";
import { editorRoleRoutes } from "./roles";

/** Why a page write or review step was refused, as its response. */
function pageRefused(
  request: FastifyRequest,
  reply: FastifyReply,
  error:
    | PageNotFound
    | RevisionNotFound
    | PageConflict
    | RevisionStateConflict
    | PermissionDenied
    | SelfApproval
    | PageRejected
    | ContentStoreUnavailable,
) {
  switch (error._tag) {
    case "PageNotFound":
    case "RevisionNotFound":
      return reply
        .status(404)
        .send({ error: "not_found", message: error.message });
    case "PageConflict":
      return reply.status(409).send({
        error: "version_conflict",
        message: error.message,
        documentId: error.documentId,
      });
    case "RevisionStateConflict":
      return reply
        .status(409)
        .send({ error: error.reason, message: error.message });
    case "PermissionDenied":
    case "SelfApproval":
      return reply
        .status(403)
        .send({ error: "forbidden", message: error.message });
    case "PageRejected":
      return reply.status(422).send(rejected(error));
    case "ContentStoreUnavailable":
      return reply.status(500).send(storageFailed(request.log, error));
    default: {
      const unexpected: never = error;
      throw unexpected;
    }
  }
}

/** Authenticated editor operations, behind an employee session and the editor's Origin. */
export const editorRoutes: FastifyPluginAsyncZod<{
  editing: PageEditing;
  index: EditorIndex;
  categories: ICategoryEditing;
  collections: CollectionEditing;
  access: EmployeeGate;
  people: IPeople;
  tour: EditorTour;
  editorOrigin: string;
}> = async (
  editor,
  {
    editing,
    index,
    categories,
    collections,
    access,
    people,
    tour,
    editorOrigin,
  },
) => {
  editor.decorateRequest("employee", null);
  editor.addHook("onRequest", async (request, reply) => {
    reply.header("Cache-Control", EDITOR_READ);
    const cookie = request.headers.cookie;
    const employee = await access.requireEmployee(
      cookie === undefined ? undefined : new Redacted(cookie),
    );
    if (!employee.ok) {
      switch (employee.error._tag) {
        case "Unauthenticated":
          return reply.status(401).send({ error: "unauthenticated" });
        case "Forbidden":
          return reply.status(403).send({ error: "forbidden" });
        case "AuthUnavailable":
          // Which lookup failed, never the driver's message: it can carry SQL parameters.
          request.log.error(
            employee.error.failure.lookup === "roles"
              ? {
                  failure: "role_store_unavailable",
                  operation: employee.error.failure.operation,
                }
              : { failure: "auth_unavailable" },
            "session lookup failed",
          );
          return reply.status(503).send({ error: "auth_unavailable" });
        default: {
          const unexpected: never = employee.error;
          throw unexpected;
        }
      }
    }
    if (
      !["GET", "HEAD"].includes(request.method) &&
      request.headers.origin !== editorOrigin
    ) {
      return reply.status(403).send({ error: "forbidden" });
    }
    // Who is asking, and nothing more: each service decides what they may do.
    request.setDecorator("employee", employee.value);
  });

  /** The employee the onRequest hook admitted; every editor route runs after it. */
  const actor = (request: FastifyRequest): Employee => {
    const employee = request.getDecorator<Employee | null>("employee");
    if (!employee)
      throw new Error("Editor route ran without an authenticated employee");
    return employee;
  };

  editor.route({
    method: "GET",
    url: "/pages/:id",
    schema: SCHEMAS.getPage,
    handler: async (request, reply) => {
      const found = await editing.open(request.params.id);
      if (!found.ok)
        return reply.status(500).send(storageFailed(request.log, found.error));
      return (
        found.value ??
        reply.status(404).send({
          error: "not_found",
          message: `No page with id ${request.params.id}`,
        })
      );
    },
  });
  editor.route({
    method: "GET",
    url: "/pages/:id/history",
    schema: SCHEMAS.getPageHistory,
    handler: async (request, reply) => {
      const history = await index.history(request.params.id);
      if (!history.ok)
        return reply
          .status(500)
          .send(storageFailed(request.log, history.error));
      return history.value.length > 0
        ? { entries: history.value }
        : reply.status(404).send({
            error: "not_found",
            message: `No history for page ${request.params.id}`,
          });
    },
  });
  editor.route({
    method: "GET",
    url: "/pages/:id/revision",
    schema: SCHEMAS.getRevision,
    handler: async (request, reply) => {
      const found = await editing.revision(request.params.id);
      if (!found.ok)
        return reply.status(500).send(storageFailed(request.log, found.error));
      return (
        found.value ??
        reply.status(404).send({
          error: "not_found",
          message: `No pending revision for page ${request.params.id}`,
        })
      );
    },
  });
  editor.route({
    method: "GET",
    url: "/revisions",
    schema: SCHEMAS.listRevisions,
    handler: async (request, reply) => {
      const queue = await index.reviewQueue();
      return queue.ok
        ? { revisions: queue.value }
        : reply.status(500).send(storageFailed(request.log, queue.error));
    },
  });
  editor.route({
    method: "GET",
    url: "/editor/site-pages",
    schema: SCHEMAS.listSitePages,
    handler: async (request, reply) => {
      const pages = await index.listSitePages();
      return pages.ok
        ? { pages: pages.value }
        : reply.status(500).send(storageFailed(request.log, pages.error));
    },
  });
  editor.route({
    method: "GET",
    url: "/editor/page-paths",
    schema: SCHEMAS.pagePaths,
    handler: async (request, reply) => {
      const paths = await index.pagePaths();
      return paths.ok
        ? paths.value
        : reply.status(500).send(storageFailed(request.log, paths.error));
    },
  });
  editor.route({
    method: "GET",
    url: "/services",
    schema: SCHEMAS.listServices,
    handler: async (request, reply) => {
      const services = await index.listServices();
      return services.ok
        ? services.value
        : reply.status(500).send(storageFailed(request.log, services.error));
    },
  });
  editor.route({
    method: "GET",
    url: "/services/:id",
    schema: SCHEMAS.getService,
    handler: async (request, reply) => {
      const found = await index.service(request.params.id);
      if (!found.ok)
        return reply.status(500).send(storageFailed(request.log, found.error));
      return (
        found.value ??
        reply.status(404).send({
          error: "not_found",
          message: `No service with entry page ${request.params.id}`,
        })
      );
    },
  });
  await editor.register(editorCategoryRoutes, { categories, actor });
  await editor.register(editorCollectionRoutes, { collections, actor });
  await editor.register(editorRoleRoutes, { people, actor });
  editor.route({
    method: "GET",
    url: "/editor/me",
    schema: SCHEMAS.me,
    handler: async (request, reply) => {
      const { roles: held, ...employee } = actor(request);
      const completed = await tour.completedAt(employee.id);
      if (!completed.ok)
        return reply
          .status(500)
          .send(storageFailed(request.log, completed.error));
      return {
        ...employee,
        roles: [...held],
        permissions: [...permissionsOf(held)],
        tourCompletedAt: completed.value?.toISOString() ?? null,
      };
    },
  });
  editor.route({
    method: "POST",
    url: "/editor/me/tour",
    schema: SCHEMAS.finishTour,
    handler: async (request, reply) => {
      const completed = await tour.complete(actor(request).id);
      return completed.ok
        ? reply.status(204).send()
        : reply.status(500).send(storageFailed(request.log, completed.error));
    },
  });
  editor.route({
    method: "GET",
    url: "/editor/roles",
    schema: SCHEMAS.roles,
    handler: async () => ({ roles: [...roleCatalogue()] }),
  });
  editor.route({
    method: "GET",
    url: "/version",
    schema: SCHEMAS.version,
    handler: async (request, reply) => {
      const version = await index.version();
      return version.ok
        ? version.value
        : reply.status(500).send(storageFailed(request.log, version.error));
    },
  });
  editor.route({
    method: "POST",
    url: "/pages",
    schema: SCHEMAS.createPage,
    handler: async (request, reply) => {
      const created = await editing.create(request.body, actor(request));
      if (created.ok) return reply.status(201).send(created.value);
      return pageRefused(request, reply, created.error);
    },
  });
  editor.route({
    method: "PUT",
    url: "/pages/:id",
    schema: SCHEMAS.savePage,
    handler: async (request, reply) => {
      const { expected_version: expected, ...fields } = request.body;
      const saved = await editing.save(
        request.params.id,
        fields,
        expected,
        actor(request),
      );
      if (saved.ok) return saved.value;
      return pageRefused(request, reply, saved.error);
    },
  });
  editor.route({
    method: "POST",
    url: "/pages/:id/history/:version/restore",
    schema: SCHEMAS.restorePageVersion,
    handler: async (request, reply) => {
      const restored = await editing.restore(
        request.params.id,
        request.params.version,
        request.body.expected_version,
        actor(request),
      );
      if (restored.ok) return restored.value;
      switch (restored.error._tag) {
        case "VersionNotFound":
          return reply
            .status(404)
            .send({ error: "not_found", message: restored.error.message });
        case "VersionNotRestorable":
          return reply.status(409).send({
            error: "not_restorable",
            message: restored.error.message,
          });
        default:
          return pageRefused(request, reply, restored.error);
      }
    },
  });
  editor.route({
    method: "POST",
    url: "/pages/:id/revision/submit",
    schema: SCHEMAS.submitRevision,
    handler: async (request, reply) => {
      const expected = request.body.expected_version;
      const submitted = await editing.submit(
        request.params.id,
        expected,
        actor(request),
      );
      return submitted.ok
        ? submitted.value
        : pageRefused(request, reply, submitted.error);
    },
  });
  editor.route({
    method: "POST",
    url: "/pages/:id/revision/reject",
    schema: SCHEMAS.rejectRevision,
    handler: async (request, reply) => {
      const expected = request.body.expected_version;
      const decided = await editing.reject(
        request.params.id,
        request.body.comment,
        expected,
        actor(request),
      );
      return decided.ok
        ? decided.value
        : pageRefused(request, reply, decided.error);
    },
  });
  editor.route({
    method: "POST",
    url: "/pages/:id/revision/publish",
    schema: SCHEMAS.publishRevision,
    handler: async (request, reply) => {
      const expected = request.body.expected_version;
      const published = await editing.publish(
        request.params.id,
        expected,
        actor(request),
      );
      return published.ok
        ? published.value
        : pageRefused(request, reply, published.error);
    },
  });
  editor.route({
    method: "DELETE",
    url: "/pages/:id",
    schema: SCHEMAS.deletePage,
    handler: async (request, reply) => {
      const expected = request.query.expected_version;
      const deleted = await editing.delete(
        request.params.id,
        expected,
        actor(request),
      );
      if (deleted.ok) return reply.status(204).send();
      return pageRefused(request, reply, deleted.error);
    },
  });
};
