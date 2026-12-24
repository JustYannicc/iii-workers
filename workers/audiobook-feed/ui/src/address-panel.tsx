// What a button for an address leaves behind: the address, shown this once with a button to copy it
// again, or why there is none; and the question asked before one is replaced or closed.
import { CopyButton } from "console-blocks/copy-button";
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Input } from "console-blocks/ui/input";
import { useAtom, useAtomValue } from "iii-effect-ui/react";
import { useRef } from "react";

import { homeOf, useAddresses } from "./addresses.ts";
import {
  afterCopy,
  given,
  keyOf,
  problem,
  question,
  without,
} from "./state.ts";
import type { Feed, Given, Question } from "./state.ts";

/** What the panel says beside the address, by how its copy went. */
const COPY_WORDS: Readonly<Record<Given["copy"], string>> = {
  copied:
    "Address copied. In your podcast app, add a podcast by its address and paste it. It is shown only this once.",
  earlier:
    "You copied another address after this one. Copy this one again before you paste it. It is shown only this once.",
  making: "Copying the address…",
  moved:
    "The private address was changed, so this address is a new one. Copy it again before you paste it. It is shown only this once.",
  refused:
    "The address is ready, but your browser didn’t copy it. Copy it here, then paste it in your podcast app. It is shown only this once.",
};

/** The address just made for this feed, until the person puts it away. */
export const NewAddress = ({ feed }: { readonly feed: Feed }) => {
  const [all, setAll] = useAtom(given);
  const shown = all.get(keyOf(feed));
  if (shown === undefined) {
    return null;
  }
  return (
    <div className="bg-muted flex flex-col gap-2 rounded-lg p-3">
      <p className="text-sm text-pretty">{COPY_WORDS[shown.copy]}</p>
      <div className="flex items-center gap-2">
        <Input
          aria-label={`Address of ${feed.title}`}
          autoComplete="off"
          className="min-w-0 flex-1"
          onFocus={(event) => {
            event.target.select();
          }}
          readOnly
          value={shown.address}
        />
        <CopyButton
          label="Copy the address again"
          onCopied={() => {
            setAll((now) => afterCopy(now, keyOf(feed), true));
          }}
          value={shown.address}
        />
        <Button
          aria-label={`Done with the address of ${feed.title}`}
          onClick={() => {
            homeOf(feed)?.focus();
            setAll((now) => without(now, [keyOf(feed)]));
          }}
          size="sm"
          variant="outline"
        >
          Done
        </Button>
      </div>
    </div>
  );
};

/** Why the last try for this feed failed, unless its question is open and says so. */
export const AddressProblem = ({ feed }: { readonly feed: Feed }) => {
  const last = useAtomValue(problem);
  const asked = useAtomValue(question);
  return last !== undefined &&
    asked === undefined &&
    keyOf(last.feed) === keyOf(feed) ? (
    <p className="text-destructive text-sm text-pretty" role="alert">
      {last.text}
    </p>
  ) : null;
};

const named = ({ asin, title }: Feed) =>
  asin === undefined ? title : `“${title}”`;

/** What each question says; the button says what pressing it does. */
const wordsFor = ({ about, feed }: Question) => {
  if (about === "first") {
    return {
      button: "Make and copy",
      text: "Your podcast app then lists every book here, and each new one as it is added. Anyone who has this address can open all of them, so keep it to yourself.",
      title: `Make one address for ${named(feed)}?`,
    };
  }
  return about === "replace"
    ? {
        button: "Replace and copy",
        text: "It has an address already, and the new one replaces it. A podcast app that uses the old address can’t load this feed any more until you add the new address there.",
        title: `Replace the address of ${named(feed)}?`,
      }
    : {
        button: "Close address",
        text: "Podcast apps that use it can’t load this feed any more. You can make a new address whenever you want.",
        title: `Close the address of ${named(feed)}?`,
      };
};

/** The question before an address is replaced or closed, or one is made for every book. */
export const AddressQuestion = () => {
  const [asked, setAsked] = useAtom(question);
  const last = useAtomValue(problem);
  const { busy, copy, shut } = useAddresses();
  // Whether its button was pressed: Close address goes with the address it closed.
  const isAnswered = useRef(false);
  if (asked === undefined) {
    return null;
  }
  const { about, feed } = asked;
  const { button, text, title } = wordsFor(asked);
  const close = () => {
    if (!busy) {
      isAnswered.current = false;
      setAsked(undefined);
    }
  };
  return (
    <Dialog
      finalFocus={() => homeOf(feed, about === "close" && !isAnswered.current)}
      footer={
        <>
          <Button disabled={busy} onClick={close} variant="ghost">
            Cancel
          </Button>
          <Button
            disabled={busy}
            focusableWhenDisabled
            onClick={(event) => {
              isAnswered.current = true;
              void (about === "close"
                ? shut(feed)
                : copy(feed, about === "replace", event.currentTarget));
            }}
            variant={about === "first" ? "default" : "destructive"}
          >
            {button}
          </Button>
        </>
      }
      onClose={close}
      open
      title={title}
    >
      <p className="text-pretty">{text}</p>
      {last !== undefined && keyOf(last.feed) === keyOf(feed) ? (
        <p className="text-destructive text-pretty" role="alert">
          {last.text}
        </p>
      ) : null}
    </Dialog>
  );
};
