// Contacts as files: vCard, Google CSV and Outlook CSV written the way Google Contacts' Export
// writes them, and vCard and CSV files of every common flavour read back into fields a write takes.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import type { ContactFields, PersonDetails } from "../src/contracts/person.ts";
import { ContactFields as Fields } from "../src/contracts/person.ts";
import { exportPeople, importPeople } from "../src/formats.ts";
import { rowsOf } from "../src/formats/csv-read.ts";
import { BOM } from "../src/formats/shared.ts";

const NO_ONE: PersonDetails = {
  addresses: [],
  biographies: [],
  birthdays: [],
  chat: [],
  custom_fields: [],
  emails: [],
  etag: null,
  events: [],
  internet_calls: [],
  labels: [],
  name: null,
  name_parts: null,
  nicknames: [],
  organizations: [],
  phones: [],
  photo_url: null,
  relations: [],
  resource_name: "people/c1",
  websites: [],
};

const PARTS = {
  family: null,
  given: null,
  middle: null,
  phonetic_family: null,
  phonetic_given: null,
  phonetic_middle: null,
  prefix: null,
  suffix: null,
};

const ada: PersonDetails = {
  ...NO_ONE,
  addresses: [
    {
      city: "London",
      country: "United Kingdom",
      formatted: null,
      postal_code: "W1 0AA",
      region: null,
      street: "12 St James's Square\nFlat 2, rear",
      type: "home",
    },
    {
      city: "Ockham",
      country: null,
      formatted: null,
      postal_code: null,
      region: "Surrey",
      street: null,
      type: "Summer house",
    },
  ],
  biographies: [
    {
      content_type: "text_plain",
      value: "Wrote notes; on engines, mostly.\nSee \\ above.",
    },
  ],
  birthdays: [{ date: "--12-10", text: null }],
  chat: [
    { protocol: "jabber", type: "work", username: "ada.chat@example.com" },
    { protocol: "matrix", type: null, username: "@ada:example.com" },
  ],
  custom_fields: [{ key: "Team", value: "Engines, analytical" }],
  emails: [
    { type: "home", value: "ada@example.com" },
    { type: "work", value: "ada.lovelace@example.com" },
    { type: "School", value: "ada.school@example.com" },
    { type: "other", value: "ada.other@example.com" },
  ],
  events: [{ date: "1835-07-08", type: "anniversary" }],
  internet_calls: [{ type: "work", value: "sip:ada@example.com" }],
  labels: ["contactGroups/myContacts", "contactGroups/f1"],
  name: "Ada Lovelace",
  name_parts: {
    ...PARTS,
    family: "Lovelace",
    given: "Ada",
    middle: "Augusta",
    phonetic_given: "AY-da",
    prefix: "Countess",
  },
  nicknames: ["Enchantress of Numbers", "Ada"],
  organizations: [
    { department: "Engines", name: "Analytical Society", title: "Programmer" },
    { department: null, name: "Royal Example", title: "Fellow" },
  ],
  phones: [
    { type: "mobile", value: "+44 20 0000 0001" },
    { type: "workFax", value: "+44 20 0000 0002" },
    { type: "Lab", value: "+44 20 0000 0003" },
    { type: "home", value: "+44 20 0000 0004" },
  ],
  photo_url: "https://example.com/ada.jpg",
  relations: [
    { person: "William King", type: "spouse" },
    { person: "Mina Quill", type: "Tutor" },
  ],
  websites: [
    { type: "homePage", value: "https://example.com/ada" },
    { type: "work", value: "https://example.com/engines?a=1,b=2" },
  ],
};

const GROUPS = new Map([["contactGroups/f1", "Friends; close"]]);

const check = (fields: ContactFields) =>
  Schema.decodeUnknownSync(Fields)(fields);

