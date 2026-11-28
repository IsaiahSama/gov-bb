import { permitWordingContract as permit } from "./permit-wording-contract";
import { test, expect } from "./helpers/api-mock";
import { FormPage } from "./helpers/form-page";

for (const finalChoice of ["No", "Yes"] as const) {
  test(`restaurant permit keeps the entered name when the final event answer is ${finalChoice}`, async ({
    page,
  }) => {
    await page.route(`**/form-definitions/${permit.formId}`, (route) =>
      route.fulfill({
        json: { status: "success", data: permit },
      }),
    );
    const form = new FormPage(page);
    await page.goto(`/forms/${permit.formId}`);

    const nameInput = page.locator("#event-details_event-name");
    async function chooseEventAnswer(choice: "Yes" | "No") {
      await page.getByRole("radio", { name: choice, exact: true }).check();
      await form.clickContinue();
      const noun = choice === "Yes" ? "event" : "location";
      await expect(
        page.getByRole("heading", { name: `About the ${noun}`, level: 1 }),
      ).toBeVisible();
      await expect(nameInput).toHaveAccessibleName(`Name of ${noun}`);
    }

    const name = "Market Hall";
    await chooseEventAnswer("Yes");
    await nameInput.fill(name);
    await form.clickPrevious();
    await chooseEventAnswer("No");
    await expect(nameInput).toHaveValue(name);
    if (finalChoice === "Yes") {
      await form.clickPrevious();
      await chooseEventAnswer("Yes");
      await expect(nameInput).toHaveValue(name);
    }

    await form.clickContinue();
    await form.waitForStep("check-your-answers");
    const noun = finalChoice === "Yes" ? "event" : "location";
    const details = page.locator("section").filter({
      has: page.getByRole("heading", {
        name: `About the ${noun}`,
        level: 2,
        exact: true,
      }),
    });
    await expect(details.getByRole("term")).toHaveText([`Name of ${noun}`]);
    await expect(details.getByRole("definition")).toHaveText([name]);

    const submission = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname.endsWith("/submissions"),
    );
    await form.clickSubmit();
    const response = await submission;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toEqual({
      formId: permit.formId,
      values: {
        "event-organiser": { "is-for-event": finalChoice.toLowerCase() },
        "event-details": { "event-name": name },
      },
    });
  });
}
