import * as fs from "node:fs";
import * as path from "node:path";
import {
  serializeRecipe,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import {
  convertField,
  convertRecipe,
  InvalidConversionError,
  markdownBlocks,
  UnsupportedConstructError,
} from "@govtech-bb/recipe-converter";
import { REGISTRY_BLOCKS, REGISTRY_COMPONENTS_V2 } from "@govtech-bb/registry";
import type { PhrasingContent, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { hydrateForm } from "@/registry/hydrate-form";

// The recipe converter (#31) over the real recipe files. As slices land
// (#262-#267), more recipes convert whole, and more steps convert alone.
const RECIPES_ROOT = path.resolve(__dirname, "recipes");
const recipes = fs
  .readdirSync(RECIPES_ROOT)
  .filter((f) => f.endsWith(".json"))
  .map(
    (file) =>
      JSON.parse(
        fs.readFileSync(path.join(RECIPES_ROOT, file), "utf8"),
      ) as ServiceContractRecipe,
  );

const CONFIRMATION = {
  stepId: "submission-confirmation",
  title: "Application submitted",
  elements: [],
};

// A construct a later slice converts, or a page that can't stand alone: a
// review or declaration page with no questions page before it, or a
// question naming one elsewhere. The parts built from them are gated below.
const refusal = (error: unknown) =>
  error instanceof UnsupportedConstructError ||
  error instanceof InvalidConversionError;

const converts = (recipe: ServiceContractRecipe) => {
  try {
    convertRecipe(recipe);
    return true;
  } catch (error) {
    if (refusal(error)) return false;
    throw error;
  }
};

// The recipe, if it converts whole, with its processors and catchment
// routing (#263). Else the recipe with neither, only its steps that convert
// on their own, and a bare confirmation page.
function convertibleSteps(whole: ServiceContractRecipe) {
  if (converts(whole)) return whole;
  const { steps, ...recipe } = whole;
  delete recipe.processors;
  delete recipe.catchmentRouting;
  const withSteps = (some: ServiceContractRecipe["steps"]) => ({
    ...recipe,
    steps: [...some, CONFIRMATION],
  });
  return withSteps(
    steps.filter(
      (step) =>
        step.stepId !== CONFIRMATION.stepId && converts(withSteps([step])),
    ),
  );
}

type Loose = Record<string, unknown>;

const sorted = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(sorted)
    : value && typeof value === "object"
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Loose)[key])]),
        )
      : value;

// What a question asks, without its id and key: no `required` and
// `required: { value: false }` ask the same, as do a file's `multiple:
// false` and none, and a bound's `inclusive: true` and none.
function asked(question: Loose) {
  const { id, key, required, config, validation, ...rest } = question as {
    required?: { value: boolean };
    config?: Loose;
    validation?: Loose[];
  } & Loose;
  const { multiple, ...others } = config ?? {};
  const kept =
    question.kind === "file" && multiple === false ? others : (config ?? {});
  return sorted({
    ...rest,
    ...(required?.value !== false && { required }),
    ...(Object.keys(kept).length && { config: kept }),
    ...(validation && {
      validation: validation.map(({ inclusive, ...rule }) =>
        inclusive === false ? { ...rule, inclusive } : rule,
      ),
    }),
  });
}

// The question a converted ref places, by v2's override rules (#8).
const placed = (ref: v2.ComponentRef) =>
  v2.applyOverrides(
    REGISTRY_COMPONENTS_V2[ref.ref as keyof typeof REGISTRY_COMPONENTS_V2],
    ref,
  ) as unknown as Loose;

