import type { Option, v2 } from "@govtech-bb/form-types";
import {
  AccountType,
  Confirmation,
  Country,
  MaritalStatus,
  Nationality,
  Parish,
  PrimarySchool,
  Relationship,
  SecondarySchool,
  Sex,
  Title,
} from "./components";
import {
  idFormatRule,
  NATIONAL_ID_FORMAT,
  NATIONAL_ID_LABEL,
  NATIONAL_INSURANCE_FORMAT,
  POSTCODE_FORMAT,
  TAMIS_FORMAT,
} from "./barbados-id-patterns";
import { DATE_HINT, TELEPHONE_HINT } from "./hints";
import { personNameRule } from "./person-name-pattern";

/*
 * The v2 components (#61), beside the v1 ones until cutover (#14): the API
 * hydrates v1 recipes from REGISTRY_COMPONENTS until then (#35).
 *
 * Each is today's hydrated field in the v2 shape (form-types v2/questions.ts
 * and v2/validation.ts), copied from the v1 components, not from editor_v2's
 * mirror. A rule's id is its v1 key, and the rules keep v1's key order, which
 * decides the message shown first. v2-components.spec.ts checks each against
 * its v1 twin. A component carries no logic: an address lookup's targets are
 * set by the form, on its ref.
 *
 * A choice takes its options from its v1 component, so each list has one
 * source until cutover (#71).
 *
 * Not here: content, which a form writes inline as content blocks (#75),
 * and the `generic-*` components and `blocks/…`, which never enter v2.
 */

const required = (message: string) => ({ value: true, message });

// Each option keeps its v1 value, label and place, and its id is its value
// (questions.ts): the API's parish maps, SCHOOL_EMAILS and past submissions
// read the values.
const options = (list: Option[]): v2.Option[] =>
  list.map(({ label, value }) => ({ id: value, label, value }));

const dropdown = { selection: "single", presentation: "dropdown" } as const;

const minLength = (value: number, message: string): v2.ValidationRule => ({
  id: "minLength",
  type: "minLength",
  value,
  message,
});

const personName = (label: string, isRequired: boolean): v2.Component => ({
  label,
  ...(isRequired && { required: required(`${label} is required`) }),
  validation: [
    minLength(2, `${label} must be at least 2 characters`),
    personNameRule(label),
  ],
  kind: "text",
});

const telephone = (label: string, isRequired: boolean): v2.Component => ({
  label,
  hint: TELEPHONE_HINT,
  ...(isRequired && { required: required(`${label} is required`) }),
  validation: [
    { id: "phone", type: "phone", message: "Enter a valid telephone number" },
  ],
  kind: "phone",
});

export const REGISTRY_COMPONENTS_V2: Readonly<
  Record<`components/${string}`, v2.Component>
