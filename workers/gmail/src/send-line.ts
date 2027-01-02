import { linksPiece } from "google-suite/led-said";
import { APP, UNREADABLE } from "google-suite/link-places";
// The line of a mail sent now. It can go to more people than the line has room for: the person then
// reads how many there are, how many of them are outside the sender's own domain and how many have an
// address that may look like another one. It goes out only once they were shown every one of them. What
// the call holds and may go where room is short is marked so (`mayGo`); all else stands in every form.
import {
  approvalLine,
  bare,
  count,
  cut,
  cutSized,
  elseTotals,
  exact,
  exactList,
  joined,
  line,
  linksNamed,
  mayGo,
  named,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { ElseTotals, Said } from "person-approval/line";

import { withoutQuotes } from "./mime.ts";
import {
  byNumber,
  domainOf,
  everybody,
  isCountable,
  isUnusual,
  onePerson,
  sameForm,
} from "./people.ts";
import type { Person } from "./people.ts";
import {
  draftStart,
  FORMATTED,
  hiddenPlaces,
  MOST_PLACES,
  OTHER,
  otherPlaces,
} from "./sendable.ts";
import type { Sendable } from "./sendable.ts";
import { unusualIn } from "./words.ts";

type Mail = Sendable & { readonly account?: string | undefined };
type Source = "draft" | "written";

/** What follows the number of characters of a text that was cut. */
const CHARACTERS = shorter(own(" characters"), nothing);
/** How a text begins, and how long all of it is when that is more; `more` counts what follows the excerpt. */
const beginning = (starts: string, more = 0) =>
  more === 0
    ? cutSized(starts, CHARACTERS)
    : line`${cut(`${starts}…`)} (${starts.length + more}${CHARACTERS})`;

/** A letter by its number, as `unusualIn` has it: a backslash would stand twice in quotes. */
const BY_NUMBER = /\\u(?:\{(?<long>[0-9a-f]+)\}|(?<short>[0-9a-f]{4}))/gu;
/** Some words whole, and any address in them with unusual letters in usual ones too. */
const marked = (words: string, said: Said) => {
  const unusual = unusualIn(words);
  return unusual.length === 0
    ? said
    : line`${said} (ADDRESS WITH UNUSUAL LETTERS: ${joined(unusual.map((each) => bare(each.replaceAll(BY_NUMBER, "[U+$<long>$<short>]"))))})`;
};
/**
 * Somebody by name and address, or by their address: it decides who gets the mail. An entry that is not
 * surely one person stands whole in every form.
 */
const person = (words: string) => {
  const whole = marked(words, exact(words));
  const one = onePerson(words);
  return one === undefined
    ? whole
    : mayGo(1, whole, marked(one.address, bare(one.address)));
};

const placeSaid = (place: string): Said => {
  if (place === UNREADABLE) {
    return own(UNREADABLE);
  }
  return place.startsWith(APP)
    ? line`${own(APP)}${placeSaid(place.slice(APP.length))}`
    : marked(place, bare(place));
};
/** The domain a mail is sent from, which only the draft's own sender tells. */
const sentFrom = ({ from }: Mail) => {
  const one = from === null ? undefined : onePerson(from);
  return one === undefined ? undefined : domainOf(one);
};
/**
 * Whether a link leads outside the domain the mail is sent from, a host below it counted as inside. One
 * that opens an app or that nobody can read is outside, and so is every one of a draft without one sender.
 */
const leadsOutside = (mail: Mail) => {
  const domain = sentFrom(mail);
  return (place: string) => {
    const written = place.slice(place.lastIndexOf("@") + 1);
    const host = sameForm(written.replace(/:\d+$/u, ""));
    return (
      domain === undefined ||
      place.startsWith(APP) ||
      !(host === domain || host.endsWith(`.${domain}`))
    );
  };
};

/** Every place nobody could tell from its link, in every form of the line; undefined for none. */
const othersSaid = (mail: Mail) =>
  linksPiece({ more: 0, named: hiddenPlaces(mail), some: [] }, placeSaid);

/**
 * Where the links lead: those whose words name another place, then the first others whole, those outside
 * first, and how many more there are.
 */
const linksSaid = (mail: Mail) => {
  const isOutside = leadsOutside(mail);
  const hidden = hiddenPlaces(mail);
  const places = otherPlaces(mail).toSorted(
    (one, other) => Number(isOutside(other)) - Number(isOutside(one))
  );
  const upTo = (most: number, where: Said) =>
    linksPiece(
      {
        more: Math.max(places.length - most, 0),
        named: hidden,
        some: places.slice(0, most),
      },
      placeSaid,
      { andMore: (more) => line` and ${more} more${where}` }
    ) ?? nothing;
  const IN_THE_CALL = own(" in the whole call");
  if (hidden.length > 0) {
    const some = Math.max(MOST_PLACES - hidden.length, 0);
    return mayGo(1, upTo(some, IN_THE_CALL), upTo(0, nothing));
  }
  if (places.length === 0) {
    return;
  }
  // Where a part has gone, the line ends by saying that there is more in the call.
  const one = upTo(1, nothing);
  return places.length === 1
    ? one
    : mayGo(
        2,
        mayGo(1, upTo(MOST_PLACES, IN_THE_CALL), one),
        line`LINKS TO ${count(places.length, "place")}`
      );
};

/** How the text begins; of a formatted mail nobody here can say that it has none. */
const textSaid = ({ formatted, links_to, text }: Mail, source: Source) => {
  if (text !== "") {
    const { start, more } =
      source === "draft" ? draftStart(text) : { start: text, more: 0 };
    const words = beginning(start, more);
    // A draft excerpt alone cannot tell how many links follow.
    const said = links_to.length > 0 || more > 0 ? linksNamed(words) : words;
    return formatted
      ? mayGo(1, said, own("it"))
      : mayGo(2, said, own("a mail"));
  }
  return formatted
    ? own("a mail with no text found")
    : own("a mail WITHOUT TEXT");
};

/** What stands in every form, after a comma; undefined for nothing. */
const stands = (piece: Said | undefined) =>
  piece === undefined ? nothing : line`, ${piece}`;
/** The same for what goes with its comma where there is no room: the call holds it. */
const goes = (round: 1 | 2, piece: Said) => mayGo(round, line`, ${piece}`);

const answersSaid = ({ reply_to }: Mail, unset: Said) =>
  reply_to.length === 0
    ? unset
    : stands(line`ANSWERS GO TO ${joined(reply_to.map(person))}`);

/** The person opens a formatted mail, where the pictures are. */
const picturesSaid = ({ formatted, pictures }: Mail) => {
  if (pictures === 0) {
    return nothing;
  }
  const said = count(pictures, "PICTURE", "PICTURES");
  return formatted ? goes(1, said) : stands(said);
};

const filesSaid = ({ files }: Mail) =>
  files.length === 0
    ? undefined
    : line`with ${mayGo(2, exactList(files), count(files.length, "FILE", "FILES"))}`;

/** What the line says where a mail itself does not say where answers go, with the comma before it. */
const IN_A_DRAFT = goes(1, own("no reply-to set in the draft"));
/** A mail written in the call: the address it is sent from may have one in Gmail's settings. */
const IN_THE_CALL = goes(
  1,
  own("answers go where Gmail's settings say for that address")
);

const mailSaid = (mail: Mail, people: Said, source: Source, links?: Said) => {
  const unset = source === "draft" ? IN_A_DRAFT : IN_THE_CALL;
  const { from, other_headers, subject } = mail;
  const opens = shorter(own(FORMATTED.ample), own(FORMATTED.short));
  const re = shorter(own("subject"), own("subject"), own("re"));
  return joined(
    [
      line`${mail.formatted ? opens : nothing}Send ${textSaid(mail, source)} to ${people}`,
      subject === null
        ? stands(own("no subject"))
        : stands(line`${re} ${beginning(subject)}`),
      stands(from === null ? undefined : line`from ${person(from)}`),
      stands(mail.is_answer ? own("as an answer") : undefined),
      stands(links),
      answersSaid(mail, unset),
      picturesSaid(mail),
      stands(
        mail.other_plain_text
          ? shorter(own(OTHER.ample), own(OTHER.short))
          : undefined
      ),
      stands(filesSaid(mail)),
      stands(
        other_headers.length === 0
          ? undefined
          : line`header ${exactList(other_headers)}`
      ),
    ],
    nothing
  );
};

/** How many are at the domain the mail is sent from, and how many have an address that may look like another. */
const aboutThem = (domain: string | undefined, people: readonly Person[]) => {
  const unusual = people.filter(isUnusual).length;
  const looksLike =
    unusual === 0 ? nothing : line`${unusual} WITH UNUSUAL LETTERS. `;
  if (domain === undefined) {
    return looksLike;
  }
  const inside = people.filter((each) => domainOf(each) === domain).length;
  const outside = people.length - inside;
  // Where there is room, that it is about the people: the places links lead to may stand before it.
  // That there is nobody from outside may go, before the text does: the call holds every address.
  return outside === 0
    ? line`${mayGo(1, line`${shorter(own("Everybody"), own("All"))} at ${bare(domain)}. `)}${looksLike}`
    : line`${inside === 0 ? shorter(own("Nobody"), own("None")) : shorter(count(inside, "person", "people"), line`${inside}`)} at ${bare(domain)}, ${outside} elsewhere. ${looksLike}`;
};

const lineOf = (mail: Mail, source: Source): ElseTotals => {
  const { bcc, cc, links_to, to } = mail;
  const entries = joined([
    ...to.map(person),
    ...cc.map((each) => line`cc ${person(each)}`),
    ...bcc.map((each) => line`BCC ${person(each)}`),
  ]);
  const actsFor = { account: mail.account };
  const full = approvalLine(
    mailSaid(mail, entries, source, linksSaid(mail)),
    actsFor
  );
  if (!isCountable(mail)) {
    // Nobody can be counted, so a mail without room for every entry whole is refused.
    return elseTotals(full, { always: nothing, parts: [] });
  }
  const domain = sentFrom(mail);
  const { all, inBcc, inCc, inTo } = everybody(mail);
  // To be read before any other name: an address that may look like another, then where a link leads
  // outside. Without either, who is outside.
  const isPlaceOutside = leadsOutside(mail);
  const isPersonNext =
    domain !== undefined &&
    !links_to.some(isPlaceOutside) &&
    !all.some(isUnusual);
  const first = new Set(
    all.flatMap((each) =>
      isUnusual(each) || (isPersonNext && domainOf(each) !== domain)
        ? [byNumber(each)]
        : []
    )
  );
  const isFirst = (address: string) => first.has(address);
  // The rest is counted beside it.
  const others = othersSaid(mail);
  const rest = otherPlaces(mail);
  return elseTotals(full, {
    actsFor,
    always: line`${aboutThem(domain, all)}${mailSaid(mail, own("them"), source, others)}`,
    parts: [
      named(inTo.map(byNumber), "person", "people", isFirst),
      named(inCc.map(byNumber), "cc", "cc", isFirst),
      named(inBcc.map(byNumber), "BCC", "BCC", isFirst),
      // Counted here, so the line beside the numbers does not say them again.
      others === undefined
        ? named(rest, "link place", "link places", isPlaceOutside)
        : named(rest, "other link place", "other link places", isPlaceOutside),
    ],
  });
};

/** The line of a draft that is sent. */
export const sendLine = (mail: Mail) => lineOf(mail, "draft");

/** What a call writes that sends a mail of its own: its text whole, and nothing beside it. */
export interface Written {
  readonly account?: string | undefined;
  readonly bcc?: readonly string[] | undefined;
  readonly body: string;
  readonly cc?: readonly string[] | undefined;
  readonly from: string;
  readonly reply_to_message_id?: string | undefined;
  readonly subject: string;
  readonly to: readonly string[];
}

/** The same for a mail that is written in the call itself. */
export const writtenLine = (written: Written) =>
  lineOf(
    {
      account: written.account,
      bcc: (written.bcc ?? []).map(withoutQuotes),
      cc: (written.cc ?? []).map(withoutQuotes),
      files: [],
      formatted: false,
      from: withoutQuotes(written.from),
      is_answer: written.reply_to_message_id !== undefined,
      links_shown_as: [],
      links_to: [],
      message_id: "",
      other_headers: [],
      other_plain_text: false,
      pictures: 0,
      reply_to: [],
      subject: written.subject,
      text: written.body,
      to: written.to.map(withoutQuotes),
    },
    "written"
  );
