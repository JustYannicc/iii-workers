// What somebody typed may be an email, a phone number or a login, or half of one, which no pattern
// tells. So it goes when the console goes on a stream or a shared screen, whatever it is.
import { useBroadcasting } from "iii-effect-ui/react";
import { useState } from "react";

/**
 * How often the console went on a stream while this was drawn. As a `key` it draws a field anew, in
 * the very change that covers the page, and what was typed in it is gone.
 */
export const useStreams = (): number => {
  const live = useBroadcasting();
  const [seen, setSeen] = useState({ live, times: 0 });
  if (seen.live !== live) {
    setSeen({ live, times: live ? seen.times + 1 : seen.times });
  }
  return seen.times;
};

/** What stands in a free text field. */
interface Typed {
  readonly text: string;
  /** What the person gave here went, and nothing is there in its place yet. */
  readonly isGone: boolean;
}

const GONE: Typed = { isGone: true, text: "" };

/**
 * A free text field whose words go with the switch, in the very change that covers the page. `own`:
 * what the field starts with by itself, which is nobody's and stays while it is untouched. `before`:
 * what the person gave in an earlier try, which is not filled in again while the console is on a
 * stream. Neither takes the place of what went: a form that sent that instead would say nothing of it.
 */
export const useTyped = ({
  before,
  own = "",
  stays = false,
}: {
  readonly before?: string | undefined;
  readonly own?: string | undefined;
  /** Nobody's words can stand in it: an address. */
  readonly stays?: boolean | undefined;
}) => {
  const live = useBroadcasting();
  const goes = (text: string) => !stays && text !== "" && text !== own;
  const [wasLive, setWasLive] = useState(live);
  const [held, setHeld] = useState((): Typed => {
    const first = before ?? own;
    return live && goes(first) ? GONE : { isGone: false, text: first };
  });
  if (wasLive !== live) {
    setWasLive(live);
    if (live && goes(held.text)) {
      setHeld(GONE);
    }
  }
  return {
    ...held,
    onText: (text: string) => {
      setHeld(({ isGone }) => ({ isGone: isGone && text.trim() === "", text }));
    },
  };
};

/** The hint in a field whose words went. */
export const TYPE_AGAIN = "Type it again";
