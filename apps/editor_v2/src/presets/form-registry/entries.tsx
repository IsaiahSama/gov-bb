import type { ReactNode } from "react";
import {
  AirplaneTilt,
  Backpack,
  Bank,
  Cake,
  Coins,
  Flag,
  GenderIntersex,
  Globe,
  Heart,
  House,
  IdentificationBadge,
  IdentificationCard,
  Mailbox,
  MapPin,
  MapTrifold,
  PuzzlePiece,
  Student,
  User,
  UserCircle,
  Users,
  UserSquare,
} from "@phosphor-icons/react";
import { defineFormRegistry, defineFormRegistryEntry } from "../../forms/form-registry/definition";
import { group, rule } from "../../forms/form-registry/builders";
import { REGISTRY_COMPONENTS_V2, type v2 } from "../../forms/formats/native/schema/engine";
import { nativeRefQuestion } from "../../forms/formats/native/schema/component-refs";
import { DEFAULT_FILE_TYPES } from "../../forms/fields/file-upload-file-types";
import { demoFormEntry } from "./demo";

/*
 * The insert menu's registry entries (#28). Each component in the registry inserts as a ref to it, so a registry change
 * shows in every form that places it, and an edit in the canvas is an override on the ref (#74). A group inserts
 * several refs. A ref carries no logic: a group's rule is inserted beside it, as form logic.
 */

type Ref = `components/${string}`;

/** The question a ref places, as the canvas holds it. */
const ref = (name: Ref, element: Omit<v2.ComponentRef, "type" | "ref"> = {}) =>
  nativeRefQuestion({ type: "question", ref: name, ...element });

// An address group's lines, worded as the live forms word them
const addressLine1 = ref("components/address", { overrides: { label: "Address line 1" } });

const addressLine2 = ref("components/address", {
  id: "address-line-2",
  overrides: { label: "Address line 2", required: { value: false } },
});

// v2 asks a file question to say which types it takes (#90): it starts with the canvas's File question's
const overrides: Partial<Record<Ref, v2.ComponentRef["overrides"]>> = {
  "components/upload-document": {
    validation: {
      fileTypes: {
        type: "fileTypes",
        value: DEFAULT_FILE_TYPES,
        message: "The file must be a .pdf, .jpg or .png",
      },
    },
  },
};

// How the menu shows a component; one not here is titled from its ref
const about: Partial<
  Record<Ref, { title: string; icon: ReactNode; keywords: string; description: string }>
> = {
  "components/address-lookup": {
    title: "Address lookup",
    icon: <MapPin />,
    keywords: "address, search govbb",
    description: "People search for an address and submit it as a single text answer.",
  },
  "components/opening-hours": {
    title: "Opening hours",
    icon: <House />,
    keywords: "hours, weekly, business govbb",
    description: "People enter opening and closing times for each day they are open.",
  },
  "components/name": {
    title: "Full name",
    icon: <UserCircle />,
    keywords: "name govbb",
    description:
      "People type their whole name in one box. Enough to address someone; to match them against a record, use First, middle and last name.",
  },
  "components/title": {
    title: "Title (Mr, Ms, Dr)",
    icon: <UserSquare />,
    keywords: "mr, mrs, miss, ms, dr govbb",
    description:
      "People pick Mr, Miss, Ms, Mrs or Dr. Only ask for a title when a record needs one: many services don’t.",
  },
  "components/date-of-birth": {
    title: "Date of birth",
    icon: <Cake />,
    keywords: "dob, birthday, age govbb",
    description:
      "People type the day, month and year they were born, which must be in the past. Set a Min age in the block menu if the service has an age limit.",
  },
  "components/sex": {
    title: "Sex",
    icon: <GenderIntersex />,
    keywords: "gender govbb",
    description: "People choose Male or Female. Only ask when the service needs to know.",
  },
  "components/national-id-number": {
    title: "National ID number",
    icon: <IdentificationCard />,
    keywords: "nid, identification, id card govbb",
    description:
      "Most people’s main identifier. The box takes digits only and adds the hyphen (999999-9999).",
  },
  "components/national-insurance-number": {
    title: "National Insurance number",
    icon: <IdentificationBadge />,
    keywords: "nis govbb",
    description:
      "People type their 6-digit National Insurance (NIS) number. The box takes digits only.",
  },
  "components/passport-number": {
    title: "Passport number",
    icon: <AirplaneTilt />,
    keywords: "travel govbb",
    description:
      "For people without a National ID number: offer it instead of the ID, not as well as it. At least 6 characters.",
  },
  "components/tamis-number": {
    title: "TAMIS number",
    icon: <Coins />,
    keywords: "tax govbb",
    description: "People type their TAMIS (tax) number: 10 to 15 digits.",
  },
  "components/parish": {
    title: "Parish",
    icon: <MapPin />,
    keywords: "govbb",
    description:
      "People pick one of the 11 parishes. Ask for the parish on its own when you don’t need a whole address.",
  },
  "components/postcode": {
    title: "Postcode",
    icon: <Mailbox />,
    keywords: "post code, zip govbb",
    description:
      "A Barbados postcode, like BB17004, in a short box; The form checks the format. It starts optional: only require it if the service can’t work without it.",
  },
  "components/country": {
    title: "Country",
    icon: <Globe />,
    keywords: "govbb",
    description: "The team’s country list, with Barbados and the Caribbean first.",
  },
  "components/nationality": {
    title: "Nationality",
    icon: <Flag />,
    keywords: "citizenship govbb",
    description: "The team’s nationality list, with Barbadian and Caribbean nationalities first.",
  },
  "components/relationship": {
    title: "Relationship",
    icon: <Users />,
    keywords: "next of kin govbb",
    description: "The team’s relationship list, including spouse, parent and child.",
  },
  "components/marital-status": {
    title: "Marital status",
    icon: <Heart />,
    keywords: "married govbb",
    description:
      "People pick single, married or divorced. Only ask when the service needs to know.",
  },
  "components/primary-school": {
    title: "Primary school",
    icon: <Backpack />,
    keywords: "school govbb",
    description: "The team’s primary school list for Barbados.",
  },
  "components/secondary-school": {
    title: "Secondary school",
    icon: <Student />,
    keywords: "school govbb",
    description: "The team’s secondary school list for Barbados.",
  },
  "components/account-type": {
    title: "Account type",
    icon: <Bank />,
    keywords: "bank, savings govbb",
    description: "People pick checking, savings, business or joint for a bank account.",
  },
};

