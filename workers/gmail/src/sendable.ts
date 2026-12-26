/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// A draft as the person approving its sending reads it: gmail::drafts::get hands it out, a send
// carries it, and the worker holds it against the draft just before it sends. A draft's message id
// changes whenever the draft does (https://developers.google.com/workspace/gmail/api/guides/drafts).
import { Id } from "connect/service";
import { Schema } from "effect";

import { byPlace, shownAsSaid } from "./led-to.ts";
import { APP, UNREADABLE } from "./links.ts";
import { addressOf, isCountable } from "./people.ts";
import { service } from "./service.ts";
import { addressed, beginning, whole } from "./words.ts";
import type { Line } from "./words.ts";

/** How much of the text a call carries: enough to know the mail by, and never cut by the gate. */
export const ENOUGH = 200;

const Addresses = (what: string) =>
  Schema.Array(Schema.String).annotate({
    description: `${what}, each with the name the mail gives it.`,
  });

export const Sendable = Schema.Struct({
  bcc: Addresses("Blind copies"),
  cc: Addresses("Copies"),
  files: Schema.Array(Schema.String).annotate({
    description:
      "What goes with the text: each file's name, or its type when it has none, and its size.",
  }),
  formatted: Schema.Boolean.annotate({
    description:
      "Whether the mail is more than plain paragraphs, lists and links: it has a style, a colour, a table, a picture or anything else that decides how it looks, or a text most programs do not show. The person is told to open the draft in Gmail before they approve.",
  }),
  from: Schema.NullOr(Schema.String).annotate({
    description:
      "The name and address it is sent from; null when the draft names none.",
  }),
  is_answer: Schema.Boolean.annotate({
    description: "Whether it goes out as an answer to another mail.",
  }),
  links_shown_as: Schema.Array(
    Schema.Struct({
      place: Schema.String,
      shown_as: Schema.NullOr(Schema.String),
    })
  ).annotate({
    description:
      "The links in its HTML from which nobody could tell where they lead: the place, as links_to has it, and the other host or mail address their words name. null where they name none: a mail link that also writes to somebody its words do not say, a name before the host, the base of other links. The person is told of every place among them, and a mail with more of those than one line holds is sent in Gmail.",
  }),
  links_to: Schema.Array(Schema.String).annotate({
    description:
      "Every place the links in its HTML lead to, each once: a web address by its host as a browser takes it, a mail link by everybody it writes to, a tel link whole, and a link of another kind whole after OPENS AN APP. One that cannot be read, or of those two kinds with more than 60 characters, makes the mail formatted. The person is told of the first and how many more there are.",
  }),
  message_id: Id.annotate({
    description: "The draft's message now; it is another after every change.",
  }),
  more_characters: Schema.Int.annotate({
    description: "How many characters of the text come after starts_with.",
  }),
  other_headers: Schema.Array(Schema.String).annotate({
    description:
      "Every other header that is not the technical kind each mail has, such as a request for a read receipt.",
  }),
  other_plain_text: Schema.Boolean.annotate({
    description:
      "Whether mail programs that show no HTML would show other words than starts_with is from. Compared only for a mail that is not formatted; false for one that is.",
  }),
  pictures: Schema.Int.annotate({
    description:
      "How many pictures and other things that are not text its HTML shows.",
  }),
  reply_to: Addresses(
    "Where answers go when not to from; empty when the draft sets none, and Gmail does not say whether it then adds the one of the send-as setting"
  ),
  starts_with: Schema.String.annotate({
    description: `The first ${ENOUGH} characters or so of the text, links with their addresses. In a formatted mail some of it may not be seen by whoever gets it.`,
  }),
  subject: Schema.NullOr(Schema.String),
  to: Addresses("Recipients"),
});
export type Sendable = typeof Sendable.Type;

/** Why a draft has no sendable, so that the person has to send it in Gmail. */
export const NotSendable = Schema.NullOr(
  Schema.Literals([
    "file_unclear",
    "has_hidden_parts",
    "repeated_header",
    "text_left_out",
  ])
).annotate({
  description:
    "Why nothing here can send it, so that the person sends it in Gmail: file_unclear, Gmail does not say what is in a file made of several parts; has_hidden_parts, it has parts only some mail programs show, which hidden_parts names: take them out with gmail::drafts::update, or the person sends it in Gmail; repeated_header, it has a header such as Bcc twice, and programs differ in which counts; text_left_out, Gmail does not give all of its text. null when it can be sent.",
});
export type NotSendable = typeof NotSendable.Type;

const READ =
  "Everything beside account and id is the sendable that gmail::drafts::get gives: the person reads it when approving, and nothing is sent when the draft has it otherwise.";

/** The draft a send names: its id, and what the person knows it by. */
export const ofDraft = {
  ...Sendable.fields,
  account: service.account,
  id: Id.annotate({ description: `The draft's id. ${READ}` }),
};

const listed = (what: string, all: readonly string[]) =>
  all.length === 0 ? undefined : `${what} ${all.map(whole).join(", ")}`;

/** Signs a host or an address is made of; anything with another is put in quotes. */
const BARE = /^[\w.:/@+[\]-]+$/u;

const unquoted = (words: string): string => {
  if (words.startsWith(APP)) {
    return `${APP}${unquoted(words.slice(APP.length))}`;
  }
  return BARE.test(words) || words === UNREADABLE ? words : addressed(words);
};

/**
 * Somebody by their address alone: it decides who gets the mail, and a name beside it does not. An
 * entry that is not surely one person stands whole.
 */
