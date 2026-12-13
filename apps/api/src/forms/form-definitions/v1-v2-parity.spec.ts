/**
 * Each recipe against its v2 conversion (split from #32), for the v1 recipe
 * and for the conversion:
 *
 * - what api v1 serves to the readers that aren't the renderer (#406).
 *   Landing, analytics and feature flagging read the form list,
 *   `/maintenance`, `/closed` and the preview gate's 200 or 404.
 * - the verdict `SubmissionPipelineService.run` gives on the same answers
 *   (#407): accepted, 400 or 422, the 422 body by page, question and
 *   message, and the stored answers, apart from date format.
 *
 * The v1 side is the recipe files; the v2 side is each recipe converted by
 * `@govtech-bb/recipe-converter` and installed with `replaceAll`. Each sits
 * behind its own `FormDefinitionsService`, with `service_status` and
 * `form_config` stubbed the same on both.
 *
 * Every recipe by default. `PARITY_FORMS=a,b` runs only the forms it names.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { HttpException, Logger, NotFoundException } from "@nestjs/common";
import {
  evaluateSubmission,
  Invalid,
  Missing,
  parseAnswer,
  type PlacedForm,
} from "@govtech-bb/form-runtime";
import { v2, type ServiceContractRecipe } from "@govtech-bb/form-types";
import { convertRecipe } from "@govtech-bb/recipe-converter";
import { ServiceStatus } from "@/database/entities/service-status.entity";
import { RegistryService } from "@/registry/registry.service";
import type { ServiceStatusService } from "@/services/service-status.service";
import type { FormConfigService } from "../form-config/form-config.service";
import { SubmissionPipelineService } from "../submissions/submission-pipeline.service";
import { FormDefinitionsService } from "./form-definitions.service";
import {
  parseV2Definition,
  RecipeFileLoaderService,
} from "./recipe-file-loader.service";

const RECIPES_ROOT = path.join(__dirname, "recipes");
/** After every recipe's closing date, so a form with one is closed. */
const LONG_AFTER_ANY_CLOSING_DATE = new Date("2100-01-01T00:00:00Z");

const ALL_FORMS = fs
  .readdirSync(RECIPES_ROOT)
  .filter((name) => name.endsWith(".json"))
  .map((name) => name.replace(/\.json$/, ""))
  .sort();

/** The forms `list` names (comma-separated), or every recipe without one. */
function formsNamed(list: string | undefined): string[] {
  if (!list) return ALL_FORMS;
  const named = list.split(",").map((name) => name.trim());
  const unknown = named.filter((name) => !ALL_FORMS.includes(name));
  if (unknown.length > 0) {
    throw new Error(`PARITY_FORMS names no recipe: ${unknown.join(", ")}`);
  }
  return named;
}

const FORMS = formsNamed(process.env.PARITY_FORMS);

/**
 * A difference in a 422 body that is accepted, and why. At one place, the
 * messages only one side gives must each match that side's pattern; a side
 * with no pattern may give none. `omitted`: only where the answers leave
 * the page out. `when`: only where it holds for the answer there and the
 * entry (or page) holding it.
 */
interface Accepted {
  why: string;
  v1Only?: RegExp;
  v2Only?: RegExp;
  omitted?: true;
  when?: (value: unknown, entry: Entry) => boolean;
}

const MIN_OF_OMITTED_REPEAT: Accepted = {
  why: "a shown repeating page the answers leave out fails its min in v2; v1 checks min only when its key is sent. Only a client that leaves out a page it showed, such as the chat assistant, reaches this (evaluate-submission.ts's table, #184)",
  v2Only: /^Provide at least \d+ entr(y|ies)$/,
  omitted: true,
};
const NOT_EQUAL_OMITTED: Accepted = {
  why: "a page shown on a notEqual condition, where the answers leave out the page and the answer it rests on: v1 skips it, v2 shows it and judges it. Only a client that leaves out a page it showed reaches this (evaluate-submission.ts's table, owner decision on #407)",
  v2Only: /./,
  omitted: true,
};
const NOT_A_YEAR: Accepted = {
  why: "an answer that isn't 4 digits: v1 adds maxYear's 'cannot be in the future' to a number that can't be a year, such as 0 or 2, which v2 drops (validation.ts note 2, owner decision on #309). And v1 takes a 2-digit year, such as 18, which v2 refuses as not in full: pinned by #116's parity suite (packages/form-runtime/src/parity/parity.spec.ts:532), awaiting the owner's decision",
  v1Only: / cannot be in the future$/,
  v2Only: / in full, for example 2015$/,
  when: (value) => !/^\d{4}$/.test(String(value)),
};
const BLANK_START_YEAR: Accepted = {
  why: "a rule bounded by an answer left blank: v1 compares the blank as 0 and fails; v2 skips the rule. The start year is required, so its own message refuses the entry either way (validation.ts note 3, pinned by #116's parity suite)",
  v1Only: /^End Year must be later than Start Year$/,
  when: (_value, entry) =>
    [undefined, ""].includes(entry["education-start-year"] as string),
};

