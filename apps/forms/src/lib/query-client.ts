import { QueryClient } from "@tanstack/react-query";

/**
 * Application-wide QueryClient.
 *
 * Two classes of data live here:
 *
 *  • service-contract  — raw ServiceContract from the API, mapped to
 *    ClientServiceContract.  Once a minute old, the next load serves it
 *    once more and refetches it in the background (#172).
 *
 *  • form-schema       — fully-built FormMeta (Zod schema + steps + defaults).
 *    Keyed by [formId, preview].  Built once per contract: a refetch that
 *    brings a different contract drops it, and the next load rebuilds it.
 *
 * Their own gcTime (10 min for contracts, 30 min for built forms) controls how
 * long unused entries remain in memory after their last fetch.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Avoid hammering the API on every mount; let loaders control freshness.
      staleTime: 60_000,
      gcTime: 5 * 60_000,
      // Single automatic retry on transient network errors.
      retry: 1,
      // Do not refetch when a tab regains focus — form schema doesn't change
      // mid-session.
      refetchOnWindowFocus: false,
    },
  },
});