const byAddress = (words: string) => unquoted(addressOf(words));

/** Somebody by name and address, or by their address where there is no room for more. */
const person = (words: string, tight: number) =>
  tight >= 2 ? byAddress(words) : addressed(words);

export const MOST_PLACES = 3;

/** How the places that are not named are said; a formatted mail is one to open already. */
const moreSaid = (count: number, isFormatted: boolean, tight: number) => {
  if (tight >= 1) {
    return `${count} more`;
  }
  const places = `${count} more ${count === 1 ? "place" : "places"}`;
  return isFormatted ? places : `${places}: open the draft`;
};

/** The places nobody could tell from a link, each once with all that is shown instead. */
export const hiddenPlaces = ({ links_shown_as }: Sendable) =>
  byPlace(
    links_shown_as.map(({ place, shown_as }) => ({
      place,
      shownAs: shown_as ?? undefined,
    }))
  );
/** The places no link with other words leads to: those that are named with what the words name. */
export const otherPlaces = ({ links_shown_as, links_to }: Sendable) => {
  const said = new Set(links_shown_as.map(({ place }) => place));
  return links_to.filter((place) => !said.has(place));
};

/**
 * Where the links lead: every place a link's words name otherwise, then the first others whole, and how
 * many more there are.
 */
const linksSaid = (mail: Sendable, tight: number) => {
  const others = hiddenPlaces(mail).map(({ place, shownAs }) =>
    shownAs.length === 0
      ? unquoted(place)
      : `${unquoted(place)} (${shownAsSaid(shownAs, whole, tight >= 1)})`
  );
  const places = otherPlaces(mail);
  const most = tight >= 3 ? 1 : MOST_PLACES;
  const some = places.slice(0, Math.max(most - others.length, 0));
  const named = [...others, ...some.map(unquoted)];
  if (named.length === 0) {
    return;
  }
  const more = places.length - some.length;
  return `LINKS TO ${named.join(", ")}${more > 0 ? ` and ${moreSaid(more, mail.formatted, tight)}` : ""}`;
};

/** Said in every line of such a mail, before anything else. */
export const FORMATTED = {
  ample: "FORMATTED: open the draft in Gmail before you say yes. ",
  short: "FORMATTED: open the draft first. ",
} as const;
const formattedSaid = ({ formatted }: Sendable, tight: number) => {
  if (!formatted) {
    return "";
  }
  return tight >= 1 ? FORMATTED.short : FORMATTED.ample;
};

/** The person opens a formatted mail, where the pictures are. */
const picturesSaid = ({ formatted, pictures }: Sendable, tight: number) =>
  pictures === 0 || (formatted && tight >= 1)
    ? undefined
    : `${pictures} ${pictures === 1 ? "PICTURE" : "PICTURES"}`;

export const OTHER = {
  ample: "OTHER WORDS where a program shows no HTML",
  short: "OTHER plain text",
} as const;

/** The least there is room for: a formatted mail, which the person opens, goes without its text. */
const LEAST = 10;

/** How the text begins; of a formatted mail nobody here can say that it has none. */
const textSaid = (mail: Sendable, most: number) => {
  if (mail.formatted && most <= LEAST) {
    return "it";
  }
  if (mail.starts_with !== "") {
    return beginning(mail.starts_with, mail.more_characters, most);
  }
  return mail.formatted ? "a mail with no text found" : "a mail WITHOUT TEXT";
};

const answersUnset = (isAmple: boolean) =>
  isAmple ? "no reply-to set in the draft" : undefined;

/** Whom the mail goes to, copies and blind copies said as such. */
const everyone = (
  { bcc, cc, to }: Sendable,
  said: (words: string) => string
) => [
  ...to.map(said),
  ...cc.map((each) => `cc ${said(each)}`),
  ...bcc.map((each) => `BCC ${said(each)}`),
];

/** What a send says of the mail, and whom it goes to. */
export const mailLine = (
  verb: string,
  mail: Sendable & { readonly account?: string | undefined },
  when: (tight: number) => string = () => ""
): Line => ({
  account: mail.account,
  bare: everyone(mail, byAddress),
  people: everyone(mail, addressed),
  refused:
    mail.to.length + mail.cc.length + mail.bcc.length === 0
      ? "the mail goes to nobody"
      : undefined,
  says: ({ isAmple, most, people, tight }) =>
    [
      `${formattedSaid(mail, tight)}${verb} ${textSaid(mail, most)} to ${people}${when(tight)}`,
      mail.subject === null
        ? "no subject"
        : `${tight >= 1 ? "re" : "subject"} ${beginning(mail.subject, 0, most)}`,
      mail.from === null ? undefined : `from ${person(mail.from, tight)}`,
      mail.is_answer ? "as an answer" : undefined,
      linksSaid(mail, tight),
      mail.reply_to.length === 0
        ? answersUnset(isAmple)
        : `ANSWERS GO TO ${mail.reply_to.map((each) => person(each, tight)).join(", ")}`,
      picturesSaid(mail, tight),
      mail.other_plain_text ? OTHER[isAmple ? "ample" : "short"] : undefined,
      listed("with", mail.files),
      listed("header", mail.other_headers),
    ]
      .filter((each) => each !== undefined)
      .join(", "),
  tooLong: isCountable(mail)
    ? "too much for one line: send this draft in Gmail"
    : "it holds a recipient that cannot be read as one address: send this draft in Gmail",
});