/**
 * `${formId} ${page}`, or `${formId} ${page}.${question}`, → the
 * differences accepted there. Each must still differ in the run, or it is
 * stale and fails. The draws are seeded by form, so a change to a form's
 * recipe or conversion can move them: list or drop that form's rows then.
 *
 * One more is a class, not a row: v1 stores the raw answers, v2 the parsed
 * ones (#106, evaluate-submission.ts's table). The comparison parses v1's
 * (`storedAsV2`), and fails if parsing no longer changes any.
 */
const ACCEPTED_DIFFERENCES: Record<string, Accepted[]> = {
  ...Object.fromEntries(
    [
      "apply-for-conductor-licence endorsement-details",
      "apply-for-food-business-licence other-preparation-locations",
      "apply-for-hotel-licence floor-details",
      "apply-for-lodging-barracks-licence room-sizes",
      "apply-for-offensive-matter-licence vehicle-details",
      "apply-for-swimming-pool-licence pool-details",
      "apply-to-use-a-public-area structure-details",
      "camp-director-application camp-experience-details",
      "camp-director-application education",
      "camp-director-application organisation-details",
      "camp-director-application references",
      "camp-director-application training-qualifications",
      "camp-director-application work-experience-details",
      "cape-exam-registration-2024 subject-registration",
      "community-elder-care-programme-application household-members",
      "community-elder-care-programme-application other-income-sources",
      "csec-private-candidate-registration subject-selection",
      "duties-performed-exam-claim section-b",
      "duties-performed-exam-claim section-c",
      "duties-performed-exam-claim section-d",
      "get-a-primary-school-textbook-grant child-details",
      "home-care-programme-services household-members",
      "homeschooling-application-2024 instructor-info",
      "homeschooling-application-2024 student-info",
      "jobstart-plus-programme post-secondary",
      "multiple-birth-benefit-application child-details",
      "post-office-redirection-individual adult-details",
      "statement-of-travelling-form travel-details",
      "temp-teacher-application-barbados educational-record",
      "temp-teacher-application-barbados qualifications",
      "temp-teacher-application-barbados work-experience",
    ].map((page) => [page, [MIN_OF_OMITTED_REPEAT]]),
  ),
  "apply-to-the-barbados-youthadvance-corps emergency-contact": [
    NOT_EQUAL_OMITTED,
  ],
  "jobstart-plus-programme disability-support": [NOT_EQUAL_OMITTED],
  ...Object.fromEntries(
    [
      "apply-to-the-barbados-youthadvance-corps your-education.primary-school-start-year",
      "apply-to-the-barbados-youthadvance-corps your-education.primary-school-end-year",
      "apply-to-the-barbados-youthadvance-corps your-education.secondary-school-start-year",
      "temp-teacher-application-barbados qualifications.qualification-year",
    ].map((question) => [question, [NOT_A_YEAR]]),
  ),
  "temp-teacher-application-barbados educational-record.education-end-year": [
    BLANK_START_YEAR,
  ],
};

/** Every form has this `service_status` row, or none when null. */
const STATUSES = [
  ["no status row", null],
  ["enabled", ServiceStatus.ENABLED],
  ["disabled", ServiceStatus.DISABLED],
  ["form_disabled", ServiceStatus.FORM_DISABLED],
] as const;

/** A form's contract the way one side serves it; null where it 404s. */
type Contract = (
  formId: string,
  bypassVisibility: boolean,
) => Promise<{ requiresPayment?: boolean } | null>;