test("a vCard export read back gives every field it wrote", () => {
  const text = exportPeople([ada], "vcard", GROUPS);
  const { contacts, skipped } = importPeople(text, "vcard");
  assert.deepEqual(skipped, []);
  assert.equal(contacts.length, 1);
  const [contact] = contacts;
  assert.ok(contact !== undefined);
  check(contact);
  assert.deepEqual(contact, {
    addresses: [
      {
        city: "London",
        country: "United Kingdom",
        postal_code: "W1 0AA",
        street: "12 St James's Square\nFlat 2, rear",
        type: "home",
      },
      { city: "Ockham", region: "Surrey", type: "Summer house" },
    ],
    birthday: { day: 10, month: 12 },
    chat: [
      { protocol: "jabber", type: "work", username: "ada.chat@example.com" },
      { protocol: "matrix", username: "@ada:example.com" },
    ],
    custom_fields: [{ key: "Team", value: "Engines, analytical" }],
    emails: [
      { type: "home", value: "ada@example.com" },
      { type: "work", value: "ada.lovelace@example.com" },
      { type: "School", value: "ada.school@example.com" },
      { type: "other", value: "ada.other@example.com" },
    ],
    events: [{ date: { day: 8, month: 7, year: 1835 }, type: "anniversary" }],
    internet_calls: [{ type: "work", value: "sip:ada@example.com" }],
    name: {
      family: "Lovelace",
      given: "Ada",
      middle: "Augusta",
      phonetic_given: "AY-da",
      prefix: "Countess",
    },
    nicknames: ["Enchantress of Numbers", "Ada"],
    notes: "Wrote notes; on engines, mostly.\nSee \\ above.",
    organizations: [
      {
        department: "Engines",
        name: "Analytical Society",
        title: "Programmer",
      },
      { name: "Royal Example", title: "Fellow" },
    ],
    phones: [
      { type: "mobile", value: "+44 20 0000 0001" },
      { type: "workFax", value: "+44 20 0000 0002" },
      { type: "Lab", value: "+44 20 0000 0003" },
      { type: "home", value: "+44 20 0000 0004" },
    ],
    relations: [
      { person: "William King", type: "spouse" },
      { person: "Mina Quill", type: "Tutor" },
    ],
    websites: [
      { type: "homePage", value: "https://example.com/ada" },
      { type: "work", value: "https://example.com/engines?a=1,b=2" },
    ],
  });
});

test("a vCard is 3.0 with escaped values, CRLF line ends and Google's X- properties", () => {
  const text = exportPeople([ada], "vcard", GROUPS);
  assert.ok(
    text.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada Lovelace\r\n")
  );
  assert.ok(text.endsWith("END:VCARD\r\n"));
  assert.ok(!/[^\r]\n/u.test(text), "every line ends in CRLF");
  const unfolded = text.replaceAll("\r\n ", "");
  for (const line of [
    "N:Lovelace;Ada;Augusta;Countess;",
    "NICKNAME:Enchantress of Numbers,Ada",
    "X-PHONETIC-FIRST-NAME:AY-da",
    "item1.ORG:Analytical Society;Engines",
    "item1.TITLE:Programmer",
    "EMAIL;TYPE=INTERNET;TYPE=HOME:ada@example.com",
    "item4.EMAIL;TYPE=INTERNET:ada.other@example.com",
    "item4.X-ABLabel:_$!<Other>!$_",
    "TEL;TYPE=CELL:+44 20 0000 0001",
    "TEL;TYPE=WORK,FAX:+44 20 0000 0002",
    "ADR;TYPE=HOME:;;12 St James's Square\\nFlat 2\\, rear;London;;W1 0AA;United Kingdom",
    "BDAY:--12-10",
    // check-public: allow-next-line a vCard property and a date, not a host
    "X-ABDATE:1835-07-08",
    "X-ABLabel:_$!<Anniversary>!$_",
    "X-ABRELATEDNAMES:William King",
    "X-ABLabel:_$!<Spouse>!$_",
    "X-JABBER;TYPE=WORK:ada.chat@example.com",
    "IMPP;X-SERVICE-TYPE=matrix:@ada:example.com",
    "X-SIP;TYPE=WORK:sip:ada@example.com",
    "X-CUSTOM-FIELD:Engines\\, analytical",
    "NOTE:Wrote notes\\; on engines\\, mostly.\\nSee \\\\ above.",
    "PHOTO;VALUE=uri:https://example.com/ada.jpg",
    "CATEGORIES:Friends\\; close",
  ]) {
    assert.ok(
      unfolded.includes(`${line}\r\n`) || unfolded.includes(`.${line}\r\n`),
      line
    );
  }
  assert.ok(!unfolded.includes("myContacts"), "My Contacts is not a category");
});