describe("recipe converter over the recipe files", () => {
  it("converts each recipe or refuses it at an unsupported construct", () => {
    // The rest use a construct after slice S3 (#263): behaviours (#264,
    // #265), a cross-field rule (#266), a block, or an email to a field
    // that isn't on the step named (#267).
    expect(recipes.filter(converts).map(({ formId }) => formId)).toEqual([
      "application-for-job-letter-ministry-of-education",
      "apply-for-funeral-establishment-licence",
      "barbados-secondary-entrance-exam-choice",
      "bssee-form-a-pupil-under-11-request",
      "chat-feedback",
      "cyber-security-training",
      "e2e-analytics-check",
      "e2e-j2-publish-check",
      "mission-barbados",
      "national-assistance-grant-application",
      "national-summer-camp",
      "non-nationals-secondary-entry",
      "pathways-employability-programme-application-2026",
      "request-a-fire-service-inspection",
      "school-registration-fee",
      "school-uniform-grant-barbados",
      "simple-three-step-form",
      "smart-stream-vendor-registration",
      "web-design-entrepreneurs",
      "yar",
      "ydp",
      "yes",
      "youth-leadership-workshop-registration-2026",
      "youth-opportunity-barbados-blooming-libraries",
      "youth-opportunity-bright-sparks-2",
      "youth-opportunity-btu",
      "youth-opportunity-byac",
      "youth-opportunity-cap",
      "youth-opportunity-ceep",
      "youth-opportunity-centre-access",
      "youth-opportunity-cip",
      "youth-opportunity-cmc",
      "youth-opportunity-community-canvas",
      "youth-opportunity-pathways",
      "youth-opportunity-ydp",
    ]);
  });

  it("converts each recipe's steps that convert on their own, together", () => {
    const parts = recipes
      .map(convertibleSteps)
      .filter(({ steps }) => steps.length > 1);
    expect(parts.map(({ formId }) => formId)).toEqual([
      "application-for-job-letter-ministry-of-education",
      "apply-for-conductor-licence",
      "apply-for-food-business-licence",
      "apply-for-funeral-director-licence",
      "apply-for-funeral-embalmer-licence",
      "apply-for-funeral-establishment-licence",
      "apply-for-hair-salon-licence",
      "apply-for-hairdresser-licence",
      "apply-for-hotel-licence",
      "apply-for-lodging-barracks-licence",
      "apply-for-national-summer-camp-programme-tropical-trails-and-tales-science-camp-2026",
      "apply-for-national-summer-camp-programme",
      "apply-for-offensive-matter-licence",
      "apply-for-offensive-waste-licence",
      "apply-for-restaurant-licence",
      "apply-for-swimming-pool-licence",
      "apply-to-the-barbados-youthadvance-corps",
      "apply-to-use-a-public-area",
      "barbados-secondary-entrance-exam-choice",
      "bssee-form-a-pupil-under-11-request",
      "bssee-form-b-defer-examination",
      "camp-director-application",
      "cape-exam-registration-2024",
      "chat-feedback",
      "community-elder-care-programme-application",
      "csec-private-candidate-registration",
      "cyber-security-training",
      "digital-media-training-programme-application",
      "duties-performed-exam-claim",
      "e2e-analytics-check",
      "e2e-j2-publish-check",
      "e2e-j4-case-check",
      "exit-survey",
      "get-a-primary-school-textbook-grant",
      "get-birth-certificate",
      "get-death-certificate",
      "get-marriage-certificate",
      "home-care-programme-services",
      "homeschooling-application-2024",
      "jobstart-plus-programme",
      "mission-barbados",
      "mohlm-application-use-state-land",
      "multiple-birth-benefit-application",
      "national-assistance-grant-application",
      "national-summer-camp-2025-registration",
      "national-summer-camp",
      "nhc-land-property-application",
      "nhc-rental-application",
      "nhs-tenants-notice-intention-purchase-freehold",
      "non-nationals-secondary-entry",
      "pathways-employability-programme-application-2026",
      "post-office-redirection-business",
      "post-office-redirection-deceased",
      "post-office-redirection-individual",
      "project-dawn-application",
      "project-protege-mentor",
      "referral-student-support-services",
      "request-a-fire-service-inspection",
      "request-a-presidential-visit-for-a-centenarian",
      "request-assistance-transportation-disabilities",
      "reserve-society-name",
      "school-registration-fee",
      "school-uniform-grant-barbados",
      "sell-goods-services-beach-park",
      "seniors-recreational-activities-programme",
      "simple-three-step-form",
      "smart-stream-vendor-registration",
      "sports-training-programme-form-schema",
      "statement-of-travelling-form",
      "temp-teacher-application-barbados",
      "term-leave-application",
      "web-design-entrepreneurs",
      "yar",
      "ydp-performing-arts-registration-2025-2026",
      "ydp",
      "yes",
      "youth-cultural-training-registration-2025",
      "youth-leadership-workshop-registration-2026",
      "youth-opportunity-barbados-blooming-libraries",
      "youth-opportunity-bright-sparks-2",
      "youth-opportunity-btu",
      "youth-opportunity-byac",
      "youth-opportunity-cap",
      "youth-opportunity-ceep",
      "youth-opportunity-centre-access",
      "youth-opportunity-cip",
      "youth-opportunity-cmc",
      "youth-opportunity-community-canvas",
      "youth-opportunity-pathways",
      "youth-opportunity-ydp",
    ]);
    // The gate (#31): each converts to a definition the schema and the
    // validator accept, the same bytes every time, with its id map.
    for (const part of parts) {
      const { definition, ids } = convertRecipe(part);
      expect(v2.formDefinitionSchema.safeParse(definition).success).toBe(true);
      expect(v2.validateDefinition(definition, REGISTRY_COMPONENTS_V2)).toEqual(
        [],
      );
      expect(serializeRecipe(convertRecipe(part).definition)).toBe(
        serializeRecipe(definition),
      );
      expect(ids.length).toBeGreaterThan(0);
    }
    // The whole recipes' processors went through it too (#263).
    const kinds: Record<string, number> = {};
    for (const part of parts)
      for (const { type, config } of convertRecipe(part).definition
        .processors ?? []) {
        const kind =
          type === "cams" && config.catchmentRouting ? "routed cams" : type;
        kinds[kind] = (kinds[kind] ?? 0) + 1;
      }
    expect(kinds).toEqual({ email: 34, cams: 19, "routed cams": 1 });
    // A question whose id is its page's id is renamed (#31).
    const renamed = parts.flatMap((part) =>
      convertRecipe(part)
        .renames.filter(({ what }) => what === "question")
        .map(({ id }) => `${part.formId}: ${id}`),
    );
    expect(renamed).toEqual([
      "apply-for-lodging-barracks-licence: room-size-unit-question",
      "apply-for-offensive-waste-licence: business-activities-question",
      "apply-for-restaurant-licence: opening-hours-question",
      "apply-for-swimming-pool-licence: applying-for-question",
      "bssee-form-b-defer-examination: applicant-signature-question",
      "community-elder-care-programme-application: social-interests-question",
      "duties-performed-exam-claim: section-b-total-question",
      "duties-performed-exam-claim: section-c-total-question",
      "duties-performed-exam-claim: section-d-total-question",
      "exit-survey: difficulty-rating-question",
      "exit-survey: clarity-rating-question",
      "exit-survey: areas-for-improvement-question",
      "get-birth-certificate: applying-for-yourself-question",
      "get-death-certificate: reason-for-certificate-question",
      "get-marriage-certificate: applying-for-yourself-question",
      "jobstart-plus-programme: short-term-goals-question",
      "nhc-rental-application: application-type-question",
      "nhc-rental-application: applying-with-question",
      "non-nationals-secondary-entry: applicant-signature-question",
      "post-office-redirection-business: business-name-question",
      "post-office-redirection-business: position-details-question",
      "post-office-redirection-deceased: permission-details-question",
      "referral-student-support-services: school-attendance-question",
      "referral-student-support-services: intervention-strategies-question",
      "sell-goods-services-beach-park: goods-or-services-question",
      "seniors-recreational-activities-programme: programme-location-question",
    ]);
  });

  // prove-8 (#8, from v2-parity-prototypes): each named component ref the
  // converter writes places, by v2's override rules, the question v1's
  // hydration gives. A ref it refuses is a later slice's.
  it("places each named ref as v1 hydrates it", () => {
    const differences: string[] = [];
    const counts = { placed: 0, refused: 0 };
    for (const recipe of recipes) {
      const { processors, catchmentRouting, ...rest } = recipe;
      const hydrated = hydrateForm(recipe);
      const alone = (
        elements: ServiceContractRecipe["steps"][number]["elements"],
      ) =>
        convertRecipe({
          ...rest,
          steps: [{ stepId: "alone", title: "Alone", elements }, CONFIRMATION],
        });
      recipe.steps.forEach((step, s) => {
        const fields = hydrated.steps[s]!.elements;
        const siblings = step.elements.filter((element) => {
          try {
            alone([element]);
            return true;
          } catch {
            return false;
          }
        });
        // A block is its children's fields; the converter refuses it (#267).
        let at = 0;
        step.elements.forEach((element) => {
          const block = REGISTRY_BLOCKS[element.ref as `blocks/${string}`];
          const field = fields[at]!;
          at += block ? block.elements.length : 1;
          if (
            block ||
            element.ref.startsWith("components/generic-") ||
            field.htmlType === "content" ||
            (field.htmlType === "show-hide" && "content" in field)
          )
            return;
          // With the siblings that convert alone, which hold an address
          // lookup's targets.
          const elements = step.elements.filter(
            (other) => other === element || siblings.includes(other),
          );
          let ref: v2.ComponentRef;
          try {
            ref = alone(elements).definition.steps[0]!.elements.find(
              (other) =>
                "ref" in other &&
                (other.id ?? other.ref.slice("components/".length)) ===
                  field.fieldId,
            ) as v2.ComponentRef;
          } catch (error) {
            // A target the lookup names that doesn't convert is refused too.
            if (!refusal(error)) throw error;
            counts.refused++;
            return;
          }
          counts.placed++;
          const want = convertField(field) as unknown as Loose;
          const got = placed(ref);
          if (JSON.stringify(asked(got)) !== JSON.stringify(asked(want)))
            differences.push(
              `${recipe.formId} ${step.stepId} ${field.fieldId}: ${JSON.stringify(asked(got))} != ${JSON.stringify(asked(want))}`,
            );
          if (got.id !== field.fieldId)
            differences.push(`${recipe.formId} ${field.fieldId}: id ${got.id}`);
        });
      });
    }
    expect(differences).toEqual([]);
    // The rest have behaviours (#264), a conditional label (#265), a list in
    // a one-option checkbox's label, an age bound (#266), or a lookup target
    // that doesn't convert.
    expect(counts).toEqual({ placed: 1411, refused: 212 });
  });

  // The dev check on the hand-written markdown subset (#262): every body
  // the converter converts reads, block by block, as remark-gfm (v1's
  // renderer) parses it. A body outside the subset is refused.
  it("converts each markdown body as remark-gfm reads it", () => {
    const bodies = recipes.flatMap((recipe) => {
      const hydrated = hydrateForm(recipe);
      // v1 fills tokens only in the confirmation page's body.
      return hydrated.steps.flatMap((step) => [
        ...(step.markdownContent
          ? [
              {
                body: step.markdownContent,
                tokens: step.stepId === "submission-confirmation",
              },
            ]
          : []),
        ...step.elements.flatMap((field) =>
          (field.htmlType === "content" || field.htmlType === "show-hide") &&
          "content" in field &&
          field.content
            ? [{ body: field.content, tokens: false }]
            : field.htmlType === "checkbox" && field.options?.length === 1
              ? [{ body: field.options[0]!.label, tokens: false }]
              : [],
        ),
      ]);
    });
    const differences: string[] = [];
    const counts = { converted: 0, refused: 0 };
    for (const { body, tokens } of bodies) {
      let blocks: ReturnType<typeof markdownBlocks>;
      try {
        blocks = markdownBlocks(body, "body", [], 1, tokens);
      } catch (error) {
        if (!(error instanceof UnsupportedConstructError)) throw error;
        counts.refused++;
        continue;
      }
      counts.converted++;
      const ours = JSON.stringify(blocks.map(ourBlock));
      const remark = JSON.stringify(
        unified()
          .use(remarkParse)
          .use(remarkGfm)
          .parse(body)
          .children.map(remarkBlock),
      );
      if (ours !== remark)
        differences.push(`${JSON.stringify(body)}\n${ours}\n${remark}`);
    }
    expect(differences).toEqual([]);
    // The two refused hold a token S5 converts: {inspection} and
    // {applicationType} (#265).
    expect(counts).toEqual({ converted: 381, refused: 2 });
  });

  // The same check over an enumerated grid of inline markdown around
  // autolinks, bold, links and tokens: each input is refused, or converts
  // as remark-gfm reads it. No randomness, so a failure names its input.
  it("converts inline markdown as remark-gfm reads it, or refuses it", () => {
    const prefixes = [
      ...["", "see ", "a", "Z", "1", "é", "中", "/", "-", "_", "~", "*"],
      ...["(", "[", '"', "'", "&", ".", ":", "x.", "**", "&amp;", "a_", "@"],
      // An emoji, a combining accent, a zero-width space, astral
      // punctuation, and a bold run.
      ...["\u{1F600}", "e\u0301", "\u200B", "\u{10100}", "**b**"],
    ];
    const bodies = [
      ...["https://x.gov.bb/a", "http://x.com", "HTTPS://x.gov.bb"],
      ...["Http://x.com/a", "https://x.com/a_(b)", "https://x.com/a&amp;"],
      ...["https://x.com/{t}", "https://x.com/a.b-c_d~e", "https://é.com"],
      ...["a@b.com", "a.b@c.co", "_a@b.com", "a+b@c-d.com", "a@b.co.uk"],
      ...["a@b", "a@é.com", "**bold**", "**a.**", "**a@b.com**"],
      ...["[link](https://x.com)", "[mail](mailto:a@b.com)", "[t](tel:123)"],
      ...["[g]({landingUrl}/g)", "{polyclinic}", "**{polyclinic}**"],
      ...["{other}", "plain", "www.x.com", "a_b", "x&y", "中文"],
      ...["https://x_y.com", "https://x.com_y", "https://-.com"],
    ];
    const suffixes = [
      ...["", " ok", ".", ",", ")", ".)", "'s", "'", '"', "/", "&", "é"],
      ...["中", "_", "-", "1", "~", "*", "]", "?", "!", ":", ";", "&amp;"],
      ...["**", "a", "Z", "(", "@", ".com"],
      ...["\u{1F600}", "\u0301", "\u200B", "\u{10100}", "**b**"],
    ];
    // Each body and suffix also in a list item, a heading and a nested item.
    const wrappers = [
      (s: string) => `- ${s}`,
      (s: string) => `1. ${s}`,
      (s: string) => `# ${s}`,
      (s: string) => `- a\n  - ${s}`,
    ];
    const inputs = [
      ...prefixes.flatMap((prefix) =>
        bodies.flatMap((body) => suffixes.map((s) => prefix + body + s)),
      ),
      ...wrappers.flatMap((wrap) =>
        bodies.flatMap((body) => suffixes.map((s) => wrap(body + s))),
      ),
    ];
    const parser = unified().use(remarkParse).use(remarkGfm);
    const differences: string[] = [];
    const counts = { converted: 0, refused: 0 };
    for (const input of inputs) {
      let blocks: ReturnType<typeof markdownBlocks>;
      try {
        blocks = markdownBlocks(input, "body", [], 1, true);
      } catch (error) {
        if (!(error instanceof UnsupportedConstructError)) throw error;
        counts.refused++;
        continue;
      }
      counts.converted++;
      const ours = JSON.stringify(blocks.map(ourBlock));
      const remark = JSON.stringify(
        parser.parse(input).children.map(remarkBlock),
      );
      if (ours !== remark)
        differences.push(`${JSON.stringify(input)}\n${ours}\n${remark}`);
    }
    expect(differences).toEqual([]);
    // 29 prefixes x 34 bodies x 35 suffixes, and 4 wrappers x 34 x 35:
    // 39,270 inputs. Pinned, so a guard that refuses more than it must
    // shows here.
    expect(counts).toEqual({ converted: 10700, refused: 28570 });
  });

  // The #88 fixture, hand-converted, is what the converter writes for the
  // parts S1 and S2 convert: each page's title and role, and each element
  // without behaviours, by what it asks or shows.
  it("matches the #88 fixture where it converts", () => {
    const recipe = recipes.find(
      ({ formId }) => formId === "apply-for-offensive-matter-licence",
    )!;
    const fixture = JSON.parse(
      fs.readFileSync(
        path.resolve(
          __dirname,
          "../../../../../packages/form-types/src/v2/fixtures/apply-for-offensive-matter-licence.json",
        ),
        "utf8",
      ),
    ) as v2.FormDefinition;
    const { processors, catchmentRouting, ...rest } = recipe;
    const { definition } = convertRecipe({
      ...rest,
      steps: recipe.steps.map(({ behaviours, ...step }) => ({
        ...step,
        elements: step.elements.filter(
          (element) => !(element.overrides as Loose | undefined)?.behaviours,
        ),
      })),
    });
    const asks = (element: v2.Element) => {
      const question = ("ref" in element ? placed(element) : element) as Loose;
      const { visible, layout, ...rest } = question;
      return asked(rest);
    };
    const keyOf = (element: v2.Element) =>
      element.type === "content"
        ? element.id
        : "ref" in element
          ? (element.key ??
            element.id ??
            element.ref.slice("components/".length))
          : (element.key ?? element.id);
    const shows = (elements: v2.Element[]) =>
      elements
        .filter((element) => element.type === "content")
        .map((block) => sorted(withoutIds(block)));
    expect(definition.steps.map(({ id }) => id)).toEqual(
      fixture.steps.map(({ id }) => id),
    );
    definition.steps.forEach((page, i) => {
      const theirs = fixture.steps[i]!;
      expect([page.title, page.role, page.description]).toEqual([
        theirs.title,
        theirs.role,
        theirs.description,
      ]);
      // Content in order; the fixture names blocks by meaning.
      expect(shows(page.elements)).toEqual(shows(theirs.elements));
      const byKey = new Map(theirs.elements.map((e) => [keyOf(e), e]));
      for (const element of page.elements) {
        if (element.type === "content") continue;
        const match = byKey.get(keyOf(element));
        expect(match, `${page.id} ${keyOf(element)}`).toBeDefined();
        expect(asks(element)).toEqual(asks(match!));
      }
    });
  });
});