interface Side {
  forms: FormDefinitionsService;
  contract: Contract;
}

/**
 * The v1 and v2 `FormDefinitionsService` over the same stubs: every form has
 * `status`'s row (none when null), and no `form_config` processors.
 */
function sides(
  v1Loader: RecipeFileLoaderService,
  v2Loader: RecipeFileLoaderService,
  status: ServiceStatus | null,
): { v1: Side; v2: Side } {
  const serviceStatus = {
    list: async () => (status ? FORMS.map((slug) => ({ slug, status })) : []),
    getStatus: async () => status,
  } as never as ServiceStatusService;
  const formConfig = {
    resolveProcessors: async () => [],
  } as never as FormConfigService;
  const service = (loader: RecipeFileLoaderService) =>
    new FormDefinitionsService(
      new RegistryService({ find: async () => [] } as never),
      loader,
      formConfig,
      serviceStatus,
    );
  const v1 = service(v1Loader);
  const v2 = service(v2Loader);
  return {
    // v1 throws its 404; v2 returns null and the controller 404s.
    v1: {
      forms: v1,
      contract: (formId, bypassVisibility) =>
        v1.findByFormId({ formId, bypassVisibility }).catch((error) => {
          if (error instanceof NotFoundException) return null;
          throw error;
        }),
    },
    v2: {
      forms: v2,
      contract: async (formId, bypassVisibility) =>
        (await v2.findV2ByFormId({ formId, bypassVisibility }))?.served ?? null,
    },
  };
}

/** What the readers that aren't the renderer get for `formId`. */
async function served({ forms, contract }: Side, formId: string) {
  return {
    entry: (await forms.findAll(true)).find((e) => e.formId === formId),
    isPublic: (await forms.findAll(false)).some((e) => e.formId === formId),
    underMaintenance: (await forms.findMaintenanceFormIds()).includes(formId),
    closed: (
      await forms.findClosedFormIds(LONG_AFTER_ANY_CLOSING_DATE)
    ).includes(formId),
    previewGatePasses: (await contract(formId, false)) !== null,
    requiresPayment: (await contract(formId, true))?.requiresPayment,
  };
}

// ── Answers ──────────────────────────────────────────────────────────────

type Entry = Record<string, unknown>;
type Answers = Record<string, Entry | Entry[]>;

