import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "../db";
import type { UserId } from "../modules/auth";
import { ContentStoreUnavailable } from "../modules/page";
import { err, ok, type Result } from "../modules/result";
import { authUser } from "../schema";
import type { EditorTour } from "../services/editor-tour";

/** The tour's end, in `auth_user.tour_completed_at`. Failures keep the driver's error only as their cause. */
export class PostgresTour implements EditorTour {
  /** The process's database handle. */
  constructor(private readonly db: Database) {}

  async completedAt(
    userId: UserId,
  ): Promise<Result<Date | null, ContentStoreUnavailable>> {
    try {
      const [row] = await this.db
        .select({ at: authUser.tourCompletedAt })
        .from(authUser)
        .where(eq(authUser.id, userId));
      return ok(row?.at ?? null);
    } catch (cause) {
      return err(new ContentStoreUnavailable("tourCompletedAt", cause));
    }
  }

  async complete(
    userId: UserId,
  ): Promise<Result<void, ContentStoreUnavailable>> {
    try {
      // Only a null is set, so a second call keeps the first time.
      await this.db
        .update(authUser)
        .set({ tourCompletedAt: sql`now()` })
        .where(and(eq(authUser.id, userId), isNull(authUser.tourCompletedAt)));
      return ok(undefined);
    } catch (cause) {
      return err(new ContentStoreUnavailable("completeTour", cause));
    }
  }
}
