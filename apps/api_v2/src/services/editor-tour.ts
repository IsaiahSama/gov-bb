import type { UserId } from "../modules/auth";
import type { ContentStoreUnavailable } from "../modules/page";
import type { Result } from "../modules/result";

/** When each person finished the editor's guided tour, so it starts only for someone who hasn't (#4076). */
export interface EditorTour {
  /** When the person finished the tour, or null when they haven't. */
  completedAt(
    userId: UserId,
  ): Promise<Result<Date | null, ContentStoreUnavailable>>;
  /** Record that the person finished the tour now; a time already recorded is kept. */
  complete(userId: UserId): Promise<Result<void, ContentStoreUnavailable>>;
}
