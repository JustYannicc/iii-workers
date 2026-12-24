// What the page's buttons do with an address: make and copy it, ask before one is replaced, and
// close it. The calls are state.ts's; this joins them to the clipboard, which needs the click.
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { ConsoleNotConnected } from "iii-effect-ui";
import { useAtom, useAtomSet } from "iii-effect-ui/react";

import { FeedHasToken } from "../../src/contracts.ts";
import { copyWhenMade } from "./clipboard.ts";
import {
  afterCopy,
  closeAddress,
  given,
  keyOf,
  makeAddress,
  problem,
  question,
  said,
  working,
} from "./state.ts";
import type { Feed, Question } from "./state.ts";

const NOT_CONNECTED =
  "This page isn’t connected to iii right now, so nothing was changed. Try again in a moment.";
const NOT_MADE =
  "iii didn’t answer, and an address may have been made that can’t be shown here. If you now see Replace address, press it to get a new one. If not, try again.";
const NOT_REPLACED =
  "iii didn’t answer, and the old address may have stopped working. Replace it again to get one that works.";
const NOT_CLOSED =
  "iii didn’t answer, so the address may still work. Try again.";

const failureIn = <A, E>(exit: Exit.Exit<A, E>) =>
  Option.getOrUndefined(Exit.findErrorOption(exit));

/** The id of what holds a feed's buttons on the page. */
export const homeId = (feed: Feed) => `audiobook-feed-${keyOf(feed)}`;

/**
 * Where focus goes when what had it is gone: the feed's main button, else what holds it. With
 * `closing`, its Close address first, while that is there.
 */
export const homeOf = (feed: Feed, closing = false): HTMLElement | null => {
  const home = document.querySelector<HTMLElement>(`#${homeId(feed)}`);
  return (
    (closing
      ? home?.querySelector<HTMLElement>("[data-close-button]")
      : undefined) ??
    home?.querySelector<HTMLElement>("[data-main-button]") ??
    home
  );
};

/** The page's buttons for addresses; `busy` until all of what one started is done. */
export const useAddresses = () => {
  const [busy, setBusy] = useAtom(working);
  const make = useAtomSet(makeAddress, { mode: "promiseExit" });
  const forgetMade = useAtomSet(makeAddress);
  const close = useAtomSet(closeAddress, { mode: "promiseExit" });
  const setGiven = useAtomSet(given);
  const setProblem = useAtomSet(problem);
  const setQuestion = useAtomSet(question);
  const setSaid = useAtomSet(said);

  // A frame later: while a question is open, a screen reader hears nothing beside it.
  const say = (text: string) => {
    requestAnimationFrame(() => {
      setSaid((last) => ({
        seq: (last?.seq ?? 0) + 1,
        text,
        urgency: "polite",
      }));
    });
  };

  /** Makes the feed's address and copies it, in the click on `beside`. */
  const copy = async (feed: Feed, replace: boolean, beside: HTMLElement) => {
    setBusy(true);
    setProblem(undefined);
    const made = make({ feed, replace });
    const answer = await copyWhenMade(
      made.then((exit) => (Exit.isSuccess(exit) ? exit.value : undefined)),
      beside
    );
    // The address is in `given` alone from here, until the person puts it away.
    forgetMade(Atom.Reset);
    setBusy(false);
    if (answer !== undefined) {
      const { copied } = answer;
      setQuestion(undefined);
      setGiven((all) => afterCopy(all, keyOf(feed), copied));
      say(
        copied
          ? `Address of ${feed.title} copied.`
          : `The address of ${feed.title} is ready, but your browser didn’t copy it.`
      );
      return;
    }
    const failure = failureIn(await made);
    if (failure instanceof FeedHasToken) {
      setQuestion({ about: "replace", feed });
      return;
    }
    const unanswered = replace ? NOT_REPLACED : NOT_MADE;
    setProblem({
      about: replace ? "replace" : "first",
      feed,
      text: failure instanceof ConsoleNotConnected ? NOT_CONNECTED : unanswered,
    });
  };

  const shut = async (feed: Feed) => {
    setBusy(true);
    setProblem(undefined);
    const exit = await close(feed);
    setBusy(false);
    if (Exit.isSuccess(exit)) {
      setQuestion(undefined);
      say(`Address of ${feed.title} closed.`);
      return;
    }
    setProblem({
      about: "close",
      feed,
      text:
        failureIn(exit) instanceof ConsoleNotConnected
          ? NOT_CONNECTED
          : NOT_CLOSED,
    });
  };

  return {
    ask: (about: Question["about"], feed: Feed) => {
      setProblem(undefined);
      setQuestion({ about, feed });
    },
    busy,
    copy,
    shut,
  };
};
