import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
  GetObjectCommand,
  GetObjectTaggingCommand,
  HeadObjectCommand,
  PutObjectCommand,
  PutObjectTaggingCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createHash, randomBytes } from "node:crypto";
import {
  v2,
  type Primitive,
  type ServiceContract,
  type ValidationConfig,
} from "@govtech-bb/form-types";
import type { PlacedForm, PlacedPage } from "@govtech-bb/form-runtime";
import {
  fileTypesRunner,
  UNVERIFIED_CONTENT_TYPE,
} from "@govtech-bb/form-validation";
import { FormDefinitionsService } from "../forms/form-definitions/form-definitions.service";
import { isValidSecretToken } from "../common/secret-token";
import { AppError } from "../common/errors";
import { writeBusinessLog } from "../common/business-log";
import {
  localScanStatusForFileName,
  MALWARE_SCAN_TAG,
  scanRefusalMessage,
  scanVerdictFromTag,
  type ScanVerdict,
} from "./malware-scan-status";
import {
  buildSubmissionKey,
  parseSubmissionKey,
  questionKeyPrefix,
  SUBMISSION_KEY_PATTERN,
} from "./submission-key";
import type {
  SubmissionValues,
  ValidationErrorBundle,
} from "../forms/submissions/submissions.types";
import type {
  ConfirmUploadDto,
  FileAttachmentDto,
  PresignUploadDto,
  PresignUploadResponseDto,
} from "./dto";

/** What an upload must pass: every fileTypes rule, and the size limit. */
interface UploadRules {
  fileTypes: ValidationConfig[];
  maxSize: number;
}

/** A durable uploaded-file reference collected from submitted values. */
export interface SubmissionFileEntry {
  key: string;
  name: string;
  size: number;
  type: string;
}

/** What `getScanVerdict` found: our verdict, and the raw tag it came from. */
export interface ScanResult {
  verdict: ScanVerdict;
  /** GuardDuty's tag value; undefined when absent or unreadable. */
  tag: string | undefined;
}

/** How often confirm-upload re-reads the scan tag while it waits. */
const SCAN_POLL_INTERVAL_MS = 400;

/**
 * How long to wait for GuardDuty, at confirm-upload and for a file still
 * unscanned at submit. The slowest scan measured for files up to the 10MB
 * default was 2.88s (#2839, 22 Oct 2026), and scan time grows with size:
 * revisit this if UPLOAD_MAX_SIZE_BYTES goes above ~15MB.
 */
const SCAN_WAIT_MS = 4000;

/**
 * The object metadata that holds the hash of the token presign hands out, so
 * confirm can tell the caller who presigned a key from one who only knows it
 * (#194). Only the hash is stored: the presigned URL carries it in its query.
 */
export const CONFIRM_TOKEN_META = "confirm-token-sha256";

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** v2's `maxFileSize` is in MB of 1,048,576 bytes (form-types v2 validation). */
const MB = 1_048_576;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** S3 throttling, which callers re-raise so the request backs off. */
function isThrottle(name: string | undefined): boolean {
  return !!name && /Throttl|SlowDown|Limit/i.test(name);
}

/**
 * A HeadObject failure that means the object genuinely isn't there — as opposed
 * to a transient or permission error where the object may still exist. S3
 * returns `NotFound` (HTTP 404) for a missing key; `NoSuchKey` is matched
 * defensively.
 */
function isGenuineMiss(err: unknown): boolean {
  const e = err as {
    name?: string;
    $metadata?: { httpStatusCode?: number };
  } | null;
  return (
    e?.name === "NotFound" ||
    e?.name === "NoSuchKey" ||
    e?.$metadata?.httpStatusCode === 404
  );
}

@Injectable()
export class FilesService {
  private readonly s3: S3Client;
  private readonly bucket: string;
  private readonly globalMaxSize: number;
  private readonly presignTtl: number;
  private readonly readTtl: number;
  private readonly endpoint: string | undefined;
  private readonly malwareScanEnabled: boolean;
  private readonly logger = new Logger(FilesService.name);

