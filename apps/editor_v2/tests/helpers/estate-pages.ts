import { stringify } from "yaml";
import estate from "../../../api_v2/src/seed-data/estate.json";

/** Every api_v2 seed page as Markdown: its fields re-serialised as YAML frontmatter, then its body. */
export const estatePages = estate.pages.map((page) => {
  const fields = {
    title: page.title,
    description: page.description,
    url: page.url,
    category: page.category,
    visibility: page.visibility,
    form_id: page.form_id,
    ...page.frontmatter,
  };

  const yaml = stringify(
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null)),
  );

  return { url: page.url, source: `---\n${yaml}---\n\n${page.body_markdown}` };
});