/** The day the verdicts are judged on: noon there, as v1 reads the clock. */
const TODAY = "2026-10-04";
const shift = (days: number, years = 0) => {
  const date = new Date(`${TODAY}T00:00:00Z`);
  date.setUTCFullYear(date.getUTCFullYear() + years);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
// Either side of today, weeks and months on, and the ages rules read
// (recipe-converter.spec.ts's draws).
const DATES = [
  ...[-1, 0, 1, 14, 21, 90].map((days) => shift(days)),
  ...[-1, 0, 1].map((days) => shift(days, -25)),
  ...[-8, -12, -18, -40].map((years) => shift(0, years)),
];
// Answers to the patterns and lengths recipes ask for: a name, "yes", a
// year, a National Insurance number, a TAMIS number, a National ID number, a
// postcode and a sentence.
const TEXTS = [
  "x",
  "Jane",
  "yes",
  "2015",
  "123456",
  "1234567890",
  "850101-0001",
  "BB17004",
  "I would like to take part in this programme",
];
// Plain decimals, and the longer forms #106 reads as the number they name.
const NUMBERS = [
  "0",
  "1",
  "2",
  "18",
  "30",
  "2010",
  "2015",
  "2020",
  "2030",
  "1985",
  "1.0",
  "01",
];
const PDF = {
  key: "uploads/test.pdf",
  name: "test.pdf",
  size: 1024,
  type: "application/pdf",
};
const PNG = {
  ...PDF,
  key: "uploads/test.png",
  name: "test.png",
  type: "image/png",
};
const FILES = [[PDF], [PNG], [PDF, PNG], [PNG, PNG]];

/**
 * Draws seeded by the form, so another form or PARITY_FORMS moves none.
 * `v1Options`: `${stepId}.${fieldId}` → the recipe's option values, drawn as
 * well as the conversion's so an option it drops is caught.
 */
function drawsFor(formId: string, v1Options: Map<string, string[]>) {
  let seed = [...formId].reduce(
    (hash, char) => (hash * 31 + char.charCodeAt(0)) % 2_147_483_648,
    407,
  );
  const random = () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
  const pick = <T>(values: readonly T[]): T =>
    values[Math.floor(random() * values.length)] as T;

  const fromV1 = new Map<v2.Question, string[]>();
  /** The answers a citizen can give `q`, none blank. */
  const options = (q: v2.Question): unknown[] => {
    const one = (): unknown[] => {
      switch (q.kind) {
        case "choice": {
          const values = [
            ...new Set([
              ...q.options.map(({ value }) => value),
              ...(fromV1.get(q) ?? []),
            ]),
          ];
          return q.config.selection === "single"
            ? values
            : [...values.map((value) => [value]), values];
        }
        case "boolean":
          return [true, false];
        case "number":
          return NUMBERS;
        case "date":
          return DATES;
        case "time":
          return ["09:00", "17:30"];
        case "email":
          return ["x", "jane@example.com"];
        case "phone":
          return ["x", "+1 246 418 1234"];
        case "file":
          return FILES;
        case "opening-hours":
          return [["Monday 09:00 - 17:00"]];
        default:
          return TEXTS;
      }
    };
    if (q.kind === "hidden" || !q.repeat) return one();
    const most = q.repeat.max ?? 2;
    return one().flatMap((value) => [
      [value],
      Array<unknown>(most).fill(value),
    ]);
  };
  /** Unanswered, blank, or given; a hidden question's is the API's. */
  const answer = (q: v2.Question): unknown => {
    if (q.kind === "hidden") return undefined;
    if (random() < 0.6) return pick(options(q));
    if (q.repeat) return pick([undefined, [], [""]]);
    return ["date", "boolean", "file"].includes(q.kind) ||
      (q.kind === "choice" && q.config.selection === "multiple")
      ? undefined
      : pick([undefined, ""]);
  };
  const questions = (page: PlacedForm["steps"][number]) =>
    page.elements.flatMap((e) => (e.type === "question" ? [e] : []));
  const entry = (page: PlacedForm["steps"][number]) => {
    const values: Entry = {};
    for (const q of questions(page)) {
      const value = answer(q);
      if (value !== undefined) values[v2.effectiveKey(q)] = value;
    }
    return values;
  };

  /** Every page's answers; a repeating page's sometimes left out. */
  const drawn = (definition: PlacedForm): Answers => {
    const answers: Answers = {};
    for (const page of definition.steps) {
      if (questions(page).length === 0) continue;
      const repeat = page.role === "questions" ? page.repeat : undefined;
      if (!repeat) {
        answers[v2.effectiveKey(page)] = entry(page);
        continue;
      }
      const count = pick([undefined, 0, 1, 2, Math.min(repeat.max ?? 3, 3)]);
      if (count !== undefined)
        answers[v2.effectiveKey(page)] = Array.from({ length: count }, () =>
          entry(page),
        );
    }
    return answers;
  };

  /**
   * Drawn answers, then each answer v2 refuses replaced by the question's
   * next option, until v2 takes them all, so stored answers are compared
   * too.
   */
  const repaired = (definition: PlacedForm): Answers => {
    const answers = drawn(definition);
    const pages = new Map(
      definition.steps.map((page) => [v2.effectiveKey(page), page]),
    );
    const tries = new Map<string, number>();
    const retry = (key: string, values: Entry, refused: object, at = key) => {
      for (const q of questions(pages.get(key)!)) {
        const id = v2.effectiveKey(q);
        if (!(id in refused)) continue;
        const n = tries.get(`${at}.${id}`) ?? Math.floor(random() * 100);
        tries.set(`${at}.${id}`, n + 1);
        const all = options(q);
        values[id] = all[n % all.length];
      }
    };
    for (let round = 0; round < 30; round++) {
      const { valid, errors } = evaluateSubmission(definition, answers, {
        today: TODAY,
      });
      if (valid) break;
      for (const [key, refused] of Object.entries(errors)) {
        if (!("instances" in refused)) {
          retry(key, (answers[key] ??= {}) as Entry, refused);
          continue;
        }
        const page = pages.get(key)!;
        const entries = Array.isArray(answers[key]) ? answers[key] : [];
        answers[key] = entries;
        const min = page.role === "questions" ? (page.repeat?.min ?? 0) : 0;
        while (entries.length < min) entries.push(entry(page));
        refused.instances.forEach((messages, i) =>
          retry(key, entries[i]!, messages as object, `${key}#${i}`),
        );
      }
    }
    return answers;
  };

  /**
   * `{}`; answers v2 takes, with each page left out in turn; and drawn
   * answers, some of them repaired.
   */
  return function* answerSets(
    definition: PlacedForm,
  ): Generator<[string, Answers]> {
    for (const [key, q] of questionsByKey(definition))
      fromV1.set(q, v1Options.get(key) ?? []);
    yield ["{}", {}];
    const whole = repaired(definition);
    for (const key of Object.keys(whole)) {
      const { [key]: _left, ...rest } = whole;
      yield [`without ${key}`, rest];
    }
    for (let i = 0; i < 8; i++) yield [`drawn ${i}`, drawn(definition)];
    for (let i = 0; i < 4; i++) yield [`repaired ${i}`, repaired(definition)];
  };
}

/** `${pageKey}.${questionKey}` → the question. */
const questionsByKey = (definition: PlacedForm) =>
  new Map(
    definition.steps.flatMap((page) =>
      page.elements.flatMap((e) =>
        e.type === "question"
          ? [
              [
                `${v2.effectiveKey(page)}.${v2.effectiveKey(e)}`,
                e as v2.Question,
              ] as const,
            ]
          : [],
      ),
    ),
  );

/** `answers` with each answer `to` gives, by its question. */
function eachAnswer(
  definition: PlacedForm,
  answers: Answers,
  to: (q: v2.Question | undefined, value: unknown) => unknown,
): Answers {
  const questions = questionsByKey(definition);
  const entry = (page: string, values: Entry) =>
    Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        to(questions.get(`${page}.${key}`), value),
      ]),
    );
  return Object.fromEntries(
    Object.entries(answers).map(([page, values]) => [
      page,
      Array.isArray(values)
        ? values.map((e) => entry(page, e))
        : entry(page, values),
    ]),
  );
}

