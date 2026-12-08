import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { DataSource, MoreThanOrEqual } from "typeorm";
import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { FormSubmissionEntity } from "@/database/entities/form-submission.entity";
import { FormDraftEntity } from "@/database/entities/form-draft.entity";
import { SUBMISSION_KEY_PATTERN } from "../files/submission-key";
import { DRAFT_EXPIRY_DAYS } from "../forms/form-drafts/form-drafts.constants";

const UPLOAD_PREFIX = "uploads/";

// A draft is deleted after DRAFT_EXPIRY_DAYS without activity, so an upload
// older than that can no longer gain a new draft reference. The extra day is
// margin (clock skew, a draft saved right on the boundary); deriving it from
// DRAFT_EXPIRY_DAYS keeps the two from silently drifting apart.
const MIN_AGE_DAYS = DRAFT_EXPIRY_DAYS + 1;

// S3 caps ListObjectsV2 at 1000 keys/page and DeleteObjects at 1000 keys/call.
const S3_DELETE_BATCH = 1000;

export interface CleanupCounts {
  listed: number;
  kept: number;
  skipped: number;
  deleted: number;
  failed: number;
}

/**
 * Collects every upload key a set of jsonb `values` blobs references. A file
 * field holds items shaped `{ key, name, size, type }`, nested under field ids
 * within (possibly repeatable) step objects — the same shape
 * `FilesService.collectFileEntries` reads. This walks the structure generically
 * (no recipe needed) and keeps each string `key` that is a real upload key.
 * Pure and exported so the reference set is unit-testable without a database.
 */
export function collectReferencedUploadKeys(
  valuesRows: Array<Record<string, unknown>>,
): Set<string> {
  const keys = new Set<string>();
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node && typeof node === "object") {
      for (const [prop, value] of Object.entries(node)) {
        if (
          prop === "key" &&
          typeof value === "string" &&
          SUBMISSION_KEY_PATTERN.test(value)
        ) {
          keys.add(value);
        }
        visit(value);
      }
    }
  };
  for (const row of valuesRows) visit(row);
  return keys;
}

/**
 * Deletes uploaded files under `uploads/` that no submission or draft points to
 * and that are older than DRAFT_EXPIRY_DAYS + 1 (#3740). Runs as its own
 * out-of-process ECS task, never under the API role (which has no
 * s3:DeleteObject by design). With UPLOAD_CLEANUP_DRY_RUN=true it logs the
 * counts and deletes nothing.
 */
@Injectable()
export class UploadCleanupService {
  private readonly logger = new Logger(UploadCleanupService.name);
  private readonly s3: S3Client;
  private readonly bucket: string;
  private readonly dryRun: boolean;

  constructor(
    private readonly config: ConfigService,
    private readonly dataSource: DataSource,
  ) {
    // Mirror FilesService: static creds only against a custom endpoint
    // (LocalStack/dev); deployed environments leave them unset so the SDK uses
    // the task's IAM role.
    const region = this.config.get<string>("upload.region")!;
    const endpoint = this.config.get<string | undefined>("upload.endpoint");
    const forcePathStyle = this.config.get<boolean>("upload.forcePathStyle");
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
    const useStaticCreds = !!endpoint && !!accessKeyId && !!secretAccessKey;
    this.s3 = new S3Client({
      region,
      ...(endpoint ? { endpoint, forcePathStyle: !!forcePathStyle } : {}),
      ...(useStaticCreds
        ? {
            credentials: {
              accessKeyId: accessKeyId!,
              secretAccessKey: secretAccessKey!,
            },
          }
        : {}),
    });
    this.bucket = this.config.get<string>("upload.bucket") ?? "";
    this.dryRun = process.env.UPLOAD_CLEANUP_DRY_RUN === "true";
  }

  async run(): Promise<CleanupCounts> {
    if (!this.bucket) throw new Error("upload.bucket is not configured");
    const cutoff = new Date(Date.now() - MIN_AGE_DAYS * 24 * 60 * 60 * 1000);

    // 1. Page through uploads/, keeping objects older than the cutoff.
    const stale: string[] = [];
    let oldestStale: Date | undefined;
    let listed = 0;
    let token: string | undefined;
    do {
      const page = await this.s3.send(
        new ListObjectsV2Command({
          Bucket: this.bucket,
          Prefix: UPLOAD_PREFIX,
          ContinuationToken: token,
        }),
      );
      for (const obj of page.Contents ?? []) {
        listed++;
        if (!obj.Key || !obj.LastModified || obj.LastModified >= cutoff) {
          continue;
        }
        stale.push(obj.Key);
        if (!oldestStale || obj.LastModified < oldestStale) {
          oldestStale = obj.LastModified;
        }
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token);

    // 2. Only our own keys are deletable. Anything else under uploads/ is left
    //    alone and counted (never deleted).
    const ours = stale.filter((key) => SUBMISSION_KEY_PATTERN.test(key));
    const skipped = stale.length - ours.length;

    // 3. Spare every key a live submission or draft still references.
    const referenced =
      ours.length === 0
        ? new Set<string>()
        : await this.referencedKeys(oldestStale!);
    const kept = ours.filter((key) => referenced.has(key)).length;
    const toDelete = ours.filter((key) => !referenced.has(key));

    // 4. Delete the rest (or, on a dry run, report what would go).
    if (this.dryRun) {
      this.log({
        dryRun: true,
        listed,
        kept,
        skipped,
        wouldDelete: toDelete.length,
        deleted: 0,
        failed: 0,
      });
      return { listed, kept, skipped, deleted: 0, failed: 0 };
    }

    let deleted = 0;
    let failed = 0;
    for (let i = 0; i < toDelete.length; i += S3_DELETE_BATCH) {
      const batch = toDelete.slice(i, i + S3_DELETE_BATCH);
      const res = await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: batch.map((Key) => ({ Key })) },
        }),
      );
      deleted += res.Deleted?.length ?? 0;
      failed += res.Errors?.length ?? 0;
    }

    this.log({ dryRun: false, listed, kept, skipped, deleted, failed });
    return { listed, kept, skipped, deleted, failed };
  }

  /**
   * The upload keys referenced by any submission created on/after the oldest
   * stale upload, or by any draft. A file is always uploaded before the row
   * that points to it, so an older submission cannot reference one of these
   * keys — that is what makes the created_at filter safe: it never misses a
   * reference. The drafts table stays small on its own (7-day expiry).
   *
   * NOTE: the created_at filter does NOT keep this to "the last few days". Files
   * on submitted forms are retained indefinitely (out of scope in #3740), so the
   * oldest stale upload can be ~launch date and this loads most submissions'
   * values. Correct and safe, but unbounded as the table grows — #4104 replaces
   * it with a per-batch jsonb lookup backed by a GIN index.
   */
  private async referencedKeys(oldestStale: Date): Promise<Set<string>> {
    const submissions = await this.dataSource
      .getRepository(FormSubmissionEntity)
      .find({
        select: { values: true },
        where: { createdAt: MoreThanOrEqual(oldestStale) },
      });
    const drafts = await this.dataSource
      .getRepository(FormDraftEntity)
      .find({ select: { values: true } });
    return collectReferencedUploadKeys(
      [...submissions, ...drafts].map((row) => row.values),
    );
  }

  // One structured line, counts only — never the keys (they name a citizen's
  // form and file).
  private log(counts: Record<string, unknown>): void {
    this.logger.log(JSON.stringify({ event: "upload_cleanup", ...counts }));
  }
}
