import type { useConfirm } from "@iii-dev/console-ui";
import {
  confirmPrivate,
  useAtom,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { useState } from "react";

// The question before a limit reset is used.
import { accountName } from "./account-name.ts";
import { dayText, question, refusedText, unknownText } from "./resets.ts";
import type { ReadResets } from "./resets.ts";
import * as State from "./state.ts";
import type { Account } from "./types.ts";

export type Confirm = ReturnType<typeof useConfirm>["confirm"];

// The figures in a question are no older than this when the person says yes.
const QUESTION_MS = 2 * 60_000;

// The console draws the dialog outside the page's own styles, so each line brings its spacing.
const LINE = { display: "block", marginBottom: 6 };

export const Said = ({ lines }: { lines: readonly string[] }) =>
  lines.map((line) => (
    <span key={line} style={LINE}>
      {line}
    </span>
  ));

/**
 * The question before a use, always made from a read of its own: `ask` answers with that reading on
 * a yes, and with nothing on a no or when the offer is gone. One left open too long is read again.
 */
export const useQuestion = (account: Account, confirm: Confirm) => {
  const [read, check] = useAtom(State.checkResets(account.index), {
    mode: "promise",
  });
  const readAgain = useAtomRefresh(State.resets);
  const listAgain = useAtomRefresh(State.accounts);
  const { read: now } = useAtomValue(State.clock);
  const readings = useAtomValue(State.resetReadings);
  const [problem, setProblem] = useState<string>();
  // What stopped a question goes once the person has the resets read again, and only then.
  const [seen, setSeen] = useState(readings);
  if (seen !== readings) {
    setSeen(readings);
    setProblem(undefined);
  }

  const askAbout = async (
    offer: string,
    opening: readonly string[]
  ): Promise<ReadResets | undefined> => {
    const { entry, readAt } = await check(undefined);
    const arrived = now();
    if (entry?.state !== "read") {
      setProblem(
        entry === undefined
          ? refusedText({ reason: "account_gone" })
          : `Nothing was sent. ${unknownText(entry)}`
      );
      return undefined;
    }
    const reset = entry.resets.find((candidate) => candidate.offer === offer);
    if (reset === undefined) {
      setProblem(refusedText({ reason: "changed" }));
      readAgain();
      return undefined;
    }
    const { holder } = entry;
    // The row was drawn from an earlier list: the question is only ever about the account in it.
    if (holder === undefined || accountName(holder) !== accountName(account)) {
      setProblem(refusedText({ reason: "account_changed" }));
      listAgain();
      readAgain();
      return undefined;
    }
    const sure = await confirmPrivate(confirm, (live) => {
      const { lines, title } = question(holder, reset, entry, live);
      return {
        confirmLabel: "Use the reset",
        description: (
          <Said lines={[...opening, ...lines, `Read ${dayText(readAt)}.`]} />
        ),
        title,
        tone: "danger",
      };
    });
    if (!sure) {
      return undefined;
    }
    return now() - arrived > QUESTION_MS
      ? await askAbout(offer, [
          "The question was open too long, so this was read again.",
        ])
      : entry;
  };

  const ask = async (offer: string) => {
    setProblem(undefined);
    let from: ReadResets | undefined;
    try {
      from = await askAbout(offer, []);
    } catch {
      setProblem("Nothing was sent: the account could not be read just now.");
    }
    return from;
  };
  return { ask, problem, reading: read.waiting };
};
