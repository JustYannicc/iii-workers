// CSV headers of every flavour (Google CSV current and older, Outlook CSV from Google and
// Outlook.com), matched whatever their case, and where each column's cells go. No header means two
// things across the flavours, so one table serves them all.
/** Where a column's cells go: a group of cells that make one entry, and the part of it. */
export interface Column {
  readonly group: string;
  readonly field: string;
  readonly label?: string;
}

const single = (
  headers: readonly string[],
  group: string,
  field: string,
  label?: string
) =>
  headers.map(
    (header) =>
      [
        header,
        label === undefined ? { field, group } : { field, group, label },
      ] as const
  );

const SINGLE: ReadonlyMap<string, Column> = new Map([
  ...single(["first name", "given name"], "person#", "given"),
  ...single(["middle name", "additional name"], "person#", "middle"),
  ...single(["last name", "family name"], "person#", "family"),
  // Outlook's Title is the name's prefix; a job's title is Job Title.
  ...single(["name prefix", "title"], "person#", "prefix"),
  ...single(["name suffix", "suffix"], "person#", "suffix"),
  ...single(
    ["phonetic first name", "given name yomi", "given yomi"],
    "person#",
    "phonetic_given"
  ),
  ...single(
    ["phonetic middle name", "additional name yomi"],
    "person#",
    "phonetic_middle"
  ),
  ...single(
    ["phonetic last name", "family name yomi", "surname yomi"],
    "person#",
    "phonetic_family"
  ),
  ...single(["name"], "person#", "full"),
  ...single(["nickname"], "person#", "nickname"),
  ...single(["birthday"], "person#", "birthday"),
  ...single(["notes"], "person#", "notes"),
  ...single(["organization name", "company"], "org#", "name"),
  ...single(["organization title", "job title"], "org#", "title"),
  ...single(["organization department", "department"], "org#", "department"),
  ...single(["email address"], "email#o1", "value"),
  ...single(["email 2 address"], "email#o2", "value"),
  ...single(["email 3 address"], "email#o3", "value"),
  // Two columns, two phones: one group each, or the second would overwrite the first.
  ...single(["primary phone"], "phone#main", "value", "main"),
  ...single(["company main phone"], "phone#companymain", "value", "main"),
  ...single(["home phone"], "phone#home", "value", "home"),
  ...single(["home phone 2"], "phone#home2", "value", "home"),
  ...single(["mobile phone"], "phone#mobile", "value", "mobile"),
  ...single(["pager"], "phone#pager", "value", "pager"),
  ...single(["home fax"], "phone#homefax", "value", "homeFax"),
  ...single(["business phone"], "phone#work", "value", "work"),
  ...single(["business phone 2"], "phone#work2", "value", "work"),
  ...single(["business fax"], "phone#workfax", "value", "workFax"),
  ...single(["other phone"], "phone#other", "value", "other"),
  ...single(["other fax"], "phone#otherfax", "value", "otherFax"),
  ...single(["assistant's phone"], "phone#assistant", "value", "Assistant"),
  ...single(["callback"], "phone#callback", "value", "Callback"),
  ...single(["car phone"], "phone#car", "value", "Car"),
  ...single(["isdn"], "phone#isdn", "value", "ISDN"),
  ...single(["radio phone"], "phone#radio", "value", "Radio"),
  ...single(["tty/tdd phone"], "phone#tty", "value", "TTY/TDD"),
  ...single(["telex"], "phone#telex", "value", "Telex"),
  ...single(["web page"], "website#o1", "value"),
  ...single(["personal web page"], "website#o2", "value", "homePage"),
  ...single(["anniversary"], "event#o", "value", "anniversary"),
  ...single(["spouse"], "relation#spouse", "value", "spouse"),
  ...single(["children"], "relation#child", "value", "child"),
  ...single(["manager's name"], "relation#manager", "value", "manager"),
  ...single(["assistant's name"], "relation#assistant", "value", "assistant"),
  ...single(["referred by"], "relation#referred", "value", "referredBy"),
  ...single(["imaddress"], "im#o", "value"),
  ...[1, 2, 3, 4].flatMap((n) =>
    single([`user ${n}`], `custom#user${n}`, "value", `User ${n}`)
  ),
]);

// Google's numbered columns: E-mail 1 - Value, Address 2 - Postal Code, Organization 1 - Name.
const NUMBERED =
  /^(?<kind>email|phone|address|website|event|relation|custom field|im|organization) (?<n>\d+) - (?<part>.+)$/u;

const KINDS: ReadonlyMap<string, string> = new Map([
  ["custom field", "custom"],
  ["organization", "org"],
]);

const PARTS: ReadonlyMap<string, string> = new Map([
  ["address", "formatted"],
  ["address po box", "pobox"],
  ["city", "city"],
  ["country", "country"],
  ["country/region", "country"],
  ["department", "department"],
  ["extended address", "extended"],
  ["formatted", "formatted"],
  ["label", "label"],
  ["name", "name"],
  ["po box", "pobox"],
  ["postal code", "postal_code"],
  ["region", "region"],
  ["service", "service"],
  ["state", "region"],
  ["street", "street"],
  ["street 2", "street2"],
  ["street 3", "street3"],
  ["title", "title"],
  ["type", "label"],
  ["value", "value"],
]);

// Outlook's address blocks: Home Street, Business City, Other Country/Region.
const BLOCK = /^(?<block>home|business|other) (?<part>.+)$/u;

const BLOCK_TYPES: ReadonlyMap<string, string> = new Map([
  ["business", "work"],
  ["home", "home"],
  ["other", "other"],
]);

/** Where a header's cells go; undefined for columns that are not read. */
export const columnOf = (header: string): Column | undefined => {
  const key = header
    .trim()
    .toLowerCase()
    .replaceAll(/\s+/gu, " ")
    .replace(/^e-mail/u, "email");
  const known = SINGLE.get(key);
  if (known !== undefined) {
    return known;
  }
  const numbered = NUMBERED.exec(key)?.groups;
  if (numbered !== undefined) {
    const { kind = "", n = "", part = "" } = numbered;
    const field = PARTS.get(part);
    const group = `${KINDS.get(kind) ?? kind}#${n}`;
    return field === undefined ? undefined : { field, group };
  }
  const { block = "", part = "" } = BLOCK.exec(key)?.groups ?? {};
  const field = PARTS.get(part);
  const label = BLOCK_TYPES.get(block);
  return field === undefined || label === undefined
    ? undefined
    : { field, group: `address#${block}`, label };
};
