import { SubmissionsModule } from "./submissions.module";
import { SUBMISSION_PROCESSORS } from "./processors/submission-processor.interface";
import { CamsProcessor } from "./processors/cams.processor";

it("registers CamsProcessor as a submission processor (#77)", () => {
  const providers: any[] = Reflect.getMetadata("providers", SubmissionsModule);
  const entry = providers.find((p) => p?.provide === SUBMISSION_PROCESSORS);
  // Each injected class stands in for its instance.
  expect(entry.useFactory(...entry.inject)).toContain(CamsProcessor);
  expect(providers).toContain(CamsProcessor);
});