test("long lines fold at 75 octets without splitting a character, and unfold again", () => {
  const note = "Größe café 日本語 ".repeat(20).trim();
  const person = { ...ada, biographies: [{ content_type: null, value: note }] };
  const text = exportPeople([person], "vcard", new Map());
  for (const line of text.split("\r\n")) {
    assert.ok(Buffer.byteLength(line) <= 75, line);
    assert.ok(!line.includes("�"));
  }
  assert.ok(text.includes("\r\n "));
  const [contact] = importPeople(text, "vcard").contacts;
  assert.equal(contact?.notes, note);
});

test("vCard 2.1's bare types and quoted-printable values are understood", () => {
  const text = [
    "BEGIN:VCARD",
    "VERSION:2.1",
    "N:Cogsworth;Otto",
    "TEL;CELL;PREF:+44 20 0000 0005",
    "TEL;WORK;FAX:+44 20 0000 0006",
    "TEL;HOME;VOICE:+44 20 0000 0007",
    "EMAIL;INTERNET;WORK:otto@example.com",
    "NOTE;ENCODING=QUOTED-PRINTABLE;CHARSET=UTF-8:Caf=C3=A9 and the difference =",
    "engine",
    "ADR;HOME:;;1 Example Street;London;;;",
    "END:VCARD",
    "",
  ].join("\r\n");
  const { contacts, skipped } = importPeople(text, "vcard");
  assert.deepEqual(skipped, []);
  assert.deepEqual(contacts, [
    {
      addresses: [{ city: "London", street: "1 Example Street", type: "home" }],
      emails: [{ type: "work", value: "otto@example.com" }],
      name: { family: "Cogsworth", given: "Otto" },
      notes: "Café and the difference engine",
      phones: [
        { type: "mobile", value: "+44 20 0000 0005" },
        { type: "workFax", value: "+44 20 0000 0006" },
        { type: "home", value: "+44 20 0000 0007" },
      ],
    },
  ]);
});

test("vCard 4.0's URIs, quoted types, RELATED and ANNIVERSARY are read", () => {
  const text = [
    "BEGIN:VCARD",
    "VERSION:4.0",
    "FN:Wren Holloway",
    'TEL;VALUE=uri;TYPE="work,cell":tel:+1-555-0100',
    "EMAIL;TYPE=home;PREF=1:wren@example.com",
    "BDAY:19061209",
    "ANNIVERSARY:--0601",
    "RELATED;TYPE=spouse;VALUE=text:Vince Holloway",
    "IMPP:xmpp:wren.chat@example.com",
    "IMPP;TYPE=work:sip:wren@example.com",
    "END:VCARD",
  ].join("\n");
  const [contact] = importPeople(text, "vcard").contacts;
  assert.ok(contact !== undefined);
  check(contact);
  assert.deepEqual(contact, {
    birthday: { day: 9, month: 12, year: 1906 },
    chat: [{ protocol: "jabber", username: "wren.chat@example.com" }],
    emails: [{ type: "home", value: "wren@example.com" }],
    events: [{ date: { day: 1, month: 6 }, type: "anniversary" }],
    internet_calls: [{ type: "work", value: "sip:wren@example.com" }],
    name: { given: "Wren Holloway" },
    phones: [{ type: "workMobile", value: "+1-555-0100" }],
    relations: [{ person: "Vince Holloway", type: "spouse" }],
  });
});

