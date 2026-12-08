import type { SeedCollection } from "./collections";

/**
 * The Crop Over permit checker's permit details (#3209): what each permit is
 * called, who issues it, how long it takes, the documents it needs and where
 * to apply. Each record is keyed by the permit's id in landing
 * (`business-trade/crop-over-permits/-lib/permits.ts`). Which permits an event
 * needs, and the order they are listed in, stay in landing's code.
 *
 * `urgency` is one of urgent, amber, green or normal. `has-fees` left unset
 * means no fees. `documents` is a `list`, shown in its order. `phone`,
 * `email` and `note` show under `address`: clearing `address` drops the whole
 * "apply in person" block, those three with it. Landing's test
 * `-lib/permit-details.test.ts` checks these records equal its in-code data.
 */
export const CROP_OVER_PERMITS: SeedCollection = {
  key: "crop-over-permits",
  title: "Crop Over event permits",
  record_key: "key",
  schema: {
    fields: [
      { key: "key", label: "Key", type: "slug" },
      { key: "name", label: "Name", type: "text" },
      { key: "agency", label: "Agency", type: "text" },
      { key: "website", label: "Agency website", type: "text" },
      { key: "lead", label: "Lead time", type: "text" },
      {
        key: "urgency",
        label: "Urgency (urgent, amber, green or normal)",
        type: "text",
      },
      { key: "has-fees", label: "Has fees", type: "boolean" },
      { key: "apply-online", label: "Apply online link", type: "text" },
      { key: "address", label: "Address to apply in person", type: "text" },
      { key: "phone", label: "Telephone", type: "text" },
      { key: "email", label: "Email", type: "email" },
      { key: "note", label: "Note on applying in person", type: "text" },
      { key: "documents", label: "Documents and fees", type: "list" },
    ],
  },
  records: [
    {
      key: "venue",
      name: "Venue permit",
      agency: "National Conservation Commission (NCC)",
      website: "https://ncc.gov.bb",
      lead: "Apply first — 3 weeks minimum",
      urgency: "urgent",
      "has-fees": true,
      address: "NCC, Codrington House, Haggatt Hall, St. Michael",
      phone: "(246) 536-0617",
      email: "specialprojectsoffice@ncc.gov.bb",
      documents: [
        "Written request to the NCC General Manager (at least 3 weeks before the event)",
        "Event details — nature of activity, date, time, expected attendance",
        "BPS loud music and public gathering permits (if applicable)",
        "COSCAP copyright licence (if playing recorded music)",
        "Chemical toilet plan (required if over 200 patrons)",
        "Public liability insurance certificate ($100,000 minimum for 100–1,000 patrons)",
        "Fees apply for commercial structures — stages, tents, bars, stalls",
      ],
    },
    {
      key: "place-of-entertainment",
      name: "Place of Public Entertainment licence",
      agency: "Barbados Revenue Authority (BRA) — for the venue owner",
      website: "https://bra.gov.bb",
      lead: "3 weeks (renewed annually)",
      urgency: "amber",
      "has-fees": true,
      "apply-online": "https://publicentertainment.bra.gov.bb/Place",
      address:
        "BRA Public Entertainment Unit, Weymouth Corporate Centre, Spring Garden Highway, St. Michael",
      phone: "(246) 232-2045",
      email: "publicentertainment@bra.gov.bb",
      documents: [
        "Certificate from the Chief Town Planner (planning permission)",
        "Certificate from the Commissioner of Police",
        "Fire safety certificate from the Chief Fire Officer (BFS)",
        "Completed BRA Public Entertainment Portal registration",
        "Licence fee ($200 to $5,000 depending on venue type)",
      ],
    },
    {
      key: "promoter-authorisation",
      name: "Promoter's Authorisation to Stage Public Entertainment",
      agency: "Barbados Revenue Authority (BRA) — for the event promoter",
      website: "https://bra.gov.bb",
      lead: "3 weeks before tickets go on sale",
      urgency: "amber",
      "has-fees": false,
      "apply-online": "https://publicentertainment.bra.gov.bb/Promotion",
      address:
        "BRA Public Entertainment Unit, Weymouth Corporate Centre, Spring Garden Highway, St. Michael",
      phone: "(246) 232-2045",
      email: "publicentertainment@bra.gov.bb",
      documents: [
        "BRA Public Entertainment Portal registration",
        "All outstanding tax returns filed with BRA",
        "Outstanding tax debt settled or instalment agreement in place",
        "TAMIS numbers for DJs, security firms, and concessionaires",
        "Withholding tax paid in full for any non-resident performers",
      ],
    },
    {
      key: "pyrotechnics",
      name: "Pyrotechnics and fireworks permit",
      agency:
        "Ministry of Defence and Security · Barbados Defence Force (BDF) · Barbados Fire Service (BFS)",
      website: "https://defence.gov.bb",
      lead: "Start immediately — longest lead time",
      urgency: "urgent",
      "has-fees": false,
      address:
        "Ministry of Defence and Security, St. Ann's Fort, The Garrison, St. Michael",
      note: "BFS Chief Fire Officer approval also required separately",
      documents: [
        "Application to the Ministry of Defence and Security",
        "Barbados Defence Force (BDF) approval for explosives and pyrotechnics",
        "Customs inspection documents for any imported fireworks",
        "Certified pyrotechnics operator name and credentials",
        "Site plan with safety exclusion zones clearly marked",
        "Separate Chief Fire Officer (BFS) approval for the display",
      ],
    },
    {
      key: "loud-music",
      name: "Loud music permit",
      agency: "Barbados Police Service (BPS)",
      website: "https://police.gov.bb",
      lead: "6 weeks",
      urgency: "amber",
      "has-fees": false,
      address: "BPS Headquarters, Lower Roebuck Street, Bridgetown",
      phone: "(246) 430-7100",
      note: "No public online application available",
      documents: [
        "Written application to BPS Headquarters",
        "Event details — date, time, location, expected attendance",
        "NCC venue approval letter (if event is at a beach or park)",
      ],
    },
    {
      key: "public-gathering",
      name: "Public gathering licence",
      agency: "Barbados Police Service (BPS)",
      website: "https://police.gov.bb",
      lead: "6 weeks",
      urgency: "amber",
      "has-fees": false,
      address: "BPS Headquarters, Lower Roebuck Street, Bridgetown",
      phone: "(246) 430-7100",
      note: "No public online application available",
      documents: [
        "Written application to BPS Headquarters",
        "Event details — date, time, location, expected attendance",
        "Security plan for the event",
      ],
    },
    {
      key: "music-copyright",
      name: "Music copyright (public performance) licence",
      agency: "Copyright Society of Composers, Authors and Publishers (COSCAP)",
      website: "https://coscap.org",
      lead: "2 to 3 weeks",
      urgency: "normal",
      "has-fees": true,
      "apply-online": "https://forms.coscap.org/node/11",
      address: "COSCAP, 11 8th Avenue, Belleville, St. Michael",
      note: "Book an appointment at appointments.coscap.org",
      documents: [
        "Event details — date, expected attendance, and duration",
        "Licence fee payment (based on COSCAP tariff for event size and type)",
      ],
    },
    {
      key: "liquor-licence",
      name: "Special Occasion Liquor Licence",
      agency:
        "Liquor Licence Authority, Dept. of Commerce and Consumer Affairs (DCCA)",
      website: "https://commerce.gov.bb",
      lead: "4 working days",
      urgency: "green",
      "has-fees": true,
      "apply-online": "https://liquorlicence.gov.bb/",
      address: "Liquor Licence Authority, DCCA, Country Road, St. Michael",
      phone: "(246) 535-7011",
      documents: [
        "Online registration at liquorlicence.gov.bb",
        "EZpay+ payment or payment at any post office",
        "Valid email address — certificate is delivered by email",
      ],
    },
    {
      key: "food-handler",
      name: "Food handler's health certificate",
      agency: "Any registered doctor's office in Barbados",
      lead: "Allow a week or two",
      urgency: "amber",
      "has-fees": true,
      address: "Any registered doctor's office in Barbados",
      note: "No central application — each food handler must be seen individually",
      documents: [
        "Health certificate required for each person preparing or handling food",
        "Fees apply at the doctor's office — varies by practice",
        "All certificates must be kept on site during the event",
      ],
    },
    {
      key: "fire-safety",
      name: "Fire safety inspection and certificate",
      agency: "Barbados Fire Service (BFS)",
      website: "https://bfs.gov.bb",
      lead: "5 weeks",
      urgency: "amber",
      "has-fees": true,
      address:
        "BFS Fire Prevention Unit, CMM Emergency Services Complex, Prince Road, St. Michael",
      phone: "(246) 535-7829",
      note: "Contact to schedule an inspection",
      documents: [
        "Site plan showing exits, extinguisher locations, and generator positions",
        "Details of any stages, tents, or temporary electrical installations",
        "Emergency evacuation plan",
        "Inspection fee applies — see BFS fees schedule",
      ],
    },
  ],
};
