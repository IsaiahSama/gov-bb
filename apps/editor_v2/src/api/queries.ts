import { queryOptions, type QueryClient } from "@tanstack/react-query";
import {
  ApiFailure,
  CategoryAnswerMalformed,
  isText,
  type EditorApi,
  type EstateVersion,
} from "./client";

// Every content read sits under "content", so one invalidation refreshes them all.

/**
 * How long something fetched ahead, such as a page preloaded as the author points at its link, counts as fresh: as
 * long as the router counts its own preloads fresh.
 */
export const PRELOAD_FRESH = 30_000;

/**
 * Whether a failed content read is asked again: up to three times, except for a refusal or a malformed category list,
 * which answer the same way however often they're asked.
 */
export const retryContentRead = (failures: number, error: Error) =>
  failures < 3 &&
  !(error instanceof ApiFailure && error.status >= 400 && error.status < 500) &&
  !(error instanceof CategoryAnswerMalformed);

export const servicesQuery = (api: EditorApi) =>
  queryOptions({ queryKey: ["content", "services"], queryFn: () => api.services() });

/** Existing standalone site pages, separate from the service index. */
export const sitePagesQuery = (api: EditorApi) =>
  queryOptions({ queryKey: ["content", "site-pages"], queryFn: () => api.sitePages() });

export const serviceQuery = (api: EditorApi, id: string) =>
  queryOptions({ queryKey: ["content", "service", id], queryFn: () => api.service(id) });

/** A collection and its records, such as the contacts a page's contact blocks show. */
export const collectionRecordsQuery = (api: Pick<EditorApi, "collection">, key: string) =>
  queryOptions({
    // Not collectionQuery's key: that one throws on a 404, where this one answers null
    queryKey: ["content", "contact-collection", key],
    queryFn: () =>
      api.collection(key).catch((error: Error) => {
        if (error instanceof ApiFailure && error.status === 404) return null;
        throw error;
      }),
  });

export const pageQuery = (api: EditorApi, id: string) =>
  queryOptions({ queryKey: ["content", "page", id], queryFn: () => api.page(id) });

/** The changes waiting for an approver. */
export const reviewQueueQuery = (api: Pick<EditorApi, "reviewQueue">) =>
  queryOptions({ queryKey: ["content", "review-queue"], queryFn: () => api.reviewQueue() });

/** A page's current change with what it changes against the live page; a 404 when it has none. */
export const revisionQuery = (api: Pick<EditorApi, "revision">, id: string) =>
  queryOptions({ queryKey: ["content", "revision", id], queryFn: () => api.revision(id) });

/** What happened to a page, newest first; a 404 when it has no history. */
export const historyQuery = (api: Pick<EditorApi, "history">, id: string) =>
  queryOptions({ queryKey: ["content", "history", id], queryFn: () => api.history(id) });

/**
 * The one shared category list for Categories, Services filters, page settings and Create service. A failed read
 * is thrown here, where React Query keeps it as the query's error for the screen to show.
 */
export const categoriesQuery = (api: EditorApi) =>
  queryOptions({
    queryKey: ["content", "categories"],
    queryFn: async () => {
      const listed = await api.categories();

      if (!listed.ok) throw listed.error;

      return listed.value;
    },
  });

/**
 * The signed-in employee, in the one read their roles, permissions, id and tour share. An answer without a list of
 * roles or permissions holds none, and one without an id gives null.
 */
export const meQuery = (api: Pick<EditorApi, "me">) =>
  queryOptions({
    queryKey: ["me"],
    queryFn: async (): Promise<{
      readonly roles: readonly string[];
      readonly permissions: readonly string[];
      readonly id: string | null;
      /** The API says they haven't finished the tour. An answer that doesn't say gives false, so it doesn't play. */
      readonly tourDue: boolean;
    }> => {
      const me: unknown = await api.me();

      return {
        roles: me instanceof Object && "roles" in me && Array.isArray(me.roles) ? me.roles : [],
        permissions:
          me instanceof Object && "permissions" in me && Array.isArray(me.permissions)
            ? me.permissions
            : [],
        id: me instanceof Object && "id" in me && isText(me.id) ? me.id : null,
        tourDue: me instanceof Object && "tourCompletedAt" in me && me.tourCompletedAt === null,
      };
    },
  });

