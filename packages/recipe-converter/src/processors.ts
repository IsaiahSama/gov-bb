import {
  classifyRecipientField,
  v2,
  type ServiceContractRecipe,
} from "@govtech-bb/form-types";
import { SCHOOL_EMAILS, SCHOOL_EMAIL_FALLBACK } from "@govtech-bb/registry";
import type { IdMapEntry } from "./convert";
import { only, refuse, type Path } from "./question";

/*
 * A recipe's processors and catchment routing to v2 processors (#31 slice
 * S3, #263), by form-types' v2/processors.ts table:
 *
 * - email: a "stepId.fieldId" recipient becomes `{ answer }`,
 *   `config.mdaEmail` `{ context: "departmentEmail" }`,
 *   `contactDetails.email` `{ contact: "email" }`, a fixed address itself,
 *   and `{ schoolEmail: { var } }` a lookup on the school.
 * - a webhook with a `mapping` becomes `cams`, its paths question ids, and
 *   the recipe's `catchmentRouting` goes on it.
 *
 * Paths read as v1 reads them, so anything v1 would read differently is
 * refused at its path: a path of more than two segments, or one naming no
 * question. So is every other processor and option: a json-logic subject,
 * `catchment.mdaEmail`, a contact detail other than `email`, a generic
 * webhook, payment, opencrvs and spreadsheet, a mapped webhook's delivery
 * settings other than v1's defaults (the connector fixes them) or custom
 * headers (v1 sends them, the connector doesn't), and routing with no
 * mapped webhook to carry it.
 *
 * Owner decision on #9 (9 Dec 2026, with its correction): three recipes
 * send the applicant's receipt to a path naming no question, so v1 sends
 * none. Conversion points it at the email the form asks, or drops it where
 * the form asks none (RECEIPTS).
 */

// The school lookup's table, as `schoolEmail` (packages/expressions) reads it.
const SCHOOL_ENTRIES = Object.entries(SCHOOL_EMAILS).map(([key, value]) => ({
  key,
  value,
}));

// A mapped webhook's delivery settings, where v1 sends what the connector
// does. v1 ignores `url`, `endpoint`, `auth` and `secret` on one, so they
// are dropped.
const CAMS_DEFAULTS: Record<string, unknown> = {
  method: "POST",
  signatureHeader: "X-Webhook-Signature",
  timeoutMs: 10_000,
};

type Config = Record<string, unknown>;

// #9's receipt fixes, by form: the receipt's v1 path and the one it reads
// in v2, or null where the form asks no email and the receipt is dropped.
// #9 fixed a path naming no question, so a fix applies only while it names
// none: once the form asks that question, v1 sends the receipt there, and
// so does v2.
const RECEIPTS: Readonly<Record<string, { from: string; to: string | null }>> =
  {
    "bssee-form-b-defer-examination": {
      from: "parent-guardian-information.guardian-email",
      to: null,
    },
    "community-elder-care-programme-application": {
      from: "recipient-details.email",
      to: "address-and-contact.email",
    },
    "request-assistance-transportation-disabilities": {
      from: "applicant-details.applicant-email",
      to: "applicant-contact-information.email",
    },
  };

