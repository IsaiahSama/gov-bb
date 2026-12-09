import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { chromium } from "./playwright.mjs";
import { authenticatedContext, servicesFixture } from "./auth-fixture.mjs";
import { fixturePage, installPageApi } from "./page-api-fixture.mjs";

// The reference is the normal published route, never the retired preview route.
const origin = process.argv[2] ?? "http://127.0.0.1:3040";

const editorOrigin = process.argv[3] ?? "http://127.0.0.1:3060";

const path = "/work-employment/apply-to-be-a-project-protege-mentor";

const estate = JSON.parse(
  await readFile(new URL("../../../api_v2/src/seed-data/estate.json", import.meta.url), "utf8"),
);

const imported = estate.pages.find((page) => page.url === path);

const browser = await chromium.launch();

const directory = process.env.PREVIEW_SCREENSHOTS ?? "/tmp/govbb-site-preview";

await mkdir(directory, { recursive: true });

const measure = (page, scope = "body") =>
  page.evaluate((scope) => {
    const selectors = [
      "header",
      "h1",
      ".govbb-prose",
      ".govbb-prose h2",
      ".govbb-prose p",
      "footer",
    ];

    return selectors.map((selector) => {
      const element = document.querySelector(`${scope} ${selector}`);

      if (!element) throw new Error(`Missing public-page element: ${selector}`);
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);

      return {
        selector,
        x: Math.round(rect.x * 100) / 100,
        width: Math.round(rect.width * 100) / 100,
        fontFamily: style.fontFamily,
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        fontWeight: style.fontWeight,
        color: style.color,
      };
    });
  }, scope);

try {
  for (const width of [390, 800, 1000, 1440]) {
    const context = await authenticatedContext(browser, {
      viewport: { width, height: 1000 },
      reducedMotion: "reduce",
    });

    const reference = await context.newPage();
    await reference.goto(`${origin}${path}`);
    await reference.locator(".govbb-prose").waitFor();
    await reference.evaluate(() => document.fonts.ready);
    const expected = await measure(reference);

    const breadcrumbs = await reference.locator(".govbb-breadcrumbs a").evaluateAll((links) =>
      links.map((link) => ({
        label: link.textContent.trim(),
        href: new URL(link.href).pathname,
      })),
    );

    assert.ok(breadcrumbs.length, "normal page supplies its own breadcrumb reference");
    const service = { ...servicesFixture[0], title: imported.title, url: path };
    await installPageApi(context, service, [
      fixturePage(service.id, {
        title: imported.title,
        url: path,
        body_markdown: imported.body_markdown,
        frontmatter: imported.frontmatter,
        form_id: imported.form_id,
        published_at: imported.published_at,
      }),
    ]);
    const preview = await context.newPage();
    const errors = [];
    preview.on("pageerror", (error) => errors.push(error.message));
    await preview.goto(`${editorOrigin}/services/${service.id}/${service.id}`);
    await preview.getByRole("button", { name: "Preview page", exact: true }).click();
    await preview.locator("[data-cms-site-preview] .govbb-prose").waitFor();
    await preview.evaluate(() => document.fonts.ready);
    assert.deepEqual(
      await measure(preview, "[data-cms-site-preview]"),
      expected,
      `public layout and typography at ${width}px`,
    );
    const html = (value) => value.replaceAll("<!-- -->", ""); // React SSR text separators are not page content.
    assert.equal(
      html(await preview.locator(".govbb-prose").innerHTML()),
      html(await reference.locator(".govbb-prose").innerHTML()),
    );
    assert.equal(await preview.locator("iframe").count(), 0);
    assert.deepEqual(errors, []);
    await reference.screenshot({ path: `${directory}/reference-${width}.png`, fullPage: true });
    await preview.screenshot({ path: `${directory}/preview-${width}.png`, fullPage: true });
    await context.close();
    console.log(`Normal page / fresh preview parity: ${width}px passed`);
  }
} finally {
  await browser.close();
}
