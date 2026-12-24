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
  mayGo,
  named,
  nothing,
  own,
  shorter,
} from "person-approval/line";
import type { ElseTotals, Said } from "person-approval/line";

import { APP, UNREADABLE } from "./links.ts";
import { addressOf, FORMATTED, MOST_PLACES, OTHER } from "./sendable.ts";
import type { Sendable } from "./sendable.ts";
import { unusualIn } from "./words.ts";

type Mail = Sendable & { readonly account?: string | undefined };

/** What follows the number of characters of a text that was cut. */
const CHARACTERS = shorter(own(" characters"), nothing);
/** How a text begins, and how long all of it is when that is more; `more` is what the call leaves out. */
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
/** Somebody by name and address, or by their address: it decides who gets the mail. */
const person = (words: string) => {
  const address = addressOf(words);
  return mayGo(1, marked(words, exact(words)), marked(address, bare(address)));
};

const placeSaid = (place: string): Said => {
  if (place === UNREADABLE) {
    return own(UNREADABLE);
  }
  return place.startsWith(APP)
    ? line`${own(APP)}${placeSaid(place.slice(APP.length))}`
    : marked(place, bare(place));
};
/** Where the links lead: the first places whole and how many more there are, then all by their number. */
const linksSaid = ({ links_to: places }: Mail) => {
  if (places.length === 0) {
    return;
  }
  const upTo = (most: number, where: Said) => {
    const more = places.length - most;
    return line`LINKS TO ${joined(places.slice(0, most).map(placeSaid))}${more > 0 ? line` and ${more} more${where}` : nothing}`;
  };
  // Where a part has gone, the line ends by saying that there is more in the call.
  const one = upTo(1, nothing);
  return places.length === 1
    ? one
    : mayGo(
        2,
        mayGo(1, upTo(MOST_PLACES, own(" in the whole call")), one),
        line`LINKS TO ${count(places.length, "place")}`
      );
};

/** How the text begins; of a formatted mail nobody here can say that it has none. */
const textSaid = ({ formatted, more_characters, starts_with }: Mail) => {
  if (starts_with !== "") {
    const said = beginning(starts_with, more_characters);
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

const answersSaid = ({ reply_to }: Mail) =>
  reply_to.length === 0
    ? goes(1, own("no reply-to set in the draft"))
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

const mailSaid = (mail: Mail, people: Said) => {
  const { from, other_headers, subject } = mail;
  const opens = shorter(own(FORMATTED.ample), own(FORMATTED.short));
  const re = shorter(own("subject"), own("subject"), own("re"));
  return joined(
    [
      line`${mail.formatted ? opens : nothing}Send ${textSaid(mail)} to ${people}`,
      subject === null
        ? stands(own("no subject"))
        : stands(line`${re} ${beginning(subject)}`),
      stands(from === null ? undefined : line`from ${person(from)}`),
      stands(mail.is_answer ? own("as an answer") : undefined),
      stands(linksSaid(mail)),
      answersSaid(mail),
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

const domainOf = (words: string) => {
  const address = addressOf(words);
  const at = address.lastIndexOf("@");
  return at === -1 ? undefined : address.slice(at + 1).toLowerCase();
};
/** Who is outside the domain the mail is sent from, which only the draft's own sender tells. */
const outsideSaid = (from: string | null, everyone: readonly string[]) => {
  const domain = from === null ? undefined : domainOf(from);
  if (domain === undefined) {
    return nothing;
  }
  const outside = everyone.filter((each) => domainOf(each) !== domain).length;
  // That there is nobody from outside may go: the call holds every address.
  return outside === 0
    ? mayGo(2, line`All at ${bare(domain)}. `)
    : line`${outside} OUTSIDE ${bare(domain)}. `;
};

export const sendLine = (mail: Mail): ElseTotals => {
  const { bcc, cc, from, to } = mail;
  const everyone = [...to, ...cc, ...bcc];
  const unusual = everyone.filter((each) => unusualIn(each).length > 0).length;
  const people = joined([
    ...to.map(person),
    ...cc.map((each) => line`cc ${person(each)}`),
    ...bcc.map((each) => line`BCC ${person(each)}`),
  ]);
  const actsFor = { account: mail.account };
  return elseTotals(approvalLine(mailSaid(mail, people), actsFor), {
    actsFor,
    always: line`${outsideSaid(from, everyone)}${unusual === 0 ? nothing : line`${unusual} WITH UNUSUAL LETTERS. `}${mailSaid(mail, own("them"))}`,
    parts: [
      named(to, "recipient"),
      named(cc, "cc", "cc"),
      named(bcc, "BCC", "BCC"),
    ],
  });
};