/** Converts a recipe's processors, with `ids` the conversion's id map. */
export function convertProcessors(
  recipe: ServiceContractRecipe,
  ids: readonly IdMapEntry[],
): v2.Processor[] {
  // v1 reads two segments, a step and a field; v2 reads the question's id.
  const question = (path: unknown, at: Path): string => {
    const [stepId, fieldId, ...rest] =
      typeof path === "string" ? path.split(".") : [];
    const entry =
      fieldId !== undefined && rest.length === 0
        ? ids.find((e) => e.stepId === stepId && e.fieldId === fieldId)
        : undefined;
    return entry ? entry.id : refuse("path naming no question", at);
  };

  const email = (config: Config, at: Path): v2.Processor => {
    only(config, ["recipientField", "subject", "label"], at);
    const { subject, label } = config as { subject?: unknown; label?: string };
    if (subject !== undefined && typeof subject !== "string")
      refuse("json-logic subject", [...at, "subject"]);
    return {
      type: "email",
      config: {
        recipient: recipient(config.recipientField, [...at, "recipientField"]),
        ...(subject !== undefined && { subject: subject as string }),
        ...(label !== undefined && { label }),
      },
    };
  };

  type Recipient = Extract<
    v2.Processor,
    { type: "email" }
  >["config"]["recipient"];
  const recipient = (field: unknown, at: Path): Recipient => {
    if (typeof field !== "string") {
      // The textbook grant's { schoolEmail: { var: "values.step.field" } }.
      const school = (field as { schoolEmail?: unknown } | null)?.schoolEmail;
      const path = (school as { var?: unknown } | undefined)?.var;
      if (
        Object.keys(field ?? {}).length !== 1 ||
        Object.keys(school ?? {}).length !== 1 ||
        typeof path !== "string" ||
        !path.startsWith("values.")
      )
        return refuse("json-logic recipient", at);
      // v1 looks up a missing answer as "undefined", which is no school, so
      // it sends to the fallback. A lookup of a missing key is missing.
      return {
        op: "lookup",
        args: [
          {
            op: "coalesce",
            args: [{ answer: question(path.slice("values.".length), at) }, ""],
          },
        ],
        entries: SCHOOL_ENTRIES,
        fallback: SCHOOL_EMAIL_FALLBACK,
      };
    }
    switch (classifyRecipientField(field)) {
      case "literal":
        return field;
      // v1 sends any `config.*` to the MDA's address.
      case "config":
        return { context: "departmentEmail" };
      case "contact":
        return field === "contactDetails.email"
          ? { contact: "email" }
          : refuse(field, at);
      case "submitted":
        return { answer: question(field, at) };
      default:
        return refuse(field, at);
    }
  };

  const cams = (config: Config, at: Path): v2.Processor => {
    only(
      config,
      [
        ...Object.keys(CAMS_DEFAULTS),
        "mapping",
        "url",
        "endpoint",
        "auth",
        "secret",
      ],
      at,
    );
    for (const [key, value] of Object.entries(CAMS_DEFAULTS))
      if (key in config && config[key] !== value)
        refuse(`${key} other than v1's default`, [...at, key]);
    const m = [...at, "mapping"];
    const mapping = config.mapping as Config;
    only(
      mapping,
      [
        "programmeCode",
        "mdaCode",
        "programmeShortCode",
        "applicant",
        "excludeSteps",
        "groupByStep",
      ],
      m,
    );
    const applicant = (mapping.applicant ?? {}) as Config;
    only(applicant, ["name", "email", "phone"], [...m, "applicant"]);
    const { programmeCode, mdaCode, programmeShortCode, groupByStep } =
      mapping as {
        programmeCode: string;
        mdaCode?: string;
        programmeShortCode?: string;
        groupByStep?: boolean;
      };
    const excludeSteps = (mapping.excludeSteps ?? []) as string[];
    const routing = recipe.catchmentRouting;
    if (routing)
      only(routing, ["coordinatesField", "parishField"], ["catchmentRouting"]);
    const name = [...m, "applicant", "name"];
    return {
      type: "cams",
      config: {
        programmeCode,
        ...(mdaCode !== undefined && { mdaCode }),
        ...(programmeShortCode !== undefined && { programmeShortCode }),
        applicant: {
          name: Array.isArray(applicant.name)
            ? applicant.name.map((path, k) => question(path, [...name, k]))
            : [question(applicant.name, name)],
          email: question(applicant.email, [...m, "applicant", "email"]),
          phone: question(applicant.phone, [...m, "applicant", "phone"]),
        },
        ...(excludeSteps.length > 0 && { excludeSteps }),
        ...(groupByStep && { groupByStep }),
        ...(routing && {
          catchmentRouting: {
            coordinates: question(routing.coordinatesField, [
              "catchmentRouting",
              "coordinatesField",
            ]),
            parish: question(routing.parishField, [
              "catchmentRouting",
              "parishField",
            ]),
          },
        }),
      },
    };
  };

  // Only while v1's path names no question, as #9 found it.
  const fix = RECEIPTS[recipe.formId];
  const receipt =
    fix && !ids.some((e) => `${e.stepId}.${e.fieldId}` === fix.from)
      ? fix
      : undefined;
  const processors = (recipe.processors ?? []).flatMap((processor, i) => {
    const at = ["processors", i];
    only(processor, ["type", "config"], at);
    let config = (processor.config ?? {}) as Config;
    if (processor.type === "email") {
      if (receipt && config.recipientField === receipt.from) {
        if (receipt.to === null) return [];
        config = { ...config, recipientField: receipt.to };
      }
      return email(config, [...at, "config"]);
    }
    if (processor.type === "webhook" && config.mapping)
      return cams(config, [...at, "config"]);
    return refuse(
      processor.type === "webhook"
        ? "webhook without a mapping"
        : `${String(processor.type)} processor`,
      [...at, "type"],
    );
  });
  if (
    recipe.catchmentRouting &&
    !processors.some(({ type }) => type === "cams")
  )
    refuse("catchmentRouting without a mapped webhook", ["catchmentRouting"]);
  return processors;
}
