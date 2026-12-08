// vCard files read into contacts: 2.1, 3.0 (RFC 2426) and 4.0 (RFC 6350), as phones, Apple
// Contacts, Outlook and Google write them, item groups' X-ABLabel read as types.
// CATEGORIES are not read: a label needs a group's resource name, which a file does not have.
import type { Draft, Imported, Kind } from "./shared.ts";
import { dayOf, emptyDraft, imported, typeOf } from "./shared.ts";
import type { Property } from "./vcard-lines.ts";
import { cardsOf, partsOf, unescaped } from "./vcard-lines.ts";
import { CHAT_PROPERTIES, VCARD_TYPES } from "./vcard.ts";

interface Context {
  readonly draft: Draft;
  readonly labels: ReadonlyMap<string, string>;
  readonly organizations: Map<string, Record<string, string | undefined>>;
  readonly ungrouped: Map<string, number>;
}

// An item group's X-ABLabel names the type better than TYPE can.
const typeFor = (context: Context, property: Property, kind: Kind) => {
  const label =
    property.group === undefined
      ? undefined
      : typeOf(kind, context.labels.get(property.group));
  return label ?? typeFromParams(kind, property);
};

// The Google type whose vCard types are all given, the most specific first: WORK and CELL make
// workMobile, CELL alone mobile.
const typeFromParams = (kind: Kind, property: Property) => {
  const given = new Set(
    (property.params.get("TYPE") ?? []).map((type) => type.toUpperCase())
  );
  const candidates: (readonly [string, readonly string[]])[] = [
    ...(VCARD_TYPES.get(kind) ?? []),
    ["other", ["OTHER"]] as const,
  ]
    .filter(
      ([, types]) =>
        types.length > 0 && [...types].every((type) => given.has(type))
    )
    .toSorted(([, one], [, other]) => other.length - one.length);
  return candidates[0]?.[0];
};

/** The ORG and TITLE that belong together: the same item group, or the same position. */
const organization = (context: Context, property: Property) => {
  const position = context.ungrouped.get(property.name) ?? 0;
  if (property.group === undefined) {
    context.ungrouped.set(property.name, position + 1);
  }
  const key = property.group ?? `#${position}`;
  const existing = context.organizations.get(key);
  if (existing !== undefined) {
    return existing;
  }
  const created: Record<string, string | undefined> = {};
  context.organizations.set(key, created);
  return created;
};

const textOf = (property: Property) => unescaped(property.value);

// A vCard 4.0 value may be a URI: tel:+1…, mailto:…
const withoutScheme = (value: string, scheme: string | undefined) =>
  scheme !== undefined && value.toLowerCase().startsWith(`${scheme}:`)
    ? value.slice(scheme.length + 1)
    : value;

type Handler = (context: Context, property: Property) => void;

const labelled =
  (
    list: keyof Pick<
      Draft,
      "emails" | "phones" | "websites" | "internet_calls"
    >,
    kind: Kind,
    scheme?: string
  ): Handler =>
  (context, property) => {
    context.draft[list].push({
      type: typeFor(context, property, kind),
      value: withoutScheme(textOf(property), scheme),
    });
  };

const namePart =
  (part: string): Handler =>
  ({ draft }, property) => {
    draft.name[part] = textOf(property);
  };

// IMPP's scheme names the service: xmpp:ada@example.com is Jabber.
const SCHEMES: ReadonlyMap<string, string> = new Map([
  ["aim", "aim"],
  ["gtalk", "googleTalk"],
  ["icq", "icq"],
  ["msnim", "msn"],
  ["qq", "qq"],
  ["skype", "skype"],
  ["xmpp", "jabber"],
  ["ymsgr", "yahoo"],
]);

const impp: Handler = (context, property) => {
  const text = textOf(property);
  const scheme =
    /^(?<scheme>[a-z]+):/iu.exec(text)?.groups?.scheme?.toLowerCase() ?? "";
  if (scheme === "sip") {
    labelled("internet_calls", "sip")(context, property);
    return;
  }
  const service = property.params.get("X-SERVICE-TYPE")?.[0];
  const known = SCHEMES.get(scheme);
  context.draft.chat.push({
    protocol: service === undefined ? known : typeOf("protocol", service),
    type: typeFor(context, property, "chat"),
    username: known === undefined ? text : text.slice(scheme.length + 1),
  });
};

const event =
  (fixed: string | undefined): Handler =>
  (context, property) => {
    const date = dayOf(textOf(property));
    if (date !== undefined) {
      const type = fixed ?? typeFor(context, property, "event");
      context.draft.events.push({ date, type });
    }
  };

