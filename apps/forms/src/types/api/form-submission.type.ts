import z from "zod";

// Only what the client reads (submission-outcome.ts). An idempotent replay
// sends exactly these, never the stored answers or audit trail (#187), so
// requiring any other field here would reject every replay. A new submission
// still sends the whole row; the extra fields are ignored.
export const formSubmissionResponseBodySchema = z.object({
  id: z.string(),
  formId: z.string(),
  status: z.string(),
  // Nullable: payment ("gated") forms return `status: "pending_payment"` with
  // `submittedAt: null` — the submission isn't finalised until the citizen
  // pays. A non-nullable `z.string()` here rejected those responses, making
  // postFormSubmission throw and bouncing the citizen to the generic
  // "Something went wrong" screen instead of the EZ Pay redirect (#919).
  // Non-payment forms still return an ISO timestamp string.
  submittedAt: z.string().nullable(),
  // Human-readable reference shown on the confirmation screen (e.g.
  // "JPP-20260604-130732-9JZRZC"). Optional so an older API deploy that does
  // not yet return this field still passes validation — the client falls back
  // to `id` (the UUID) in that case.
  referenceCode: z.string().optional(),
});

export type FormSubmissionResponseBody = z.infer<
  typeof formSubmissionResponseBodySchema
>;
