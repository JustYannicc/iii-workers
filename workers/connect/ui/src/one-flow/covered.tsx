// How an account's emails and phone numbers are drawn, everywhere on the page: readable on a console of
// one's own; on a stream or a shared screen under a cover, beside what stands readable for the account.
import { Private, useBroadcasting } from "iii-effect-ui/react";
import { Fragment } from "react";

import type { Called } from "../called.ts";
import { personalParts, whatIs } from "../personal.ts";

interface CoveredText {
  /** The account it is about, whose tag tells a screen reader which one it is. */
  readonly called?: Called | undefined;
  readonly text: string;
}

const UnderCovers = ({ called, text }: CoveredText) => {
  const parts = personalParts(text, called?.made, called?.words);
  // A sentence that ends on a cover needs no full stop: it would stand alone behind the box.
  const shown =
    parts.at(-1)?.text === "." && parts.at(-2)?.what !== undefined
      ? parts.slice(0, -1)
      : parts;
  // A piece's place in the text tells it from another that reads the same.
  let at = 0;
  return shown.map((part) => {
    const key = at;
    at += part.text.length;
    return part.what === undefined ? (
      <Fragment key={key}>{part.text}</Fragment>
    ) : (
      <Private
        key={key}
        room="long"
        value={part.text}
        what={part.what}
        {...(called === undefined ? {} : { of: called.tag })}
      />
    );
  });
};

/** A line or sentence: live with what is personal in it covered. */
export const Covered = (line: CoveredText) =>
  useBroadcasting() ? <UnderCovers {...line} /> : line.text;

/** What stands beside an account's name; live its emails and phone numbers, each under its cover. */
export const AccountDetails = ({ called }: { readonly called: Called }) => {
  const live = useBroadcasting();
  return called.details.map((detail) =>
    live ? (
      <Private
        key={detail}
        of={called.tag}
        room="long"
        value={detail}
        what={whatIs(detail)}
      />
    ) : (
      <span className="min-w-0 wrap-anywhere" key={detail}>
        {detail}
      </span>
    )
  );
};

/** An account in a dialog or a list: what stands readable for it, and its details beside that. */
export const AccountName = ({ called }: { readonly called: Called }) => (
  <span className="inline-flex max-w-full flex-wrap items-center gap-x-2">
    <span className="min-w-0">{called.tag}</span>
    <AccountDetails called={called} />
  </span>
);