// vCard 4.0's RELATED says the relation in TYPE (spouse, child); Google's X-ABRELATEDNAMES in a label.
const relation: Handler = (context, property) => {
  const [stated] = property.params.get("TYPE") ?? [];
  context.draft.relations.push({
    person: textOf(property),
    type: typeFor(context, property, "relation") ?? typeOf("relation", stated),
  });
};

const HANDLERS: ReadonlyMap<string, Handler> = new Map<string, Handler>([
  [
    "N",
    ({ draft }, property) => {
      const [family, given, middle, prefix, suffix] = partsOf(
        property.value,
        ";"
      );
      Object.assign(draft.name, { family, given, middle, prefix, suffix });
    },
  ],
  [
    "NICKNAME",
    ({ draft }, property) => {
      draft.nicknames.push(...partsOf(property.value, ","));
    },
  ],
  ["X-PHONETIC-FIRST-NAME", namePart("phonetic_given")],
  ["X-PHONETIC-MIDDLE-NAME", namePart("phonetic_middle")],
  ["X-PHONETIC-LAST-NAME", namePart("phonetic_family")],
  [
    "SORT-STRING",
    (context, property) => {
      context.draft.file_as = textOf(property);
    },
  ],
  [
    "ORG",
    (context, property) => {
      const [name, ...units] = partsOf(property.value, ";");
      Object.assign(organization(context, property), {
        department: units.filter((unit) => unit !== "").join(", "),
        name,
      });
    },
  ],
  [
    "TITLE",
    (context, property) => {
      organization(context, property).title = textOf(property);
    },
  ],
  ["EMAIL", labelled("emails", "email", "mailto")],
  ["TEL", labelled("phones", "phone", "tel")],
  ["URL", labelled("websites", "website")],
  ["X-SIP", labelled("internet_calls", "sip")],
  ["IMPP", impp],
  [
    "ADR",
    (context, property) => {
      const [box, extended, street, city, region, postal_code, country] =
        partsOf(property.value, ";");
      context.draft.addresses.push({
        city,
        country,
        postal_code,
        region,
        street: [street, extended, box]
          .filter((part) => part !== undefined && part !== "")
          .join("\n"),
        type: typeFor(context, property, "address"),
      });
    },
  ],
  [
    "BDAY",
    ({ draft }, property) => {
      draft.birthday ??= dayOf(textOf(property));
    },
  ],
  ["X-ABDATE", event(undefined)],
  ["ANNIVERSARY", event("anniversary")],
  ["X-ANNIVERSARY", event("anniversary")],
  ["X-ABRELATEDNAMES", relation],
  ["RELATED", relation],
  [
    "NOTE",
    ({ draft }, property) => {
      draft.notes.push(textOf(property));
    },
  ],
  [
    "X-CUSTOM-FIELD",
    (context, property) => {
      const key =
        property.group === undefined
          ? undefined
          : context.labels.get(property.group);
      context.draft.custom_fields.push({
        key: key ?? "Custom field",
        value: textOf(property),
      });
    },
  ],
  ...[...CHAT_PROPERTIES].map(([protocol, name]): [string, Handler] => [
    name,
    (context, property) => {
      context.draft.chat.push({
        protocol,
        type: typeFor(context, property, "chat"),
        username: textOf(property),
      });
    },
  ]),
]);

const draftOf = (properties: readonly Property[]): Draft => {
  const labels = new Map(
    properties.flatMap((property) =>
      property.name === "X-ABLABEL" && property.group !== undefined
        ? [[property.group, textOf(property)] as const]
        : []
    )
  );
  const context: Context = {
    draft: emptyDraft(),
    labels,
    organizations: new Map(),
    ungrouped: new Map(),
  };
  for (const property of properties) {
    HANDLERS.get(property.name)?.(context, property);
  }
  const { draft } = context;
  draft.organizations.push(...context.organizations.values());
  // A card with only a formatted name (FN) keeps it as the given name: Google's names have no
  // field for a whole name.
  const named = Object.values(draft.name).some(
    (part) => (part ?? "").trim() !== ""
  );
  const full = properties.find(({ name }) => name === "FN");
  if (!named && full !== undefined) {
    draft.name.given = textOf(full);
  }
  return draft;
};

/** Every card of a vCard file, and the cards that hold no contact. */
export const importVcard = (text: string): Imported =>
  imported(cardsOf(text).map(draftOf));
