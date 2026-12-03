import { CATEGORIES } from '../content/categories'
import { isCategoryVisible } from '../content/registry'
import type { CategoryTreeResult } from './api-v2-categories'
import type { ViewLevel } from './frontmatter'

/** A category as the site lists and links to it. */
export interface ListedCategory {
  href: string
  title: string
  description?: string | null
}

/**
 * The categories the site lists: api_v2's when it is configured, else the
 * static taxonomy. Null when api_v2 can't say. The static list
 * would bring back categories an editor removed.
 *
 * The home page and search share this, so search never offers a category the
 * home page hides (#3965).
 */
export function listedCategories(
  tree: CategoryTreeResult,
  level: ViewLevel,
  overlay?: ReadonlyMap<string, ViewLevel>,
): ListedCategory[] | null {
  switch (tree.kind) {
    case 'disabled':
      return CATEGORIES.filter((cat) =>
        isCategoryVisible(cat, level, overlay),
      ).map((cat) => ({
        href: `/${cat.slug}`,
        title: cat.title,
        description: cat.description,
      }))
    case 'found':
      return tree.categories.map((cat) => ({
        href: cat.url,
        title: cat.title,
        description: cat.description,
      }))
    default:
      return null
  }
}
