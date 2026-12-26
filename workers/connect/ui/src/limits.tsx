import { statusToneClasses } from "console-blocks/blocks/status-label";
import { useAtomValue, useStanding } from "iii-effect-ui/react";
import { useEffect, useState } from "react";

import { changesAt, limitLines, silentWords } from "./limit-words.ts";
import { QUIET } from "./look.ts";
import { useReadWhen } from "./outdated.tsx";
import { limitsSaid, serviceLimits } from "./state.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** A timer holds no wait much longer than three weeks. */
const LONGEST_WAIT = 86_400_000;

/**
 * The time now: when the answer came, and again whenever something shown stops being true, even in a
 * tab left open. Nothing is asked for that.
 */
const useNowAt = (came: number, times: readonly number[]) => {
  const [woke, setWoke] = useState(() => Date.now());
  const now = Math.max(woke, came);
  const next = Math.min(now + LONGEST_WAIT, ...times.filter((at) => at > now));
  useEffect(() => {
    const timer = setTimeout(
      () => {
        // A timer may ring a moment early by the clock.
        setWoke(Math.max(next, Date.now()));
      },
      Math.max(0, next - Date.now())
    );
    return () => {
      clearTimeout(timer);
    };
  }, [next]);
  return now;
};

const PlansLink = ({ url }: { url: string }) => (
  <>
    {" · "}
    <a
      className="underline"
      href={url}
      rel="noopener noreferrer"
      target="_blank"
    >
      View plans
    </a>
  </>
);

export const AccountLimits = ({
  none = null,
  row,
  suite,
}: {
  /** What it says when no service reported a limit. */
  none?: string | null;
  row: AccountRow;
  suite: SuiteRow;
}) => {
  const { at, snapshot } = useAtomValue(limitsSaid);
  const { kind } = useStanding(useAtomValue(serviceLimits));
  const entries =
    snapshot?.accounts.filter(
      (entry) => entry.suite === suite.id && entry.account === row.account
    ) ?? [];
  const now = useNowAt(at, entries.flatMap(changesAt));
  const readWhen = useReadWhen(serviceLimits, now);
  const several = suite.services.length > 1;
  const lines = suite.services.flatMap((service) => {
    if (snapshot === undefined || !row.on.includes(service.name)) {
      return [];
    }
    const entry = entries.find((item) => item.service === service.id);
    const said =
      entry === undefined ? [] : limitLines(entry, snapshot.low_percent, now);
    const silent = snapshot.services.find(
      (item) => item.service === service.id
    );
    if (silent !== undefined && said.length === 0) {
      return [
        <span className={QUIET} key={service.id}>
          {silentWords(service.name, silent)}
          {service.plansUrl !== undefined && silent.published !== null && (
            <PlansLink url={service.plansUrl} />
          )}
        </span>,
      ];
    }
    return said.map(({ key, low, text }, index) => (
      <span
        className={low ? statusToneClasses.bad : QUIET}
        key={`${service.id} ${key}`}
      >
        {several && `${service.name} · `}
        {text}
        {service.plansUrl !== undefined && index === 0 && (
          <PlansLink url={service.plansUrl} />
        )}
      </span>
    ));
  });
  return lines.length === 0 ? (
    none
  ) : (
    <span className="flex flex-col gap-1">
      {lines}
      {kind !== "fresh" && (
        <span className={QUIET}>
          {kind === "updating"
            ? "Updating…"
            : `This couldn't be updated. ${readWhen ?? ""}`.trim()}
        </span>
      )}
    </span>
  );
};