// A content block without its ids, its blocks' and its list items': the
// converter numbers them (`x-2`, `item-1`), the fixture names them.
function withoutIds({ id, ...block }: Loose): Loose {
  const config = block.config as Loose | undefined;
  return {
    ...block,
    ...(config && {
      config: {
        ...config,
        ...(Array.isArray(config.items) && {
          items: (config.items as Loose[]).map(withoutIds),
        }),
        ...(Array.isArray(config.blocks) && {
          blocks: (config.blocks as Loose[]).map(withoutIds),
        }),
      },
    }),
  };
}

// Both sides of the markdown check, as one shape: inline parts with
// `{token}`s and `{landingUrl}` links written back as markdown writes them,
// neighbouring text merged and whitespace runs as one space.
type Part = string | Loose;
function tidy(parts: Part[]): Part[] {
  const merged: Part[] = [];
  for (const part of parts) {
    const prev = merged.at(-1);
    if (typeof part === "string" && typeof prev === "string")
      merged[merged.length - 1] = prev + part;
    else merged.push(part);
  }
  return merged
    .map((part, i) => {
      if (typeof part !== "string") return part;
      let text = part.replace(/\s+/g, " ");
      const isBreak = (other?: Part) =>
        typeof other === "object" && other.break === true;
      if (i === 0 || isBreak(merged[i - 1])) text = text.trimStart();
      if (i === merged.length - 1 || isBreak(merged[i + 1]))
        text = text.trimEnd();
      return text;
    })
    .filter((part) => part !== "");
}

