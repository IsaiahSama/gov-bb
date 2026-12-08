import { describe, expect, it } from "vitest";
import { featureRoutePage } from "./feature-route-pages";

describe("featureRoutePage", () => {
  it("keeps a preview page's visibility and files it under its subcategory", () => {
    expect(
      featureRoutePage({
        url: "some-category/some-tool",
        title: "Some tool",
        description: "Does something.",
        category: "some-category",
        subcategory: "some-subcategory",
        visibility: "preview",
      }),
    ).toStrictEqual({
      url: "/some-category/some-tool",
      category: "some-subcategory",
      parent: null,
      title: "Some tool",
      description: "Does something.",
      visibility: "preview",
      form_id: null,
      content_slug: "some-category/some-tool",
      published_at: null,
      body_markdown: "",
      frontmatter: { stage: "alpha", service_type: "digital" },
    });
  });

  // Landing lists a feature in /services as an alpha digital service
  // (#4016), so its snapshot page says the same, keywords alongside.
  it("marks a feature an alpha digital service and keeps its keywords", () => {
    expect(
      featureRoutePage({
        url: "tool",
        title: "Tool",
        description: "Does something.",
        category: "some-category",
        keywords: ["one", "two"],
      }).frontmatter,
    ).toStrictEqual({
      stage: "alpha",
      service_type: "digital",
      keywords: ["one", "two"],
    });
  });
});
