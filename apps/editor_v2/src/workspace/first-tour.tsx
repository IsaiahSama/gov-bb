import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, type ReactNode } from "react";
import type { EditorApi } from "../api/client";
import { tourDueQuery } from "../api/queries";
import { TourProvider, useTour } from "./tour";

/**
 * The tour that plays by itself: waiting for the first answer about the person, playing, or over, whether it played or
 * wasn't to. It plays at most once, and only it records the person finished.
 */
type FirstTourState = "waiting" | "playing" | "over";

// Kept with the query client, which lasts as long as the page, so neither entering the workspace again in this tab
// nor a read that still says they haven't finished it, such as after a record that failed, plays it again
const firstTours = new WeakMap<QueryClient, FirstTourState>();

/**
 * Plays the tour once for someone the API says hasn't finished it. That comes in the read their permissions come in,
 * so the workspace is showing what they may use, People included, as the tour reads which steps to show.
 */
function FirstTour({ api }: { api: Pick<EditorApi, "me"> }) {
  const client = useQueryClient();
  const { isPending, data: due } = useQuery(tourDueQuery(api));
  const { startTour } = useTour();

  useEffect(() => {
    if (isPending || firstTours.has(client)) return;
    // Decided on the first answer: a read that failed doesn't start it later, in the middle of the person's work
    firstTours.set(client, due ? "playing" : "over");

    if (due) startTour();
  }, [client, isPending, due, startTour]);

  return null;
}

/**
 * The workspace's tour, which plays by itself on a person's first visit and records when they finish that one, so it
 * doesn't play by itself again on any browser. Played from Help, it records nothing.
 */
export function FirstTourProvider({
  api,
  children,
}: {
  api: Pick<EditorApi, "me" | "finishTour">;
  children: ReactNode;
}) {
  const client = useQueryClient();

  return (
    <TourProvider
      onFinish={() => {
        if (firstTours.get(client) !== "playing") return;
        firstTours.set(client, "over");
        // If it isn't recorded, the tour plays again at their next sign-in, which is better than interrupting them
        api.finishTour().catch(() => {});
      }}
    >
      {children}
      <FirstTour api={api} />
    </TourProvider>
  );
}
