import estate from "../../../api_v2/src/seed-data/estate.json";
import type { Category } from "../../src/api/categories";
import type { ApiPage } from "../../src/api/client";
import { pageToMarkdown } from "../../src/api/page-markdown";

const VISIBILITIES = ["public", "preview", "draft"] as const;

export const idOf = (key: string) => `id:${key}`;

/** The api_v2 seed's categories as the API returns them. */
export const categories: Category[] = estate.categories.map((category, position) => ({
  id: idOf(category.slug),
  parent_id: category.parent ? idOf(category.parent) : null,
  slug: category.slug,
  url: category.parent ? `/${category.parent}/${category.slug}` : `/${category.slug}`,
  title: category.title,
  description: null,
  position,
  services: 0,
  version: 1,
  reserved_route: false,
  last_edited_by: null,
  updated_at: "2026-10-26T12:00:00.000Z",
}));

/** The api_v2 seed's pages as the API returns them. */
export const pages: ApiPage[] = estate.pages.map((page, index) => ({
  version: index + 1,
  id: idOf(page.url),
  url: page.url,
  slug: page.url.split("/").at(-1) ?? "",
  category_id: page.category ? idOf(page.category) : null,
  parent_id: page.parent ? idOf(page.parent) : null,
  title: page.title,
  description: page.description,
  visibility: VISIBILITIES.find((visibility) => visibility === page.visibility) ?? "draft",
  form_id: page.form_id,
  body_markdown: page.body_markdown,
  frontmatter: page.frontmatter,
  published_at: page.published_at,
  created_at: "2026-10-07T12:00:00.000Z",
  updated_at: "2026-10-07T12:00:00.000Z",
  pending_revision: null,
  last_edited_by: null,
}));

/** Every api_v2 seed page as the Markdown the editor opens. */
export const estatePages = pages.map((page) => ({
  url: page.url,
  body: page.body_markdown,
  source: pageToMarkdown(page, categories),
}));
