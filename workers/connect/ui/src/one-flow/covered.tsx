// How an account's emails and phone numbers are drawn, everywhere on the page: covered until somebody
// points at them, beside what stands readable for the account.
import { Private } from "iii-effect-ui/react";
import { Fragment } from "react";

import type { Called } from "../called.ts";
import { personalParts, whatIs } from "../personal.ts";

/**
 * A line or sentence with what is personal in it covered. `called`: the account it is about, whose
 * tag tells a screen reader which one it is.
 */
export const Covered = ({
  called,
  text,
}: {
  readonly called?: Called | undefined;
  readonly text: string;
}) => {
  const parts = personalParts(text, called?.made);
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

/** An account's emails and phone numbers, each under its cover. */
export const AccountDetails = ({ called }: { readonly called: Called }) =>
  called.details.map((detail) => (
    <Private
      key={detail}
      of={called.tag}
      room="long"
      value={detail}
      what={whatIs(detail)}
    />
  ));

/** An account in a dialog or a list: what stands readable for it, and its details beside that. */
export const AccountName = ({ called }: { readonly called: Called }) => (
  <span className="inline-flex max-w-full flex-wrap items-center gap-x-2">
    <span className="min-w-0">{called.tag}</span>
    <AccountDetails called={called} />
  </span>
);