> = {
  "components/first-name": personName("First name", true),
  "components/middle-name": personName("Middle name", false),
  "components/last-name": personName("Last name", true),
  "components/name": personName("Name", true),
  "components/address": {
    label: "Address",
    required: required("Address is required"),
    validation: [minLength(5, "Address must be at least 5 characters")],
    kind: "text",
  },
  "components/town": {
    label: "City / Town",
    validation: [minLength(2, "City / Town must be at least 2 characters")],
    kind: "text",
  },
  "components/bank": {
    label: "Bank",
    validation: [minLength(2, "Bank name must be at least 2 characters")],
    kind: "text",
  },
  "components/account-name": {
    label: "Account name",
    validation: [minLength(5, "Account name must be at least 5 characters")],
    kind: "text",
  },
  "components/account-number": {
    label: "Account number",
    validation: [minLength(5, "Account number must be at least 5 characters")],
    kind: "text",
  },
  "components/passport-number": {
    label: "Passport number",
    validation: [minLength(6, "Passport number must be at least 6 characters")],
    kind: "text",
    config: { width: "short" },
  },
  "components/national-id-number": {
    label: NATIONAL_ID_LABEL,
    validation: [idFormatRule(NATIONAL_ID_FORMAT)],
    kind: "text",
    config: { width: "short", mask: NATIONAL_ID_FORMAT.mask },
  },
  "components/national-insurance-number": {
    label: "National Insurance number",
    validation: [idFormatRule(NATIONAL_INSURANCE_FORMAT)],
    kind: "text",
    config: { width: "short", mask: NATIONAL_INSURANCE_FORMAT.mask },
  },
  "components/tamis-number": {
    label: "TAMIS number",
    validation: [
      idFormatRule(TAMIS_FORMAT),
      minLength(10, "TAMIS number must be at least 10 digits"),
      {
        id: "maxLength",
        type: "maxLength",
        value: 15,
        message: "TAMIS number must be 15 digits or fewer",
      },
    ],
    kind: "text",
  },
  "components/postcode": {
    label: "Postcode",
    validation: [idFormatRule(POSTCODE_FORMAT)],
    kind: "text",
    config: { width: "short" },
  },
  "components/email": {
    label: "Email address",
    required: required("Email address is required"),
    validation: [
      {
        id: "email",
        type: "email",
        message: "Please enter a valid email address",
      },
    ],
    kind: "email",
  },
  "components/telephone": telephone("Telephone number", true),
  "components/contact-telephone": telephone("Telephone number", false),
  "components/mobile-telephone": telephone("Mobile telephone", false),
  "components/home-telephone": telephone("Home telephone", false),
  "components/work-telephone": telephone("Work telephone", false),
  "components/fax-number": {
    label: "Fax number",
    validation: [
      {
        id: "phone",
        type: "phone",
        message: "Please enter a valid fax number",
      },
    ],
    kind: "phone",
  },
  "components/additional-details": {
    label: "Additional details",
    kind: "long-text",
  },
  "components/date-of-birth": {
    label: "Date of birth",
    hint: DATE_HINT,
    validation: [
      {
        id: "past",
        type: "dateBefore",
        value: { context: "today" },
        inclusive: false,
        message: "Date of birth must be in the past",
      },
    ],
    kind: "date",
  },
  "components/date": { label: "Date", hint: DATE_HINT, kind: "date" },
  // An amount in Barbados dollars (#3638). The prefix is hidden from screen
  // readers, so the hint names the currency. v1's two-decimals pattern is
  // maxDecimalPlaces, as a v2 number rule sees the number (validation.ts).
  "components/money-bds": {
    label: "Amount",
    hint: "In BDS dollars",
    required: required("Enter the amount"),
    validation: [
      {
        id: "pattern",
        type: "maxDecimalPlaces",
        value: 2,
        message: "Enter the amount as a number, like 1250 or 1250.50",
      },
      {
        id: "min",
        type: "minimum",
        value: 0,
        inclusive: true,
        message: "The amount must be 0 or more",
      },
    ],
    kind: "number",
    config: { width: "short", step: 0.01, prefix: "BDS $" },
  },
  "components/upload-document": {
    label: "Upload document",
    kind: "file",
    config: { multiple: false },
  },
  "components/address-lookup": {
    label: "Address",
    required: required("Address is required"),
    validation: [minLength(5, "Address must be at least 5 characters")],
    kind: "address-lookup",
    config: { width: "long" },
  },
  // Each entry is "Monday 09:00 - 17:00"; open and close must differ (#2358).
  "components/opening-hours": {
    label: "Opening hours",
    hint: 'Select "Add hours" for each day you are open. Open 24 hours? Enter 12:00 AM to 11:59 PM.',
    required: required("Add hours for at least one day"),
    validation: [
      {
        id: "pattern",
        type: "pattern",
        pattern:
          "^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday) (([01]\\d|2[0-3]):[0-5]\\d) - (?!\\2$)([01]\\d|2[0-3]):[0-5]\\d$",
        flags: "u",
        message:
          "Enter an opening and a closing time that are different — for 24 hours, enter 12:00 AM to 11:59 PM",
      },
    ],
    kind: "opening-hours",
  },
  "components/account-type": {
    label: "Account type",
    required: required("Account type is required"),
    kind: "choice",
    options: options(AccountType.options),
    config: { ...dropdown },
  },
  "components/title": {
    label: "Title",
    required: required("Title is required"),
    kind: "choice",
    options: options(Title.options),
    config: { ...dropdown, width: "short" },
  },
  "components/parish": {
    label: "Parish",
    required: required("Parish is required"),
    kind: "choice",
    options: options(Parish.options),
    config: { ...dropdown, width: "long" },
  },
  "components/country": {
    label: "Country",
    required: required("Country is required"),
    kind: "choice",
    options: options(Country.options),
    config: { ...dropdown },
  },
  "components/nationality": {
    label: "Nationality / Citizenship",
    required: required("Nationality is required"),
    kind: "choice",
    options: options(Nationality.options),
    config: { ...dropdown },
  },
  "components/relationship": {
    label: "Relationship",
    required: required("Relationship is required"),
    kind: "choice",
    options: options(Relationship.options),
    config: { ...dropdown },
  },
  "components/marital-status": {
    label: "Marital status",
    required: required("Marital status is required"),
    kind: "choice",
    options: options(MaritalStatus.options),
    config: { ...dropdown },
  },
  "components/primary-school": {
    label: "Primary School",
    required: required("Primary School is required"),
    kind: "choice",
    options: options(PrimarySchool.options),
    config: { ...dropdown, width: "long" },
  },
  "components/secondary-school": {
    label: "Secondary School",
    required: required("Secondary School is required"),
    kind: "choice",
    options: options(SecondarySchool.options),
    config: { ...dropdown, width: "long" },
  },
  // Optional unless a form sets required: v1's `radio: { value: true }` does
  // nothing, as its runner needs a list of values, so it is dropped (#71).
  "components/sex": {
    label: "Sex",
    kind: "choice",
    options: options(Sex.options),
    config: { selection: "single", presentation: "radio" },
  },
  // A one-option checkbox: single, so it answers with its value, or nothing
  // when unticked, as today (questions.ts).
  "components/confirmation": {
    label: "I confirm...",
    required: required("You must confirm the declaration to continue"),
    kind: "choice",
    options: options(Confirmation.options),
    config: { selection: "single", presentation: "checkboxes" },
  },
  // A disclosure that answers whether it is open. Its hint and the questions
  // under it show only while open. It has no review row, as in v1 (#75).
  "components/show-hide": {
    label: "Show / hide",
    kind: "boolean",
    config: { presentation: "disclosure" },
    review: false,
  },
};
