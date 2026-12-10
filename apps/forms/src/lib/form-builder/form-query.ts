/**
 * form-query.ts
 *
 * TanStack Query option factories for the two-tier form caching strategy.
 *
 * Tier 1 — ServiceContract cache  (key: service-contract:<formId>)
 *   Fetches the raw API contract: a v1 one mapped to a ClientServiceContract,
 *   a v2 one as served (v2.ServedForm, #46).
 *   Stale after 60 seconds: the next load serves it once more and refetches
 *   it in the background (#172).
 *
 * Tier 2 — FormMeta cache  (key: form-schema:<formId>:<preview|null>)
 *   Stores the fully-built FormMeta (Zod validation schema, step list,
 *   default values, idempotency key, etc.).  The preview token is part of
 *   the cache key so a preview-built FormMeta can never be served to an
 *   untokened request.  It is built once per contract: a refetch that
 *   brings a different contract drops it, and the next load builds it again.
 *
 * Usage in a TanStack Router loader:
 *
 *   const clientContract = await queryClient.ensureQueryData(
 *     contractQueryOptions(formId, deps.preview),
 *   );
 *   return queryClient.ensureQueryData(
 *     formMetaQueryOptions(formId, clientContract, deps.preview),
 *   );
 */

import {
  queryOptions,
  replaceEqualDeep,
  type EnsureQueryDataOptions,
} from "@tanstack/react-query";
import type { ClientServiceContract, FormMeta } from "@forms/types";
import type { v2 } from "@govtech-bb/form-types";
import { fetchContract } from "./form-fetcher";

// ---------------------------------------------------------------------------
// Cache key constants
// ---------------------------------------------------------------------------

/**
 * Prefix for raw ServiceContract cache entries.
 * Full key shape: ["service-contract", formId]
 */
export const CONTRACT_CACHE_KEY = "service-contract" as const;

/**
 * Normalize the operator preview token: an empty or whitespace-only value
 * becomes `undefined`. Shared by both cache tiers so the contract key, the
 * FormMeta key, and the X-Recipe-Preview header guard can never disagree about
 * whether a request is tokened.
 */
export const normalizePreviewToken = (preview?: string): string | undefined =>
  preview?.trim() ? preview.trim() : undefined;

/**
 * Prefix for built FormMeta cache entries.
 * Full key shape: ["form-schema", formId, preview | null]
 *
 * #1196: recipe versioning is retired — a form resolves to one canonical
 * recipe, so the key no longer carries a version.
 */
export const FORM_SCHEMA_CACHE_KEY = "form-schema" as const;

/**
 * Returns the canonical cache key tuple for a built FormMeta.
 * Useful when manually invalidating or reading from the query cache.
 *
 * @example
 *   queryClient.invalidateQueries({ queryKey: formSchemaCacheKey("my-form") });
 *   queryClient.invalidateQueries({ queryKey: formSchemaCacheKey("my-form", "tok") });
 */
export const formSchemaCacheKey = (
  formId: string,
  preview?: string,
): readonly [string, string, string | null] =>
  [
    FORM_SCHEMA_CACHE_KEY,
    formId,
    normalizePreviewToken(preview) ?? null,
  ] as const;

// ---------------------------------------------------------------------------
// Tier 1 — ServiceContract query options
// ---------------------------------------------------------------------------

/**
 * TanStack Query options for fetching and caching a contract: a v1
 * ClientServiceContract, or a v2.ServedForm, which isn't mapped (#46).
 *
 * - Stale after 60 s. `revalidateIfStale` makes ensureQueryData honour that:
 *   the next load serves the cached contract once more and refetches it in
 *   the background, so a republish shows on the load after that (#172).
 * - A refetch that brings a different contract drops this key's FormMeta.
 * - GC'd from memory 10 minutes after its last fetch: nothing subscribes.
 * - For the synthetic "example" / "master" IDs, fetchContract loads a local
 *   JSON fixture and skips the network call entirely.
 *
 * @param formId   The form identifier (path param from the URL).
 * @param preview  Optional operator preview token sourced from the `?preview=`
 *                 URL search param. When present, the token is forwarded to the
 *                 API as the `X-Recipe-Preview` header so the server serves a
 *                 non-public recipe.
 *                 Including preview in the cache key ensures a preview response
 *                 can never collide with — or be served as — a normal (published)
 *                 response for the same formId.
 *                 An empty or whitespace-only value is treated as no preview so
 *                 the cache key and the header guard can never disagree.
 */
export const contractQueryOptions = (
  formId: string,
  preview?: string,
): EnsureQueryDataOptions<ClientServiceContract | v2.ServedForm> => {
  // Treat an empty/blank ?preview= the same as absent, so the cache key and the
  // header guard can never disagree.
  const previewToken = normalizePreviewToken(preview);
  return {
    queryKey: [CONTRACT_CACHE_KEY, formId, previewToken ?? null] as const,
    queryFn: async ({ client, queryKey }) => {
      const contract = await fetchContract(formId, previewToken);
      // The cached FormMeta was built from the cached contract. Drop it when
      // this one differs (a republish, or the form turning v2) or nothing is
      // cached to compare, so the next load builds it again (#46, #172).
      const cached = client.getQueryData(queryKey);
      if (replaceEqualDeep(cached, contract) !== cached) {
        client.removeQueries({
          queryKey: formSchemaCacheKey(formId, previewToken),
        });
      }
      return contract;
    },
    staleTime: 60_000,
    gcTime: 10 * 60_000,
    // Without it ensureQueryData ignores staleTime and serves the cached
    // contract until it is GC'd (#172).
    revalidateIfStale: true,
  };
};

// ---------------------------------------------------------------------------
// Tier 2 — FormMeta query options
// ---------------------------------------------------------------------------

/**
 * TanStack Query options for building and caching a FormMeta.
 *
 * #1196: recipe versioning is retired, so the cache key is `(formId, preview)`
 * with no version. Version used to be the cache-busting signal — a publish bumped
 * it, producing a new key. Without it, the contract tier drops this FormMeta
 * instead (#172):
 *
 *   recipe cached → admin republishes → the contract goes stale after 60 s →
 *   the next load refetches it in the background → the new contract differs,
 *   so this FormMeta is dropped → the load after that runs buildForm() against
 *   the new contract under the same (formId, preview) key.
 *
 * An unchanged refetch keeps it, so buildForm() runs once per contract. The
 * loader reads it with ensureQueryData, which doesn't check staleTime, so a
 * cached FormMeta lasts until it is dropped or GC'd.
 *
 * gcTime: 30 minutes after it was built — keeps recently-visited forms readily
 * available without holding memory indefinitely.
 *
 * @param formId          The form identifier.
 * @param clientContract  The already-fetched and locale-mapped contract that
 *                        buildForm() runs against.
 * @param preview         Optional operator preview token. When present it is
 *                        included in the cache key so a preview-built FormMeta
 *                        can never be served to an untokened request.
 *                        Normalization follows the same rules as
 *                        `normalizePreviewToken` (blank → treated as no preview).
 */
export const formMetaQueryOptions = (
  formId: string,
  clientContract: ClientServiceContract,
  preview?: string,
) =>
  queryOptions<FormMeta>({
    queryKey: formSchemaCacheKey(formId, preview),
    // buildForm marks parish fields on the contract it's given. A copy keeps
    // the cached contract as fetched, so an unchanged refetch compares equal.
    queryFn: () =>
      import("./build-form").then((m) =>
        m.buildForm(structuredClone(clientContract)),
      ),
    staleTime: 60_000,
    gcTime: 30 * 60_000,
  });