  constructor(
    private readonly config: ConfigService,
    private readonly formDefs: FormDefinitionsService,
  ) {
    const region = this.config.get<string>("upload.region")!;
    const endpoint = this.config.get<string | undefined>("upload.endpoint");
    const forcePathStyle = this.config.get<boolean>("upload.forcePathStyle");
    // Static creds only when talking to a custom endpoint (LocalStack/dev).
    // Production leaves credentials unset so the SDK uses the IAM role.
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
    this.globalMaxSize = this.config.get<number>("upload.maxSizeBytes")!;
    this.presignTtl = this.config.get<number>("upload.presignTtlSeconds")!;
    this.readTtl = this.config.get<number>("upload.readUrlTtlSeconds")!;
    this.endpoint = endpoint;
    this.malwareScanEnabled = !!this.config.get<boolean>(
      "upload.malwareScanEnabled",
    );
  }

  async presignUpload(
    dto: PresignUploadDto,
    previewToken?: string,
    // A valid shared `preview` cookie grants the visibility bypass on its own
    // (#2116) — the browser drops the URL token but still sends the cookie.
    previewCookieBypass = false,
  ): Promise<PresignUploadResponseDto> {
    this.assertConfigured();
    const rules = await this.resolveFileField(
      dto.formId,
      dto.stepId,
      dto.fieldId,
      this.isValidRecipeToken(previewToken) || previewCookieBypass,
    );

    this.assertContentTypeAllowed(
      rules.fileTypes,
      dto.contentType,
      dto.fileName,
    );
    const maxSize = rules.maxSize;
    if (dto.size > maxSize) {
      throw new BadRequestException(`File exceeds max size (${maxSize} bytes)`);
    }

    const key = buildSubmissionKey(
      dto.formId,
      dto.stepId,
      dto.fieldId,
      dto.fileName,
    );
    // Only this response carries the token; the object keeps its hash. The
    // presigner signs the metadata into the URL's query, so the client sends
    // nothing extra and can't change it.
    const confirmToken = randomBytes(32).toString("base64url");
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: dto.contentType,
      ContentLength: dto.size,
      Metadata: { [CONFIRM_TOKEN_META]: sha256(confirmToken) },
      // Write only if nothing is at the key yet, so the URL can't replace a
      // file after the submit-time scan passed it (#3332). The forms client
      // has sent this header since #3421; signing it makes S3 enforce it.
      IfNoneMatch: "*",
    });
    const uploadUrl = await getSignedUrl(this.s3, command, {
      expiresIn: this.presignTtl,
    });

    return {
      uploadUrl,
      key,
      confirmToken,
      expiresIn: this.presignTtl,
      maxSize,
    };
  }

  async confirmUpload(
    dto: ConfirmUploadDto,
    previewToken?: string,
    // See presignUpload — the shared `preview` cookie grants the bypass (#2116).
    previewCookieBypass = false,
  ): Promise<FileAttachmentDto> {
    this.assertConfigured();
    // Bind confirm to presign (#284): the key embeds the (formId, stepId,
    // fieldId) it was presigned under. Reject when the client confirms under a
    // different field than the key was issued for — otherwise a caller could
    // presign a lenient field and confirm under a stricter one to dodge its
    // content-type/size policy. A caller can only HeadObject-confirm a key they
    // actually presigned, so the embedded tuple is authoritative. Legacy
    // tuple-less keys (in flight across deploy) skip the check and fall back to
    // the prior client-supplied behaviour.
    const keyTuple = parseSubmissionKey(dto.key);
    if (
      keyTuple &&
      (keyTuple.formId !== dto.formId ||
        keyTuple.stepId !== dto.stepId ||
        keyTuple.fieldId !== dto.fieldId)
    ) {
      throw new BadRequestException(
        "Upload key does not match the confirmed field",
      );
    }
    const rules = await this.resolveFileField(
      dto.formId,
      dto.stepId,
      dto.fieldId,
      this.isValidRecipeToken(previewToken) || previewCookieBypass,
    );

    let head;
    try {
      head = await this.s3.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: dto.key }),
      );
    } catch {
      throw new NotFoundException("Upload not found");
    }
    // Knowing a key is not enough to confirm it and get a read URL (#194):
    // the caller must hold the token presign gave out for it. Refused like a
    // miss, so the reply doesn't say whether the key exists.
    if (head.Metadata?.[CONFIRM_TOKEN_META] !== sha256(dto.confirmToken)) {
      throw new NotFoundException("Upload not found");
    }

    const name = this.extractOriginalName(dto.key);
    const size = head.ContentLength ?? 0;
    const type = head.ContentType ?? "application/octet-stream";

    // S3 echoes the PUT's Content-Type/Length headers without enforcing or
    // sniffing — re-check against the field's policy here.
    const maxSize = rules.maxSize;
    if (size > maxSize) {
      throw new BadRequestException(
        `Uploaded file exceeds max size (${maxSize} bytes)`,
      );
    }
    this.assertContentTypeAllowed(rules.fileTypes, type, name);

    const scanStatus = await this.uploadScanVerdict(dto.key, name);
    // No preview link to a file we haven't cleared.
    const url =
      scanStatus === "clean" ? await this.getSignedReadUrl(dto.key) : undefined;
    return { key: dto.key, url, name, size, type, scanStatus };
  }

  /**
   * The verdict confirm-upload reports (#2938). With the switch off it
   * reports `clean` without reading the tag, as before; the submit-time check
   * still reads it. A refused file is left in the bucket, not deleted:
   * sandbox has no s3:DeleteObject by design, and the submit check stops it.
   */
  private async uploadScanVerdict(
    key: string,
    fileName: string,
  ): Promise<ScanVerdict> {
    // LocalStack/MinIO have no GuardDuty, so play its part, whatever the
    // switch says, or the submit check would refuse every local file. The tag
    // comes from a citizen-chosen file name, so this must never run deployed:
    // NODE_ENV=production (the API image's runtime stage) disables it even if
    // a deployment sets S3_ENDPOINT (e.g. a VPC endpoint) and the role could
    // write tags. Deployed roles hold no s3:PutObjectTagging besides.
    if (this.endpoint && this.config.get<string>("NODE_ENV") !== "production") {
      await this.s3.send(
        new PutObjectTaggingCommand({
          Bucket: this.bucket,
          Key: key,
          Tagging: {
            TagSet: [
              {
                Key: MALWARE_SCAN_TAG,
                Value: localScanStatusForFileName(fileName),
              },
            ],
          },
        }),
      );
    }
    if (!this.malwareScanEnabled) return "clean";

    const { verdict, tag } = await this.getScanVerdict(key, {
      waitMs: SCAN_WAIT_MS,
    });
    writeBusinessLog("security_event", {
      level: "info",
      event: "upload.scan_verdict",
      verdict,
      scan_tag: tag ?? "ABSENT",
    });
    return verdict;
  }

  /**
   * The files submit can't use: no object at the key, or one presign gave a
   * different token for (#205). Knowing a key is not enough to attach it, and
   * a wrong token reads like a miss, so the reply doesn't say the key exists.
   */
  async findUnusableFiles<T extends { key: string; confirmToken: string }>(
    files: T[],
  ): Promise<Set<T>> {
    this.assertConfigured();
    const unusable = new Set<T>();
    // Cap concurrency to avoid saturating S3 and turning throttling into
    // false "missing" errors. Throttle errors are re-raised, not swallowed.
    const CONCURRENCY = 10;
    for (let i = 0; i < files.length; i += CONCURRENCY) {
      const batch = files.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (file) => {
          let head;
          try {
            head = await this.s3.send(
              new HeadObjectCommand({ Bucket: this.bucket, Key: file.key }),
            );
          } catch (err: unknown) {
            const name = (err as { name?: string } | null)?.name;
            // Throttle → re-raise so the batch backs off (unchanged).
            if (isThrottle(name)) throw err;
            // A genuine miss (object absent) stays a "missing" result so the
            // citizen still sees the field-level "Uploaded file not found".
            if (isGenuineMiss(err)) {
              unusable.add(file);
              return;
            }
            // Anything else is a transient/unexpected S3 failure — the object
            // may well exist. Fail loud with the real cause logged, rather than
            // mislabelling a present file as missing (#1989).
            this.logger.error(
              `HeadObject failed for ${file.key}: ${name ?? "unknown error"}`,
            );
            throw AppError.internal("Could not verify uploaded files");
          }
          if (head.Metadata?.[CONFIRM_TOKEN_META] !== sha256(file.confirmToken))
            unusable.add(file);
        }),
      );
    }
    return unusable;
  }

  /**
   * Reads GuardDuty's verdict for an uploaded object, re-reading every 400ms
   * until it is terminal or `waitMs` runs out (then `pending`). `waitMs: 0`
   * reads once.
   *
   * Fails closed: an S3 `AccessDenied` (the task role lacks
   * s3:GetObjectTagging) reads as `unscannable`, never as clean, and logs
   * the error line infra alarms on. That is distinct from GuardDuty writing
   * the tag VALUE `ACCESS_DENIED`, which `scanVerdictFromTag` handles.
   * Throttling is re-raised; any other S3 error fails the request.
   */
  async getScanVerdict(
    key: string,
    { waitMs }: { waitMs: number },
  ): Promise<ScanResult> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const result = await this.readScanTag(key);
      const remaining = deadline - Date.now();
      if (result.verdict !== "pending" || remaining <= 0) return result;
      await sleep(Math.min(SCAN_POLL_INTERVAL_MS, remaining));
    }
  }

  private async readScanTag(key: string): Promise<ScanResult> {
    try {
      const res = await this.s3.send(
        new GetObjectTaggingCommand({ Bucket: this.bucket, Key: key }),
      );
      const tag = res.TagSet?.find((t) => t.Key === MALWARE_SCAN_TAG)?.Value;
      return { verdict: scanVerdictFromTag(tag), tag };
    } catch (err: unknown) {
      const name = (err as { name?: string } | null)?.name;
      if (isThrottle(name)) throw err;
      // Never log the key: it embeds the citizen's file name.
      if (name === "AccessDenied") {
        writeBusinessLog("security_event", {
          level: "error",
          event: "upload.scan_tag_read_denied",
        });
        return { verdict: "unscannable", tag: undefined };
      }
      this.logger.error(`GetObjectTagging failed: ${name ?? "unknown error"}`);
      throw AppError.internal("Could not check uploaded file");
    }
  }

  /**
   * Walks every form contract once to find the file-typed field ids per step.
   * The pipeline passes this map to both `verifySubmissionFiles` (S3 existence
   * and token check) and `normalizeForStorage` (URL and token stripping) — one
   * walk, one source of truth.
   */
  static collectFileFieldsByStep(
    contract: ServiceContract,
  ): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const step of contract.steps) {
      const ids = step.elements
        .filter((e) => "htmlType" in e && e.htmlType === "file")
        .map((e) => (e as { fieldId: string }).fieldId);
      if (ids.length > 0) out.set(step.stepId, new Set(ids));
    }
    return out;
  }

  /**
   * `collectFileFieldsByStep` for a v2 definition: each page's key → its
   * file questions' keys (#63), as v2 answers are grouped (#7).
   */
  static collectFileFieldsByPage(
    definition: PlacedForm,
  ): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const page of definition.steps) {
      const keys = page.elements.flatMap((e) =>
        e.type === "question" && e.kind === "file" ? [v2.effectiveKey(e)] : [],
      );
      if (keys.length > 0) out.set(v2.effectiveKey(page), new Set(keys));
    }
    return out;
  }

  /**
   * The single walk over `fileFieldsByStep × values` — one row per item in a
   * file field's array, across repeatable-step instances. Keyless items
   * (incomplete uploads) are yielded too; each consumer applies its own key
   * policy (`collectFileEntries` skips them, `verifySubmissionFiles` reports
   * them).
   */
  private static *walkFileItems(
    fileFieldsByStep: Map<string, Set<string>>,
    values: SubmissionValues,
  ): Generator<{
    stepId: string;
    instanceIndex: number;
    fieldId: string;
    isRepeatable: boolean;
    item: Record<string, unknown>;
  }> {
    for (const [stepId, fieldIds] of fileFieldsByStep) {
      const stepVal = values[stepId];
      if (stepVal === undefined) continue;
      const isRepeatable = Array.isArray(stepVal);
      const instances = isRepeatable ? stepVal : [stepVal];
      for (const [instanceIndex, inst] of instances.entries()) {
        for (const fieldId of fieldIds) {
          const arr = inst[fieldId];
          if (!Array.isArray(arr)) continue;
          for (const item of arr as Array<Record<string, unknown>>) {
            yield { stepId, instanceIndex, fieldId, isRepeatable, item };
          }
        }
      }
    }
  }

  /**
   * Collects every uploaded-file entry from submitted values for the
   * file-typed fields in `fileFieldsByStep` (see `collectFileFieldsByStep`).
   * Entries without a durable `key` (incomplete uploads) are skipped.
   */
  static collectFileEntries(
    fileFieldsByStep: Map<string, Set<string>>,
    values: SubmissionValues,
  ): SubmissionFileEntry[] {
    const entries: SubmissionFileEntry[] = [];
    for (const { item } of FilesService.walkFileItems(
      fileFieldsByStep,
      values,
    )) {
      if (typeof item?.key !== "string" || item.key.length === 0) continue;
      entries.push({
        key: item.key,
        name:
          typeof item.name === "string" && item.name.length > 0
            ? item.name
            : (item.key.split("/").pop() ?? item.key),
        size: typeof item.size === "number" ? item.size : 0,
        type:
          typeof item.type === "string" && item.type.length > 0
            ? item.type
            : "application/octet-stream",
      });
    }
    return entries;
  }

  /** Downloads an uploaded object's bytes (e.g. to attach to an email). */
  async getObjectBytes(key: string): Promise<Buffer> {
    this.assertConfigured();
    const res = await this.s3.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key }),
    );
    if (!res.Body) {
      throw new NotFoundException(`Uploaded object has no body: ${key}`);
    }
    return Buffer.from(await res.Body.transformToByteArray());
  }

  async verifySubmissionFiles(
    formId: string,
    fileFieldsByStep: Map<string, Set<string>>,
    values: SubmissionValues,
  ): Promise<ValidationErrorBundle> {
    if (fileFieldsByStep.size === 0) return {};

    interface Location {
      stepId: string;
      instanceIndex: number;
      fieldId: string;
      isRepeatable: boolean;
    }
    const locations: Array<{
      key: string;
      confirmToken: string;
      loc: Location;
    }> = [];
    // No key, one presign never issued for this question (#183), or no
    // confirm token (#205). Refused without asking S3, with the missing-file
    // message, so the reply never says whether that key exists.
    const unusable: Location[] = [];

    for (const { item, ...loc } of FilesService.walkFileItems(
      fileFieldsByStep,
      values,
    )) {
      const prefix = questionKeyPrefix(formId, loc.stepId, loc.fieldId);
      // The pattern refuses `..`, `//` and `%2e` segments under the prefix
      // without asking S3 (#194).
      if (
        typeof item?.key === "string" &&
        item.key.startsWith(prefix) &&
        SUBMISSION_KEY_PATTERN.test(item.key) &&
        typeof item.confirmToken === "string"
      ) {
        locations.push({ key: item.key, confirmToken: item.confirmToken, loc });
      } else {
        unusable.push(loc);
      }
    }

    if (locations.length === 0 && unusable.length === 0) return {};

    const unusableFiles =
      locations.length > 0
        ? await this.findUnusableFiles(locations)
        : new Set<(typeof locations)[number]>();
    const present = locations.filter((l) => !unusableFiles.has(l));
    // The security control for #2939: every file must be tagged clean by
    // GuardDuty, read from S3 now, never trusted from confirm-upload or form
    // state. Deliberately not behind UPLOAD_MALWARE_SCAN_ENABLED.
    const verdicts = await this.scanVerdictsFor(present.map((l) => l.key));
    // One line per refused file (never the key), so a refusal shows up even
    // where the upload-time verdict is switched off or was skipped by a
    // caller posting keys directly.
    for (const verdict of verdicts.values()) {
      if (verdict === "clean") continue;
      writeBusinessLog("security_event", {
        level: "warn",
        event: "submit.scan_refused",
        verdict,
      });
    }

    const errors: Array<{ loc: Location; message: string }> = [
      ...locations
        .filter((l) => unusableFiles.has(l))
        .map((l) => ({ loc: l.loc, message: "Uploaded file not found" })),
      ...unusable.map((loc) => ({ loc, message: "Uploaded file not found" })),
      ...present.flatMap((l) => {
        const message = scanRefusalMessage(verdicts.get(l.key)!);
        return message ? [{ loc: l.loc, message }] : [];
      }),
    ];
    if (errors.length === 0) return {};

    // Pad `{}` for clean instances based on the max index seen across all
    // locations, matching foldErrors' bundle shape for repeatable steps.
    const maxIndexByStep = new Map<string, number>();
    const allLocs: Location[] = [...locations.map((l) => l.loc), ...unusable];
    for (const loc of allLocs) {
      if (!loc.isRepeatable) continue;
      const prev = maxIndexByStep.get(loc.stepId) ?? -1;
      if (loc.instanceIndex > prev)
        maxIndexByStep.set(loc.stepId, loc.instanceIndex);
    }

    const bundle: ValidationErrorBundle = {};
    const pushErr = (loc: Location, message: string) => {
      if (loc.isRepeatable) {
        const slot = (bundle[loc.stepId] ??= { instances: [] }) as {
          instances: Array<Record<string, string[]>>;
        };
        const targetLen = (maxIndexByStep.get(loc.stepId) ?? 0) + 1;
        while (slot.instances.length < targetLen) slot.instances.push({});
        const inst = slot.instances[loc.instanceIndex]!;
        (inst[loc.fieldId] ??= []).push(message);
      } else {
        const slot = (bundle[loc.stepId] ??= {}) as Record<string, string[]>;
        (slot[loc.fieldId] ??= []).push(message);
      }
    };
    for (const { loc, message } of errors) pushErr(loc, message);
    return bundle;
  }

  /**
   * The scan verdict for each key, read with the same concurrency cap as
   * findUnusableFiles. A file uploaded seconds before submit may not be scanned
   * yet, so keys still `pending` are re-read until ONE shared deadline for
   * the whole submission (not one per key or per batch), keeping a GuardDuty
   * outage to a ~4s delay however many files there are.
   */
  private async scanVerdictsFor(
    keys: string[],
  ): Promise<Map<string, ScanVerdict>> {
    const verdicts = new Map<string, ScanVerdict>();
    const deadline = Date.now() + SCAN_WAIT_MS;
    let toRead = [...new Set(keys)];
    for (;;) {
      const CONCURRENCY = 10;
      for (let i = 0; i < toRead.length; i += CONCURRENCY) {
        await Promise.all(
          toRead.slice(i, i + CONCURRENCY).map(async (key) => {
            const { verdict } = await this.getScanVerdict(key, { waitMs: 0 });
            verdicts.set(key, verdict);
          }),
        );
      }
      toRead = toRead.filter((key) => verdicts.get(key) === "pending");
      const remaining = deadline - Date.now();
      if (toRead.length === 0 || remaining <= 0) return verdicts;
      await sleep(Math.min(SCAN_POLL_INTERVAL_MS, remaining));
    }
  }

  async getSignedReadUrl(key: string, ttlSeconds?: number): Promise<string> {
    const command = new GetObjectCommand({ Bucket: this.bucket, Key: key });
    return getSignedUrl(this.s3, command, {
      expiresIn: ttlSeconds ?? this.readTtl,
    });
  }

  private assertConfigured(): void {
    if (!this.bucket) {
      throw new BadRequestException("Uploads not configured");
    }
  }

  /**
   * Mirrors the form-GET path (#1682): both the `X-Recipe-Preview` and
   * `X-Recipe-Draft` tokens validate against the same `RECIPE_PREVIEW_TOKEN`. A
   * missing or invalid token leaves behaviour exactly as before (published
   * recipes only, visibility gate enforced).
   */
  private isValidRecipeToken(token?: string): boolean {
    return isValidSecretToken(
      this.config.get<string>("RECIPE_PREVIEW_TOKEN", ""),
      token,
    );
  }

  private async resolveFileField(
    formId: string,
    stepId: string,
    fieldId: string,
    // Mirror the form-GET path so the file-field config matches the recipe
    // the citizen/reviewer loaded: bypassVisibility serves a non-public
    // published recipe (#1682).
    bypassVisibility = false,
  ): Promise<UploadRules> {
    // A v2 form, which findByFormId 404s (#63).
    const v2Form = await this.formDefs.findV2ByFormId({
      formId,
      bypassVisibility,
    });
    if (v2Form)
      return this.findFileQuestion(v2Form.definition, stepId, fieldId);

    let contract;
    try {
      contract = await this.formDefs.findByFormId({
        formId,
        bypassVisibility,
      });
    } catch {
      throw new BadRequestException(`Form not found: ${formId}`);
    }
    const step = contract.steps.find((s) => s.stepId === stepId);
    if (!step) {
      throw new BadRequestException(`Unknown step: ${stepId}`);
    }
    const field = step.elements.find(
      (e): e is Primitive => "fieldId" in e && e.fieldId === fieldId,
    );
    if (!field) {
      throw new BadRequestException(`Unknown file field: ${stepId}.${fieldId}`);
    }
    if (field.htmlType !== "file") {
      throw new BadRequestException(
        `Field is not a file field: ${stepId}.${fieldId}`,
      );
    }
    const rule = field.validations?.fileTypes;
    return {
      fileTypes: rule ? [rule] : [],
      maxSize: this.resolveMaxSize(field),
    };
  }

  /**
   * A v2 form's file question (#63). The wire format is v1's: `stepId` and
   * `fieldId` carry the page key and question key, as the answers do, never
   * their ids (#7, B7). So a repeating page's question resolves the same way,
   * and the upload key keeps today's layout. As in v2's own validation, a
   * file must pass every `fileTypes` rule and the smallest `maxFileSize`.
   */
  private findFileQuestion(
    definition: PlacedForm,
    pageKey: string,
    questionKey: string,
  ): UploadRules {
    const page = definition.steps.find((p) => v2.effectiveKey(p) === pageKey);
    if (!page) {
      throw new BadRequestException(`Unknown step: ${pageKey}`);
    }
    // Placed, so no component ref is left: each is a question.
    const elements: PlacedPage["elements"][number][] = page.elements;
    const question = elements.find(
      (e): e is v2.Question =>
        e.type === "question" && v2.effectiveKey(e) === questionKey,
    );
    if (!question) {
      throw new BadRequestException(
        `Unknown file field: ${pageKey}.${questionKey}`,
      );
    }
    if (question.kind !== "file") {
      throw new BadRequestException(
        `Field is not a file field: ${pageKey}.${questionKey}`,
      );
    }
    const fileTypes: ValidationConfig[] = [];
    let maxSize = Infinity;
    for (const rule of question.validation ?? []) {
      if (rule.type === "fileTypes")
        fileTypes.push({
          value: rule.value,
          // A rich-text message falls back to the runner's own.
          error: typeof rule.message === "string" ? rule.message : undefined,
        });
      if (rule.type === "maxFileSize")
        maxSize = Math.min(maxSize, rule.value * MB);
    }
    return {
      fileTypes,
      maxSize: maxSize === Infinity ? this.globalMaxSize : maxSize,
    };
  }

  private assertContentTypeAllowed(
    rules: ValidationConfig[],
    contentType: string,
    fileName: string,
  ): void {
    const lists = rules.filter(
      (rule) => Array.isArray(rule.value) && rule.value.length > 0,
    );

    // `application/octet-stream` is what the client sends when the browser
    // could not type the file at all (an extensionless scan, an unrecognised
    // document) — "unknown binary", not a claim about content.
    const unverified = contentType.toLowerCase() === UNVERIFIED_CONTENT_TYPE;

    if (lists.length === 0) {
      // Fail closed. With no allowlist there is nothing to check an unverified
      // file against, so accepting it would mean storing something we cannot
      // identify by type OR extension. A field that genuinely wants to take
      // anything should say so by listing the types it accepts.
      if (unverified) {
        throw new BadRequestException(
          "The file type could not be identified. Rename the file so it has " +
            "its correct extension (for example .pdf or .jpg) and try again.",
        );
      }
      return;
    }

    // Delegate to the shared runner rather than re-implementing the match:
    // it normalises MIME / dotted / dotless allowlist entries to a bare
    // extension, so `image/png` accepts `scan.png`. The local re-implementation
    // this replaces matched only verbatim, which meant an untyped file the
    // client validated as fine was still refused here.
    // contentType is client-supplied (S3 does not sniff bytes), so this stays
    // policy enforcement, not malware defence.
    for (const rule of lists) {
      const error = fileTypesRunner(
        [{ name: fileName, size: 0, type: contentType }],
        rule,
      );
      if (error) throw new BadRequestException(error);
    }
  }

  private resolveMaxSize(field: Primitive): number {
    const fromValidation = field.validations?.itemMaxSize?.value as
      | number
      | undefined;
    return typeof fromValidation === "number" && fromValidation > 0
      ? fromValidation
      : this.globalMaxSize;
  }

  private extractOriginalName(key: string): string {
    const last = key.split("/").pop() ?? key;
    return last.replace(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-/,
      "",
    );
  }
}
