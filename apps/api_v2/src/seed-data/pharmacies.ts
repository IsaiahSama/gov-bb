/**
 * The pharmacy finder's records (#3206), from landing's
 * `find-an-open-pharmacy/-data/pharmacies.json` without its `verification`
 * notes. Landing reads them at request time; its in-code copy stays until the
 * prod cutover, and a landing test checks the two are the same.
 *
 * Each weekday's opening hours are one text field, `hours-mon` to
 * `hours-sun`: `Closed`, or 24-hour ranges separated by commas, such as
 * `08:00-15:00, 18:45-21:00`. A pharmacy whose hours aren't confirmed has
 * none of the seven. `bank-holiday-hours` is the same, and is left out when
 * not known. `lat` and `lon` place it for the distance sort.
 */

import { RecordData } from "../modules/collection";
import type { SeedCollection } from "./collections";
import records from "./pharmacies.json";

const DAYS = [
  ["mon", "Monday"],
  ["tue", "Tuesday"],
  ["wed", "Wednesday"],
  ["thu", "Thursday"],
  ["fri", "Friday"],
  ["sat", "Saturday"],
  ["sun", "Sunday"],
] as const;

export const PHARMACIES: SeedCollection = {
  key: "pharmacies",
  title: "Pharmacies",
  record_key: "slug",
  schema: {
    fields: [
      { key: "slug", label: "Slug", type: "slug" },
      { key: "name", label: "Name", type: "text" },
      {
        key: "type",
        label: "Type (government or private)",
        type: "text",
      },
      {
        key: "ppp-status",
        label:
          "Drug Service participation (participating, not-participating, unconfirmed or not-applicable)",
        type: "text",
      },
      {
        key: "parish",
        label: "Parish (such as St. Michael, or All parishes)",
        type: "text",
      },
      { key: "address", label: "Address", type: "text" },
      { key: "phone", label: "Telephone", type: "text" },
      { key: "phone-extension", label: "Extension", type: "text" },
      {
        key: "additional-phones",
        label: "Other telephone numbers",
        type: "list",
      },
      { key: "whatsapp", label: "WhatsApp ordering number", type: "text" },
      ...DAYS.map(([day, name]) => ({
        key: `hours-${day}`,
        label: `${name} hours (such as 08:00-17:00, or Closed)`,
        type: "text" as const,
      })),
      {
        key: "bank-holiday-hours",
        label: "Bank holiday hours (such as 09:00-12:00, or Closed)",
        type: "text",
      },
      { key: "lat", label: "Latitude", type: "number" },
      { key: "lon", label: "Longitude", type: "number" },
      { key: "routes", label: "Bus routes", type: "text" },
      { key: "notes", label: "Notes", type: "text" },
    ],
  },
  records: RecordData.array().parse(records),
};
