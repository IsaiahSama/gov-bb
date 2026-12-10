# 0133 — Uploads are accepted only on an exact GuardDuty clean verdict, read at submit

**Status:** Accepted (restored 2026-11-30, scoped 2026-12-07) for api v1 (`apps/api`). When submissions move to api_v2 (#3233), api_v2 must meet the same rule (ADR 0136). Previously: Deprecated (2026-11-10, #3120), as about `apps/api`; before that no status recorded.

## Context

GuardDuty Malware Protection scans every object in the forms uploads bucket and
writes its verdict as the `GuardDutyMalwareScanStatus` tag, about 2s after the
PUT (median 1.77s, slowest 2.88s for files up to 10MB; #2839). Until #2938/#2939
nothing read that tag. Submit only checked that each key existed, so a caller
could `POST /submissions` with the key of an infected file, and it would be
emailed to a ministry and copied into CaMS.

Reading the tag needs `s3:GetObjectTagging` on the API task role (alpha-infra#747,
confirmed applied in sandbox, staging and prod on #3322). Sandbox has no
`s3:DeleteObject` by design (alpha-infra#208).

## Decision

- **One policy, exact allowlist.** `apps/api/src/files/malware-scan-status.ts`
  maps the tag to a verdict: `clean` only for the byte-exact value
  `NO_THREATS_FOUND`; `infected` for `THREATS_FOUND`; `pending` for no tag; and
  `unscannable` for everything else, including values AWS adds later. This
  mirrors CaMS's `isCleanScanStatus`. An S3 `AccessDenied` on the read also gives
  `unscannable` (fail closed).
- **Submit is the security control and has no switch.** `verifySubmissionFiles`
  reads each file's tag from S3 at submit, and never trusts a verdict from
  confirm-upload or form state. A file that isn't clean gets a field error and
  the submission gets a 422. Turning this off takes a reviewed code change. If
  GuardDuty stops tagging, forms with a required upload are blocked until it is
  back. We accept that rather than send unscanned files.
- **A scan still in progress is waited for, not trusted.** At confirm-upload, and
  for a file still `pending` at submit, the API re-reads every 400ms for up to 4s.
  At submit that is one shared deadline for the whole submission, not 4s per file.
  A file still untagged after that is refused. (#2939 said "no wait" at submit,
  but people and the deploy smokes can submit within the scan time.)
- **The upload-time verdict is UX and is switched.** `UPLOAD_MALWARE_SCAN_ENABLED`
  (default off, turned on per environment by infra) makes confirm-upload return
  `scanStatus` and withhold the preview `url` unless the file is clean. Off, it
  reports `clean` as before.
- **The upload page only adds a clean file, and its gate is UX (#2940).** The
  forms widget adds a file to the form only when confirm-upload says `clean`. A
  response with no `scanStatus` (an API from before this ADR) also counts as
  clean, so rolling the API back doesn't block every upload; submit still fails
  closed. A `pending` file is asked about again every 3s for up to 20s (matching
  CaMS), then shown as "took too long" with Retry, which re-checks without
  uploading again. Continue stays clickable but refuses, through the field's
  validator, while a file is uploading or a refused file is still showing.
- **Refused files are not deleted.** Sandbox can't delete, and the submit check
  already stops them. Expiry is an infra lifecycle concern (#3322).
- **Local development plays GuardDuty.** When `S3_ENDPOINT` is set
  (LocalStack/MinIO) and `NODE_ENV` is not `production`, confirm-upload writes the
  tag from the file name (`eicar` → infected, `unsupported` → unscannable),
  whatever the switch says, so the real check runs locally. The tag comes from a
  citizen-chosen name, so it is triple-guarded against running deployed: the
  deployed image runs with `NODE_ENV=production`, deployed environments don't set
  `S3_ENDPOINT`, and their role has no `s3:PutObjectTagging`.
- **Logs are a contract with infra.** These lines are written through
  `writeBusinessLog` (`log_type: "security_event"`):
  - one JSON line per confirm-upload verdict,
    `{"event":"upload.scan_verdict","verdict":…,"scan_tag":…}` (one per call,
    so a client re-polling a pending file logs once per poll);
  - one per file refused at submit, `{"event":"submit.scan_refused","verdict":…}`,
    so a refusal is visible even with the upload switch off;
  - `{"event":"upload.scan_tag_read_denied"}` at error level.

  None of these lines carries the object key, which embeds the citizen's file
  name. They use `scan_tag` rather than `status`, which Datadog reserves. (Older
  lines in `findUnusableFiles` and `getObjectBytes` still include the key. They
  predate this ADR and are left to a follow-up.)

## Consequences

- Don't put the submit check behind a flag, and don't widen "clean" beyond the
  one exact value.
- Renaming `event` or `verdict`, or changing their values, silently disables the
  infra alarm (alpha-infra#698). Tell infra first.
- Raising `UPLOAD_MAX_SIZE_BYTES` above ~15MB needs the 4s wait revisited, because
  scan time grows with file size.
- The two refusal messages live in `@govtech-bb/form-validation`
  (`file-scan-messages.ts`), so the submit refusal and the upload page show the
  same text. Content design owns the wording (#2940).
- **Overwrites are refused, so the point-in-time check holds (#3332).** The
  presigned PUT URL stays valid for `UPLOAD_PRESIGN_TTL_SECONDS` (15 min), and
  the email processor downloads the object's *current* bytes later. Without a
  guard, a caller could overwrite a file after submit passed it. The API signs
  `If-None-Match: *` into the presigned PUT and the forms client sends it
  (#3421), so S3 refuses any PUT to a key that already has an object (412). A
  PUT without the header fails the signature (403). This was chosen over
  pinning the version checked at submit, which would change the stored file
  value, the email processor and the signed links.
