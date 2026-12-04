/**
 * submit-helper.spec.ts
 *
 * Tests the smoke suite's submit helper (`submitAndConfirm` in helpers/smoke.ts)
 * against the mocked API (#2423, #3861). Like upload-helpers.spec.ts for the
 * upload helpers, this pins the failure message the helper raises when
 * POST /submissions is not 2xx — the message must name the status AND the API's
 * reason body, so a staging 400 (e.g. "Bad submission payload") is diagnosable
 * from the trace and not just a bare status. It also pins the empty-body case:
 * no body leaves the message bare, with no dangling "`: `" suffix.
 *
 * Routes registered in a test take precedence over the api-mock fixture's.
 */
import { test, expect } from "./helpers/api-mock";
import { FormPage } from "./helpers/form-page";
import { submitAndConfirm } from "./helpers/smoke";
import { TEST_PNG, TEST_PNG_2, TEST_PNG_3 } from "./helpers/test-data";

/** Walk the master form from step 1 to the declaration step, ready to submit. */
async function walkToDeclaration(form: FormPage): Promise<void> {
  await form.goto();
  await form.fillStep1();
  await form.clickContinue();
  await form.waitForStep("step-2-contact-information");
  await form.fillStep2();
  await form.clickContinue();
  await form.waitForStep("random-step");
  await form.clickContinue();
  await form.waitForStep("step-3-address-employment");
  await form.fillStep3();
  await form.clickContinue();
  await form.waitForStep("step-4-documents-uploads");
  await form.fillStep4(TEST_PNG, [TEST_PNG_2, TEST_PNG_3]);
  await form.clickContinue();
  await form.waitForStep("step-5-financial-information");
  await form.fillStep5Source();
  await form.clickContinue();
  await form.waitForStep("step-5-financial-information~1");
  await form.fillStep5Repeat("step-5-financial-information~1", {
    addAnotherAnswer: "No",
  });
  await form.clickContinue();
  await form.waitForStep("check-your-answers");
  await form.clickContinue();
  await form.waitForStep("declaration");
}

test.describe("submitAndConfirm names a failed /submissions cause (#3861)", () => {
  test("names the status and the API's reason body on a 400", async ({
    page,
  }) => {
    await walkToDeclaration(new FormPage(page));
    await page.route("**/submissions", (route) =>
      route.fulfill({
        status: 400,
        json: {
          message: "Bad submission payload",
          errors: [{ reason: "unknown_field" }],
        },
      }),
    );

    await expect(
      submitAndConfirm(page, { heading: /submitted/i }),
    ).rejects.toThrow(
      /POST \/submissions failed with 400: .*Bad submission payload/s,
    );
  });

  test("leaves the message bare when the error has no body", async ({
    page,
  }) => {
    await walkToDeclaration(new FormPage(page));
    await page.route("**/submissions", (route) =>
      route.fulfill({ status: 400, body: "" }),
    );

    // Empty body ⇒ bare message: "400" is not followed by a ": <body>" suffix.
    // (Anchoring with `$` would miss — expect() appends its own diff after the
    // message — so assert the absence of the colon suffix instead.)
    await expect(
      submitAndConfirm(page, { heading: /submitted/i }),
    ).rejects.toThrow(/POST \/submissions failed with 400(?!:)/);
  });
});