test("a card with no name, email or phone is skipped, and the others are kept", () => {
  const text = [
    "BEGIN:VCARD\r\nVERSION:3.0\r\nN:Tester;Alba;;;\r\nEND:VCARD",
    "BEGIN:VCARD\r\nVERSION:3.0\r\nNOTE:Nobody\r\nEMAIL:\r\nEND:VCARD",
    // check-public: allow-next-line a vCard property and a date, not a host
    "BEGIN:VCARD\r\nVERSION:3.0\r\nEMAIL:joan@example.com\r\nBDAY:2001-02-30\r\nEND:VCARD",
  ].join("\r\n");
  const { contacts, skipped } = importPeople(text, "vcard");
  assert.deepEqual(skipped, [{ index: 1, reason: "No name, email or phone." }]);
  assert.deepEqual(contacts, [
    { name: { family: "Tester", given: "Alba" } },
    { emails: [{ value: "joan@example.com" }] },
  ]);
});

test("Google CSV has Google's header, numbered columns for the most entries anyone has", () => {
  const text = exportPeople(
    [ada, { ...NO_ONE, emails: [{ type: null, value: "x@example.com" }] }],
    "google_csv",
    GROUPS
  );
  const [header = [], first = [], second = []] = rowsOf(text);
  assert.deepEqual(header.slice(0, 21), [
    "First Name",
    "Middle Name",
    "Last Name",
    "Phonetic First Name",
    "Phonetic Middle Name",
    "Phonetic Last Name",
    "Name Prefix",
    "Name Suffix",
    "Nickname",
    "File As",
    "Organization Name",
    "Organization Title",
    "Organization Department",
    "Birthday",
    "Notes",
    "Photo",
    "Labels",
    "E-mail 1 - Label",
    "E-mail 1 - Value",
    "E-mail 2 - Label",
    "E-mail 2 - Value",
  ]);
  assert.ok(header.includes("E-mail 4 - Value"));
  assert.ok(!header.includes("E-mail 5 - Value"));
  assert.ok(header.includes("Address 2 - Extended Address"));
  assert.ok(header.includes("IM 2 - Service"));
  const cell = (row: readonly string[], column: string) =>
    row[header.indexOf(column)];
  assert.equal(cell(first, "Labels"), "Friends; close");
  assert.equal(cell(first, "Nickname"), "Enchantress of Numbers ::: Ada");
  assert.equal(cell(first, "Phone 2 - Label"), "Work Fax");
  assert.equal(
    cell(first, "Address 1 - Street"),
    "12 St James's Square\nFlat 2, rear"
  );
  assert.equal(cell(first, "Website 1 - Label"), "Home Page");
  assert.equal(cell(first, "IM 1 - Service"), "Jabber");
  assert.equal(cell(second, "E-mail 1 - Value"), "x@example.com");
  assert.equal(cell(second, "E-mail 2 - Value"), "");
  assert.equal(second.length, header.length);
  // Quoted cells: a newline inside and a comma.
  assert.ok(text.includes('"12 St James\'s Square\nFlat 2, rear"'));
});

test("a Google CSV export read back gives what Google CSV holds", () => {
  const text = exportPeople([ada], "google_csv", GROUPS);
  const { contacts, skipped } = importPeople(text, "csv");
  assert.deepEqual(skipped, []);
  const [contact] = contacts;
  assert.ok(contact !== undefined);
  check(contact);
  // One organization; the rest of the person comes back whole.
  assert.deepEqual(contact.organizations, [
    { department: "Engines", name: "Analytical Society", title: "Programmer" },
  ]);
  assert.deepEqual(contact.phones, ada.phones);
  assert.deepEqual(contact.emails, ada.emails);
  assert.deepEqual(contact.websites, ada.websites);
  assert.deepEqual(contact.relations, ada.relations);
  assert.deepEqual(contact.chat, [
    { protocol: "jabber", type: "work", username: "ada.chat@example.com" },
    { protocol: "matrix", username: "@ada:example.com" },
  ]);
  assert.deepEqual(contact.birthday, { day: 10, month: 12 });
  assert.deepEqual(contact.events, [
    { date: { day: 8, month: 7, year: 1835 }, type: "anniversary" },
  ]);
  assert.deepEqual(contact.custom_fields, ada.custom_fields);
  assert.deepEqual(contact.nicknames, ada.nicknames);
  // File As is not kept by Google's API: the column is there, empty, and never read.
  const [header = [], row = []] = rowsOf(text);
  assert.equal(row[header.indexOf("File As")], "");
  assert.equal(contact.notes, ada.biographies[0]?.value);
  assert.equal(
    contact.addresses?.[0]?.street,
    "12 St James's Square\nFlat 2, rear"
  );
  assert.equal(contact.labels, undefined);
});

