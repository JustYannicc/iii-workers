// What the page's buttons do with an address: make and copy it, ask before one is replaced, and
// close it. The calls are state.ts's; this joins them to the clipboard, which needs the click.
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import { ConsoleNotConnected } from "iii-effect-ui";
import { useAtom, useAtomSet } from "iii-effect-ui/react";

import { copyWhenMade } from "./clipboard.ts";
import {
  AlreadyHasAddress,
  closeAddress,
  given,
  isSameFeed,
  makeAddress,
  problem,
  question,
} from "./state.ts";
import type { Feed } from "./state.ts";

const NOT_CONNECTED =
  "This page isn’t connected to iii right now, so nothing was changed. Try again in a moment.";
const NOT_MADE =
  "iii didn’t answer, so there is no new address to copy. Try again.";
const NOT_REPLACED =
  "iii didn’t answer, so there is no new address to copy, and the old one may have stopped working. Try again.";
const NOT_CLOSED =
  "iii didn’t answer, so the address may still work. Try again.";

const failureIn = <A, E>(exit: Exit.Exit<A, E>) =>
  Option.getOrUndefined(Exit.findErrorOption(exit));

/** The page's buttons for addresses; `busy` while one is being made or closed. */
export const useAddresses = () => {
  const [making, make] = useAtom(makeAddress, { mode: "promiseExit" });
  const [closing, close] = useAtom(closeAddress, { mode: "promiseExit" });
  const forgetMade = useAtomSet(makeAddress);
  const setGiven = useAtomSet(given);
  const setProblem = useAtomSet(problem);
  const setQuestion = useAtomSet(question);

  /** Makes the feed's address and copies it, in the click on `beside`. */
  const copy = async (feed: Feed, replace: boolean, beside: HTMLElement) => {
    setProblem(undefined);
    const made = make({ feed, replace });
    const answer = await copyWhenMade(
      made.then((exit) => (Exit.isSuccess(exit) ? exit.value : undefined)),
      beside
    );
    // The address is in `given` alone from here, until the person puts it away.
    forgetMade(Atom.Reset);
    if (answer !== undefined) {
      setQuestion(undefined);
      setGiven({ ...answer, feed });
      return;
    }
    const failure = failureIn(await made);
    if (failure instanceof AlreadyHasAddress) {
      setQuestion({ about: "replace", feed });
      return;
    }
    const unanswered = replace ? NOT_REPLACED : NOT_MADE;
    setProblem({
      feed,
      text: failure instanceof ConsoleNotConnected ? NOT_CONNECTED : unanswered,
    });
  };

  const shut = async (feed: Feed) => {
    setProblem(undefined);
    const exit = await close(feed);
    if (Exit.isSuccess(exit)) {
      setQuestion(undefined);
      setGiven((shown) => (isSameFeed(shown?.feed, feed) ? undefined : shown));
      return;
    }
    setProblem({
      feed,
      text:
        failureIn(exit) instanceof ConsoleNotConnected
          ? NOT_CONNECTED
          : NOT_CLOSED,
    });
  };

  return {
    ask: (about: "close" | "first" | "replace", feed: Feed) => {
      setProblem(undefined);
      setQuestion({ about, feed });
    },
    busy: making.waiting || closing.waiting,
    copy,
    shut,
  };
};