/**
 * What the signed-in employee may do, which decides what the editor offers them. An answer without a list of
 * permissions holds none, so the editor offers less rather than more; the API enforces every permission either way.
 */
export const permissionsQuery = (api: Pick<EditorApi, "me">) =>
  queryOptions({ ...meQuery(api), select: (me) => me.permissions });

/** Whether the tour plays by itself: the signed-in employee hasn't finished it. */
export const tourDueQuery = (api: Pick<EditorApi, "me">) =>
  queryOptions({ ...meQuery(api), select: (me) => me.tourDue });

/** The signed-in employee's roles, which "Your access" names; what the editor offers turns on permissions, never on these. */
export const rolesQuery = (api: Pick<EditorApi, "me">) =>
  queryOptions({ ...meQuery(api), select: (me) => me.roles });

/** A role and what it lets a person do, worded by the API. */
export interface RoleDescription {
  readonly role: string;
  readonly lets: readonly string[];
  /** Every signed-in employee holds it, and nobody can give it or take it away. */
  readonly everyone: boolean;
}

/** A description as the API sends it; an API that doesn't say `everyone` means no. */
const isSentDescription = (
  value: unknown,
): value is { role: string; lets: string[]; everyone?: unknown } =>
  value instanceof Object &&
  "role" in value &&
  isText(value.role) &&
  "lets" in value &&
  Array.isArray(value.lets) &&
  value.lets.every(isText);

/**
 * Every role with what it lets a person do, in the API's words, so the editor holds none of its own. A description it
 * can't read is left out.
 */
export const roleCatalogueQuery = (api: Pick<EditorApi, "roles">) =>
  queryOptions({
    queryKey: ["role-catalogue"],
    queryFn: async (): Promise<readonly RoleDescription[]> => {
      const catalogue: unknown = await api.roles();

      return catalogue instanceof Object && "roles" in catalogue && Array.isArray(catalogue.roles)
        ? catalogue.roles
            .filter(isSentDescription)
            .map(({ role, lets, everyone }) => ({ role, lets, everyone: everyone === true }))
        : [];
    },
    staleTime: Infinity,
  });

/** The signed-in employee's user id, which tells a change they worked on from anyone else's; null if not given. */
export const employeeIdQuery = (api: Pick<EditorApi, "me">) =>
  queryOptions({ ...meQuery(api), select: (me) => me.id });

const VERSION_KEY = ["version"];

/** The estate's change token, polled; when it moves, every content read refreshes. */
export const estateVersionQuery = (api: Pick<EditorApi, "version">, client: QueryClient) =>
  queryOptions({
    queryKey: VERSION_KEY,
    queryFn: async () => {
      const previous = client.getQueryData<EstateVersion>(VERSION_KEY);
      const version = await api.version();

      if (previous && (previous.count !== version.count || previous.latest !== version.latest))
        await client.invalidateQueries({ queryKey: ["content"] });

      return version;
    },
    refetchInterval: 30_000,
  });

/** The data collections, with their record counts, for the Collections screen. */
export const collectionsQuery = (api: EditorApi) =>
  queryOptions({ queryKey: ["content", "collections"], queryFn: () => api.collections() });

/**
 * Everyone who has signed in, with their roles, and the roles given by email to people who haven't yet; only someone
 * with people:read may list them.
 */
export const peopleQuery = (api: Pick<EditorApi, "employees">) =>
  queryOptions({ queryKey: ["employees"], queryFn: () => api.employees() });

/** Private record content and definition, read together for editing. */
export const recordQuery = (api: EditorApi, key: string, recordKey: string) =>
  queryOptions({
    queryKey: ["content", "record", key, recordKey],
    queryFn: () => api.record(key, recordKey),
  });

/** One collection and its records, shared by its screen and the record dialogs over it. */
export const collectionQuery = (api: EditorApi, key: string) =>
  queryOptions({ queryKey: ["content", "collection", key], queryFn: () => api.collection(key) });