test("Outlook CSV has Google's 88 Outlook columns, each entry in its own column", () => {
  const text = exportPeople([ada], "outlook_csv", GROUPS);
  const [header = [], row = []] = rowsOf(text);
  assert.equal(header.length, 88);
  assert.deepEqual(header.slice(0, 5), [
    "First Name",
    "Middle Name",
    "Last Name",
    "Title",
    "Suffix",
  ]);
  assert.equal(header.at(-1), "Categories");
  const cell = (column: string) => row[header.indexOf(column)];
  assert.equal(cell("Title"), "Countess");
  assert.equal(cell("E-mail 3 Address"), "ada.school@example.com");
  assert.equal(cell("Mobile Phone"), "+44 20 0000 0001");
  assert.equal(cell("Business Fax"), "+44 20 0000 0002");
  assert.equal(cell("Other Phone"), "+44 20 0000 0003");
  assert.equal(cell("Home Phone"), "+44 20 0000 0004");
  assert.equal(cell("Home Street"), "12 St James's Square");
  assert.equal(cell("Home Street 2"), "Flat 2, rear");
  assert.equal(cell("Other City"), "Ockham");
  assert.equal(cell("Spouse"), "William King");
  assert.equal(cell("Company"), "Analytical Society");
  assert.equal(cell("Anniversary"), "1835-07-08");
  assert.equal(cell("Categories"), "Friends; close");

  const [contact] = importPeople(text, "csv").contacts;
  assert.ok(contact !== undefined);
  check(contact);
  // In the order of Outlook's columns.
  assert.deepEqual(contact.phones, [
    { type: "home", value: "+44 20 0000 0004" },
    { type: "mobile", value: "+44 20 0000 0001" },
    { type: "workFax", value: "+44 20 0000 0002" },
    { type: "other", value: "+44 20 0000 0003" },
  ]);
  assert.deepEqual(contact.addresses, [
    {
      city: "London",
      country: "United Kingdom",
      postal_code: "W1 0AA",
      street: "12 St James's Square\nFlat 2, rear",
      type: "home",
    },
    { city: "Ockham", region: "Surrey", type: "other" },
  ]);
  assert.deepEqual(contact.relations, [
    { person: "William King", type: "spouse" },
  ]);
});

test("Google's older CSV header, with Type columns and ::: between values, is read", () => {
  const text = [
    "Name,Given Name,Family Name,Group Membership,E-mail 1 - Type,E-mail 1 - Value,Phone 1 - Type,Phone 1 - Value,Organization 1 - Name,Organization 1 - Title,Address 1 - Type,Address 1 - Street,Address 1 - City",
    "Edda Pathwise,Edda,Pathwise,* myContacts ::: Friends,* Home,edda@example.com ::: ed@example.com,Mobile,+31 20 000 0000,Example University,Professor,Work,Example Lane 1,Austin",
    "Only A Name,,,,,,,,,,,,",
  ].join("\n");
  const { contacts, skipped } = importPeople(text, "csv");
  assert.deepEqual(skipped, []);
  assert.deepEqual(contacts, [
    {
      addresses: [{ city: "Austin", street: "Example Lane 1", type: "work" }],
      emails: [
        { type: "home", value: "edda@example.com" },
        { type: "home", value: "ed@example.com" },
      ],
      name: { family: "Pathwise", given: "Edda" },
      organizations: [{ name: "Example University", title: "Professor" }],
      phones: [{ type: "mobile", value: "+31 20 000 0000" }],
    },
    { name: { given: "Only A Name" } },
  ]);
});