export const addressCountryEntry = defineFormRegistryEntry({
  scope: "fragment",
  key: "GOVBB_ADDRESS_COUNTRY",
  version: 1,
  title: "Address with country",
  icon: <MapTrifold />,
  keywords: "street, home, abroad, overseas govbb",
  description:
    "A reusable group of two address lines and country, with parish and postcode shown when Barbados is selected. Edit the inserted questions and conditions for this form.",
  // The existing shortcut ends at its visible rule, without an extra empty content block.
  trailingParagraph: false,
  blocks: group(
    addressLine1,
    addressLine2,
    ref("components/country"),
    ref("components/parish", {
      visible: false,
      layout: { under: { question: "country", option: "barbados" } },
    }),
    ref("components/postcode", {
      visible: false,
      layout: { under: { question: "country", option: "barbados" } },
    }),
    rule({
      id: "barbados-address-rule",
      rules: [
        {
          id: "show-barbados-address",
          when: { op: "selected", question: "country", option: "barbados" },
          actions: [
            {
              type: "setVisible",
              targets: ["parish", "postcode"],
              value: true,
            },
          ],
        },
      ],
    }),
  ),
});

/** The groups, then every registry component. */
export const govbbFormRegistryEntries = [
  defineFormRegistryEntry({
    scope: "fragment",
    key: "GOVBB_NAME",
    version: 1,
    title: "First, middle and last name",
    icon: <User />,
    keywords: "name, given name, surname govbb",
    description:
      "A reusable group of first name, middle name(s) and last name questions. Delete any question the service does not need.",
    blocks: group(
      ref("components/first-name"),
      ref("components/middle-name"),
      ref("components/last-name"),
    ),
  }),
  defineFormRegistryEntry({
    scope: "fragment",
    key: "GOVBB_ADDRESS",
    version: 1,
    title: "Barbados address",
    icon: <House />,
    keywords: "street, home govbb",
    description:
      "A reusable group of two address lines, parish and postcode. Line 2 and postcode start optional. Edit each question for this form.",
    blocks: group(addressLine1, addressLine2, ref("components/parish"), ref("components/postcode")),
  }),
  addressCountryEntry,
  // SAFETY: the registry's keys are its refs.
  ...(Object.keys(REGISTRY_COMPONENTS_V2) as Ref[]).map((key) =>
    defineFormRegistryEntry({
      scope: "fragment",
      key,
      version: 1,
      // "components/contact-telephone" is "Contact telephone": two components can share a label
      title: key[11]!.toUpperCase() + key.slice(12).replaceAll("-", " "),
      icon: <PuzzlePiece />,
      keywords: "govbb",
      description: `The registry’s “${String(REGISTRY_COMPONENTS_V2[key]!.label)}” question. Changes you make stay in this form; the rest follows the registry.`,
      ...about[key],
      blocks: group(ref(key, { overrides: overrides[key] })),
    }),
  ),
].map((entry) =>
  defineFormRegistryEntry({
    ...entry,
    foldedQuestions: entry.blocks
      .filter((block) => block.type === "question" && (block.options?.length ?? 0) > 20)
      .map((block) => block.id),
  }),
);

export const govbbFormRegistry = defineFormRegistry([...govbbFormRegistryEntries, demoFormEntry]);