/** v1's browser stores a date as its boxes; v2's sends the ISO date (#7). */
const asV1 = (definition: PlacedForm, answers: Answers) =>
  eachAnswer(definition, answers, (q, value) => {
    if (q?.kind !== "date" || typeof value !== "string") return value;
    const [year, month, day] = value.split("-");
    return { day, month, year };
  });

const sortedJson = (value: unknown): string =>
  JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([a], [b]) => a.localeCompare(b)),
        )
      : inner,
  );

/**
 * v1's stored answers as v2 stores them: each parsed by its question's kind
 * (#106), so "01" is 1, a blank answer is left out and so is a page with
 * nothing left, and a date read from its boxes. `parsed` counts the answers
 * that parsing changed, apart from a date's format.
 */
function storedAsV2(
  definition: PlacedForm,
  stored: Answers,
  counts: { parsed: number },
): Answers {
  const kept = eachAnswer(definition, stored, (q, value) => {
    if (!q) return value;
    const raw =
      q.kind === "date" && value && typeof value === "object"
        ? (({ day, month, year }: Record<string, string>) =>
            `${year}-${month}-${day}`)(value as Record<string, string>)
        : value;
    const parsed = parseAnswer(q, raw);
    if (sortedJson(parsed) !== sortedJson(raw)) counts.parsed++;
    return parsed === Invalid ? "(Invalid)" : parsed;
  });
  const left = (values: Entry) =>
    Object.fromEntries(
      Object.entries(values).filter(([, value]) => value !== Missing),
    );
  return Object.fromEntries(
    Object.entries(kept).flatMap(
      ([page, values]): [string, Answers[string]][] => {
        if (Array.isArray(values)) return [[page, values.map(left)]];
        const entry = left(values);
        return Object.keys(entry).length > 0 ? [[page, entry]] : [];
      },
    ),
  );
}

// ── Verdicts ─────────────────────────────────────────────────────────────

interface Verdict {
  status: number;
  /** A 422's messages: `${page}[#entry].${question or _step}` → messages. */
  messages: Map<string, string[]>;
  body?: unknown;
  stored?: Answers;
}