test("Outlook.com's CSV with a BOM, any case of header and quoted commas, quotes and breaks", () => {
  const text = [
    `${BOM}first name,LAST NAME,E-mail Address,Mobile Phone,Business Street,Business City,Business Country/Region,Notes,Birthday,Job Title,Company`,
    'Bea,Lindqvist,bea@example.com,+1 555 0101,"1 Example Way, Suite 2",Cambridge,United States,"She said ""hi"",\r\nthen left.",11/7/1939,Professor,"Example Institute, Inc."',
    ",,,,,,,,,,",
    "Nobody,,,,,,,,02/30/1999,,",
    'Kept,,"",,,,,,,,',
  ].join("\r\n");
  const { contacts, skipped } = importPeople(text, "csv");
  assert.deepEqual(skipped, [{ index: 1, reason: "Empty row." }]);
  for (const contact of contacts) {
    check(contact);
  }
  assert.deepEqual(contacts, [
    {
      addresses: [
        {
          city: "Cambridge",
          country: "United States",
          street: "1 Example Way, Suite 2",
          type: "work",
        },
      ],
      birthday: { day: 7, month: 11, year: 1939 },
      emails: [{ value: "bea@example.com" }],
      name: { family: "Lindqvist", given: "Bea" },
      notes: 'She said "hi",\r\nthen left.',
      organizations: [{ name: "Example Institute, Inc.", title: "Professor" }],
      phones: [{ type: "mobile", value: "+1 555 0101" }],
    },
    { name: { given: "Nobody" } },
    { name: { given: "Kept" } },
  ]);
});

test("a row with neither name, email nor phone is skipped with its index", () => {
  const text =
    "First Name,E-mail 1 - Value,Notes\r\nAda,,\r\n,,Just a note\r\n";
  assert.deepEqual(importPeople(text, "csv").skipped, [
    { index: 1, reason: "No name, email or phone." },
  ]);
});

test("CSV cells are parsed as RFC 4180 says, a trailing comma included", () => {
  assert.deepEqual(rowsOf('a,"b,c","d""e"\r\n"f\ng",,\n'), [
    ["a", "b,c", 'd"e'],
    ["f\ng", "", ""],
  ]);
  assert.deepEqual(rowsOf("x,y,"), [["x", "y", ""]]);
});

test("a custom field with an empty value keeps the contact and the field", () => {
  const person = {
    ...NO_ONE,
    custom_fields: [{ key: "Pet", value: "" }],
    name_parts: { ...PARTS, given: "Ada" },
  };
  const vcard = importPeople(
    exportPeople([person], "vcard", new Map()),
    "vcard"
  );
  assert.deepEqual(vcard.skipped, []);
  assert.deepEqual(vcard.contacts[0]?.custom_fields, [
    { key: "Pet", value: "" },
  ]);
  const csv = importPeople(
    "First Name,Custom Field 1 - Label,Custom Field 1 - Value\r\nAda,Pet,\r\n",
    "csv"
  );
  assert.deepEqual(csv.skipped, []);
  assert.deepEqual(csv.contacts[0]?.custom_fields, [{ key: "Pet", value: "" }]);
});

test("Outlook's Primary Phone and Company Main Phone are two phones", () => {
  const text =
    "First Name,Primary Phone,Company Main Phone\r\nAda,+44 20 0000 0010,+44 20 0000 0011\r\n";
  assert.deepEqual(importPeople(text, "csv").contacts[0]?.phones, [
    { type: "main", value: "+44 20 0000 0010" },
    { type: "main", value: "+44 20 0000 0011" },
  ]);
});

test("Apple's year 1604 stands for no year", () => {
  const text = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "N:Lovelace;Ada;;;",
    // check-public: allow-next-line a vCard property and a date, not a host
    "BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-15",
    "item1.X-ABDATE;X-APPLE-OMIT-YEAR=1604:1604-06-01",
    "item1.X-ABLabel:_$!<Anniversary>!$_",
    "END:VCARD",
  ].join("\r\n");
  const [contact] = importPeople(text, "vcard").contacts;
  assert.deepEqual(contact?.birthday, { day: 15, month: 3 });
  assert.deepEqual(contact?.events, [
    { date: { day: 1, month: 6 }, type: "anniversary" },
  ]);
});