function ourInline(text: v2.RichText): Part[] {
  const parts = typeof text === "string" ? [text] : (text as Part[]);
  return tidy(
    parts.map((part) => {
      if (typeof part === "string") return part;
      if ("context" in part) {
        const token = `{${String(part.context)}}`;
        return part.marks ? { text: token, marks: part.marks } : token;
      }
      if ("link" in part) {
        const link = part.link as string | { path: string };
        return {
          link: typeof link === "string" ? link : `{landingUrl}${link.path}`,
          content: part.content,
        };
      }
      return part;
    }),
  );
}

function remarkInline(nodes: PhrasingContent[]): Part[] {
  const plain = (node: PhrasingContent): string =>
    node.type === "text"
      ? node.value
      : "children" in node
        ? node.children.map(plain).join("")
        : `<${node.type}>`;
  return tidy(
    nodes.map((node) =>
      node.type === "text"
        ? node.value
        : node.type === "break"
          ? { break: true }
          : node.type === "strong" &&
              node.children.every((child) => child.type === "text")
            ? { text: plain(node), marks: ["bold"] }
            : node.type === "link" &&
                node.children.every((child) => child.type === "text")
              ? { link: node.url, content: plain(node) }
              : { unexpected: node.type },
    ),
  );
}

type OurBlock = ReturnType<typeof markdownBlocks>[number];
function ourBlock(block: OurBlock): unknown {
  const config = ("config" in block ? block.config : undefined) as
    | Loose
    | undefined;
  if (block.kind === "heading")
    return { heading: config!.level, content: ourInline(block.content) };
  if (block.kind === "paragraph")
    return { paragraph: ourInline(block.content) };
  const items = config!.items;
  if (!Array.isArray(items)) return { paragraph: ["{polyclinicContact}"] };
  const item = ({ content, items: nested }: Loose): unknown => ({
    content: ourInline(content as v2.RichText),
    items: ((nested as Loose[] | undefined) ?? []).map(item),
  });
  return { list: Boolean(config!.ordered), items: items.map(item) };
}

function remarkBlock(node: RootContent): unknown {
  if (node.type === "heading")
    return { heading: node.depth, content: remarkInline(node.children) };
  if (node.type === "paragraph")
    return { paragraph: remarkInline(node.children) };
  if (node.type === "list")
    return {
      list: Boolean(node.ordered),
      items: node.children.map(function item(listItem): unknown {
        const [lead, ...more] = listItem.children;
        return {
          content:
            lead?.type === "paragraph" ? remarkInline(lead.children) : [],
          items: more.flatMap((child) =>
            child.type === "list"
              ? child.children.map(item)
              : [{ unexpected: child.type }],
          ),
        };
      }),
    };
  return { unexpected: node.type };
}
