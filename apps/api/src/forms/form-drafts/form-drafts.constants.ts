// The number of days of inactivity after which a draft is deleted. In its own
// file so the out-of-process upload-cleanup job (#3740) can derive its minimum
// upload age from the same constant without importing the drafts service — and
// with it FormDefinitionsService, @nestjs/schedule and the draft repository —
// into the job's deliberately minimal context.
export const DRAFT_EXPIRY_DAYS = 7;
