// The lines a person approves for what is done on luma.com for them. Each names what the page
// showed them (the event, its host, the ticket, the price, the calendar, the guest) and what the
// call sends besides. The page has to show the same words again right before the step that acts.
import {
  address,
  approvalLine,
  count,
  cut,
  cutSized,
  exact,
  line,
  nothing,
  own,
} from "person-approval/line";
import type { Said } from "person-approval/line";

type Facts = Readonly<Record<string, string | null>>;

/** Every preview's fields of what the page showed, together (no two previews share a field). */
export const fieldsOf = (shows: Readonly<Record<string, Facts>>): Facts =>
  Object.fromEntries(
    Object.values(shows).flatMap((fields) => Object.entries(fields))
  );

interface OnSite {
  readonly account?: string | undefined;
  readonly asked: Readonly<Record<string, string>>;
  readonly shows: Readonly<Record<string, Facts>>;
}

/** What a call holds, by name; what a line did not name is said behind it (`rest`). */
const factsOf = ({ asked, shows }: OnSite) => {
  const page = fieldsOf(shows);
  const named = new Set<string>();
  const say = (
    facts: Facts,
    name: string,
    as: (words: string) => Said
  ): Said => {
    named.add(name);
    const words = facts[name] ?? "";
    return words === "" ? own("(nothing)") : as(words);
  };
  return {
    /** Something the call asked for: nothing where it did not. */
    asks: (name: string, as: (words: string) => Said): Said =>
      asked[name] === undefined ? nothing : say(asked, name, as),
    id: asked.event_id ?? asked.calendar_id,
    /** Something the page may show: nothing where it did not. */
    may: (name: string, as: (words: string) => Said): Said => {
      named.add(name);
      return (page[name] ?? "") === "" ? nothing : say(page, name, as);
    },
    /** Something the page showed. */
    page: (name: string, as: (words: string) => Said = cut): Said =>
      say(page, name, as),
    rest: (): Said => {
      named.add("event_id");
      named.add("calendar_id");
      let all = nothing;
      for (const [name, words] of [
        ...Object.entries(page),
        ...Object.entries(asked),
      ]) {
        if (!named.has(name)) {
          all = line`${all}; ${cut(name)}: ${cut(words ?? "(nothing)")}`;
        }
      }
      return all;
    },
  };
};
type Of = ReturnType<typeof factsOf>;

/** The line of an action: its own sentence, then whatever that did not name. */
const lineOf = (sentence: (of: Of) => Said) => (input: OnSite) => {
  const of = factsOf(input);
  const said = sentence(of);
  return approvalLine(line`${said}${of.rest()}`, {
    account: input.account,
    id: of.id,
  });
};

const tickets = (of: Of) => {
  const many = of.asks("quantity", (given) => {
    const quantity = Number(given);
    return Number.isInteger(quantity)
      ? count(quantity, "ticket")
      : line`${exact(given)} tickets`;
  });
  return many === nothing ? count(1, "ticket") : many;
};

/** The event, with its date where the page says it: two dates of one event have the same name. */
const eventOf = (of: Of) =>
  line`${of.page("event")}${of.may("when", (when) => line` (${exact(when)})`)}`;

/** All its hosts, in the one text the page has for them. */
const hostOf = (of: Of) => of.page("host", cutSized);

const answers = (of: Of) =>
  of.asks("answers", (given) => line`, answering ${cutSized(given)}`);

export const registerLine = lineOf(
  (of) =>
    line`Register for ${eventOf(of)} by ${hostOf(of)}, who see it: ${tickets(of)} ${of.page("ticket")} at ${of.page("price", exact)}, by the button ${of.page("button")}${answers(of)}`
);

export const buyLine = lineOf(
  (of) =>
    line`Pay ${of.page("total", exact)} with the card or Link saved on Luma for ${tickets(of)} ${of.page("ticket")} (${of.page("price", exact)}) to ${eventOf(of)}, by the button ${of.page("button")}${answers(of)}`
);

export const cancelRegistrationLine = lineOf(
  (of) =>
    line`Cancel the registration for ${eventOf(of)} by ${hostOf(of)}, who see it. It says ${of.page("standing")} now. Luma refunds nothing by itself`
);

export const followLine = lineOf(
  (of) =>
    line`Follow the Luma calendar ${of.page("calendar")}, which then emails its new events and may tell its admins. Its button says ${of.page("button")} now`
);

export const unfollowLine = lineOf(
  (of) =>
    line`Unfollow the Luma calendar ${of.page("calendar")}. Its button says ${of.page("button")} now`
);

/** The guest by their address, with what is odd about it; a name, where the page has no address. */
const guestBy = (words: string) =>
  words.includes("@") ? address(words) : exact(words);

export const checkInLine = lineOf((of) => {
  const shown = of.page("guest", guestBy);
  return line`Check ${shown} in at ${eventOf(of)}, found as ${of.asks("guest", guestBy)}`;
});