async function verdictOf(
  pipeline: SubmissionPipelineService,
  formId: string,
  values: Answers,
): Promise<Verdict> {
  try {
    const { normalizedValues } = await pipeline.run({
      idempotencyKey: "parity",
      formId,
      values: values as never,
      bypassVisibility: true,
    });
    return {
      status: 201,
      messages: new Map(),
      stored: normalizedValues as Answers,
    };
  } catch (error) {
    if (!(error instanceof HttpException)) throw error;
    const body = error.getResponse() as { errors?: object };
    const messages = new Map<string, string[]>();
    const put = (at: string, errors: object) => {
      for (const [key, list] of Object.entries(errors))
        if (key !== "instances") messages.set(`${at}.${key}`, list);
    };
    if (error.getStatus() === 422)
      for (const [page, errors] of Object.entries(body.errors ?? {})) {
        put(page, errors);
        (errors.instances as object[] | undefined)?.forEach((entry, i) =>
          put(`${page}#${i}`, entry),
        );
      }
    return { status: error.getStatus(), messages, body };
  }
}

/** The messages in `these` that aren't in `those`, each counted. */
const beyond = (these: string[], those: string[]) => {
  const left = [...those];
  return these.filter((message) => {
    const i = left.indexOf(message);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
};

describe("each recipe against its v2 conversion", () => {
  const v1Loader = new RecipeFileLoaderService(RECIPES_ROOT);
  // Never reads the files: it serves only the conversions installed below.
  const v2Loader = new RecipeFileLoaderService();

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, "log").mockImplementation(() => {});
    vi.spyOn(Logger.prototype, "debug").mockImplementation(() => {});
    await v1Loader.loadAll();
    v2Loader.replaceAll(
      new Map(
        FORMS.map((formId) => {
          const recipe = JSON.parse(
            fs.readFileSync(path.join(RECIPES_ROOT, `${formId}.json`), "utf8"),
          ) as ServiceContractRecipe;
          return [
            formId,
            parseV2Definition(convertRecipe(recipe).definition, formId),
          ];
        }),
      ),
    );
  });

  afterAll(() => vi.restoreAllMocks());

  it("has forms to compare, and refuses a PARITY_FORMS name that is no recipe", () => {
    expect(FORMS.length).toBeGreaterThan(0);
    expect(() =>
      formsNamed(`${ALL_FORMS[0]}, no-such-form`),
    ).toThrowErrorMatchingInlineSnapshot(
      `[Error: PARITY_FORMS names no recipe: no-such-form]`,
    );
    expect(formsNamed(` ${ALL_FORMS[1]},${ALL_FORMS[0]}`)).toEqual([
      ALL_FORMS[1],
      ALL_FORMS[0],
    ]);
  });

  describe("as served (#406)", () => {
    it.each(STATUSES)(
      "serves each form the same with %s",
      async (_label, status) => {
        const { v1, v2 } = sides(v1Loader, v2Loader, status);
        const differences = [];
        let listed = 0;
        for (const formId of FORMS) {
          const fromV1 = await served(v1, formId);
          const fromV2 = await served(v2, formId);
          if (fromV1.entry) listed++;
          // As JSON, so a list entry's key out of order counts.
          if (JSON.stringify(fromV1) !== JSON.stringify(fromV2)) {
            differences.push({ formId, fromV1, fromV2 });
          }
        }
        expect(differences).toEqual([]);
        // The admin list holds every form, so each list entry is compared.
        expect(listed).toBe(FORMS.length);
      },
    );
  });

  describe("submitted (#407)", () => {
    it("gives each set of answers the same verdict", async () => {
      const { v1, v2 } = sides(v1Loader, v2Loader, null);
      const drafts = { findById: async () => null } as never;
      const files = { verifySubmissionFiles: async () => ({}) } as never;
      const pipeline = {
        v1: new SubmissionPipelineService(drafts, v1.forms, files),
        v2: new SubmissionPipelineService(drafts, v2.forms, files),
      };
      const differences: string[] = [];
      const used = new Set<string>();
      // The forms with answers both refuse, and with answers both take.
      const refused = new Set<string>();
      const taken = new Set<string>();
      const counts = { parsed: 0 };
      // Pages and questions whose verdicts differ, but for an accepted row.
      const accepted = (
        formId: string,
        at: string,
        fromV1: string[],
        fromV2: string[],
        answers: Answers,
      ) => {
        const page = at.split(/[.#]/)[0]!;
        const question = at.replace(/#\d+/, "");
        const [, n, id] = at.match(/^[^.#]+(?:#(\d+))?(?:\.(.+))?$/)!;
        const held = answers[page];
        const entry = ((n === undefined ? held : (held as Entry[])[+n]) ??
          {}) as Entry;
        for (const key of [`${formId} ${question}`, `${formId} ${page}`])
          for (const [i, row] of (ACCEPTED_DIFFERENCES[key] ?? []).entries()) {
            const only = (these: string[], those: string[], allowed?: RegExp) =>
              beyond(these, those).every((m) => allowed?.test(m) ?? false);
            if (
              (!row.omitted || !(page in answers)) &&
              (row.when?.(id && entry[id], entry) ?? true) &&
              only(fromV1, fromV2, row.v1Only) &&
              only(fromV2, fromV1, row.v2Only)
            ) {
              used.add(`${key} ${i}`);
              return true;
            }
          }
        return false;
      };

      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(`${TODAY}T12:00:00-04:00`));
      try {
        for (const formId of FORMS) {
          const { definition } = (await v2.forms.findV2ByFormId({
            formId,
            bypassVisibility: true,
          }))!;
          const recipe = await v1.forms.findByFormId({
            formId,
            bypassVisibility: true,
          });
          const v1Options = new Map(
            recipe.steps.flatMap((step) =>
              step.elements.map((e) => [
                `${step.stepId}.${e.fieldId}`,
                [
                  ...(e.options ?? []),
                  ...("groups" in e ? (e.groups ?? []) : []).flatMap(
                    (g) => g.options,
                  ),
                ].map(({ value }) => value),
              ]),
            ),
          );
          for (const [label, answers] of drawsFor(
            formId,
            v1Options,
          )(definition)) {
            const fromV1 = await verdictOf(
              pipeline.v1,
              formId,
              asV1(definition, answers),
            );
            const fromV2 = await verdictOf(pipeline.v2, formId, answers);
            const found: string[] = [];
            if (
              [fromV1.status, fromV2.status].some((s) => s !== 201 && s !== 422)
            ) {
              if (sortedJson(fromV1) !== sortedJson(fromV2))
                found.push(
                  `${fromV1.status} ${sortedJson(fromV1.body)} != ${fromV2.status} ${sortedJson(fromV2.body)}`,
                );
            } else {
              if (fromV1.status === 422 && fromV2.status === 422)
                refused.add(formId);
              for (const at of new Set([
                ...fromV1.messages.keys(),
                ...fromV2.messages.keys(),
              ])) {
                const one = fromV1.messages.get(at) ?? [];
                const other = fromV2.messages.get(at) ?? [];
                if (
                  sortedJson(one) !== sortedJson(other) &&
                  !accepted(formId, at, one, other, answers)
                )
                  found.push(
                    `${at}: ${sortedJson(one)} != ${sortedJson(other)}`,
                  );
              }
            }
            if (fromV1.status === 201 && fromV2.status === 201) {
              taken.add(formId);
              const stored = storedAsV2(definition, fromV1.stored!, counts);
              if (sortedJson(stored) !== sortedJson(fromV2.stored))
                found.push(
                  `stored ${sortedJson(stored)} != ${sortedJson(fromV2.stored)}`,
                );
            }
            if (found.length > 0)
              differences.push(
                `${formId} (${label}) ${sortedJson(answers)}: ${found.join("; ")}`,
              );
          }
        }
      } finally {
        vi.useRealTimers();
      }
      expect(differences).toEqual([]);
      // No accepted row is stale.
      expect(
        Object.entries(ACCEPTED_DIFFERENCES).flatMap(([key, rows]) =>
          FORMS.includes(key.split(" ")[0]!)
            ? rows.flatMap((row, i) =>
                used.has(`${key} ${i}`) ? [] : [`${key}: ${row.why}`],
              )
            : [],
        ),
      ).toEqual([]);
      // Each comparison compares something: every form's 422 bodies and its
      // stored answers, and #106's parsing still changes some of v1's.
      expect(FORMS.filter((formId) => !refused.has(formId))).toEqual([]);
      expect(FORMS.filter((formId) => !taken.has(formId))).toEqual([]);
      expect(counts.parsed).toBeGreaterThan(0);
    }, 60_000);
  });
});