test("a card without a name does not get its company or email back as a name", () => {
  const company = {
    ...NO_ONE,
    emails: [{ type: null, value: "office@example.com" }],
    organizations: [{ department: null, name: "Example Works", title: null }],
  };
  const mailOnly = {
    ...NO_ONE,
    emails: [{ type: null, value: "someone@example.com" }],
  };
  const text = exportPeople([company, mailOnly], "vcard", new Map());
  assert.ok(text.includes("FN:Example Works\r\n"));
  assert.ok(text.includes("FN:someone@example.com\r\n"));
  const { contacts } = importPeople(text, "vcard");
  assert.deepEqual(
    contacts.map(({ name }) => name),
    [undefined, undefined]
  );
});

test("a chat service with a colon, semicolon or comma is quoted and read back whole", () => {
  const person = {
    ...NO_ONE,
    chat: [
      { protocol: "my:chat", type: null, username: "ada" },
      { protocol: "a,b;c", type: "home", username: "ada2" },
    ],
    name_parts: { ...PARTS, given: "Ada" },
  };
  const text = exportPeople([person], "vcard", new Map());
  assert.ok(text.includes('IMPP;X-SERVICE-TYPE="my:chat":ada\r\n'));
  assert.deepEqual(importPeople(text, "vcard").contacts[0]?.chat, [
    { protocol: "my:chat", username: "ada" },
    { protocol: "a,b;c", type: "home", username: "ada2" },
  ]);
});

test("a value holding ::: stays whole; only ' ::: ' separates values", () => {
  const text = [
    "First Name,Nickname,Website 1 - Value",
    "Ada,Tri:::ple ::: Ada,https://example.com/a:::b",
  ].join("\r\n");
  const [contact] = importPeople(text, "csv").contacts;
  assert.deepEqual(contact?.nicknames, ["Tri:::ple", "Ada"]);
  assert.deepEqual(contact?.websites, [{ value: "https://example.com/a:::b" }]);
});

const card = (version: string, note: string) =>
  `BEGIN:VCARD\r\nVERSION:${version}\r\nN:Lovelace;Ada\r\n${note}\r\nEND:VCARD\r\n`;

test("2.1 keeps the space a continuation starts with, 3.0 drops it, and base64 text is decoded", () => {
  const encoded = Buffer.from("Grüße, Ada").toString("base64");
  const text = [
    card("2.1", "NOTE:Analytical\r\n engine"),
    card("3.0", "NOTE:Analytical\r\n  engine"),
    card("3.0", `NOTE;ENCODING=b;CHARSET=UTF-8:${encoded}`),
  ].join("");
  const { contacts } = importPeople(text, "vcard");
  assert.deepEqual(
    contacts.map(({ notes }) => notes),
    ["Analytical engine", "Analytical engine", "Grüße, Ada"]
  );
});

test("a second line and a PO box are fields of their own in a file, and come back as such", () => {
  const address = {
    city: "Springfield",
    country: null,
    extended: "Apartment 4",
    formatted: "Example Street 1, Springfield",
    po_box: "12",
    postal_code: null,
    region: null,
    street: "Example Street 1",
    type: "home",
  };
  const people = [{ ...ada, addresses: [address] }];
  const wanted = {
    city: address.city,
    extended: address.extended,
    po_box: address.po_box,
    street: address.street,
    type: address.type,
  };
  const vcard = exportPeople(people, "vcard", GROUPS);
  assert.match(
    vcard,
    /ADR;TYPE=HOME:12;Apartment 4;Example Street 1;Springfield;/u
  );
  assert.deepEqual(importPeople(vcard, "vcard").contacts[0]?.addresses, [
    wanted,
  ]);
  const csv = exportPeople(people, "google_csv", GROUPS);
  assert.deepEqual(importPeople(csv, "csv").contacts[0]?.addresses, [wanted]);
  // Outlook's file has a column for the box, and none for the second line but the street's.
  const outlook = exportPeople(people, "outlook_csv", GROUPS);
  assert.deepEqual(importPeople(outlook, "csv").contacts[0]?.addresses, [
    {
      city: address.city,
      po_box: address.po_box,
      street: "Example Street 1\nApartment 4",
      type: address.type,
    },
  ]);
});
