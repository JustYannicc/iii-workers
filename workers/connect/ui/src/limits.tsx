import { statusToneClasses } from "console-blocks/blocks/status-label";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomValue } from "iii-effect-ui/react";
import { useEffect, useState } from "react";

import { limitWords } from "./limit-words.ts";
import { QUIET } from "./look.ts";
import { serviceLimits } from "./state.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

// Expire a warning locally even if the tab stays open. No polling.
const useExpiry = (times: readonly (number | undefined)[]) => {
  const [now, setNow] = useState(() => Date.now());
  let until: number | undefined;
  for (const at of times) {
    if (at !== undefined && at > now && (until === undefined || at < until)) {
      until = at;
    }
  }
  useEffect(() => {
    if (until === undefined || until <= now) {
      return;
    }
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.min(2_147_483_647, Math.max(0, until - Date.now()))
    );
    return () => {
      clearTimeout(timer);
    };
  }, [now, until]);
  return now;
};

export const AccountLimits = ({
  row,
  suite,
  opened = false,
}: {
  row: AccountRow;
  suite: SuiteRow;
  opened?: boolean;
}) => {
  const result = useAtomValue(serviceLimits);
  const snapshot = Option.getOrUndefined(AsyncResult.value(result));
  const entries =
    snapshot?.accounts.filter(
      (entry) => entry.suite === suite.id && entry.account === row.account
    ) ?? [];
  const times = entries.flatMap((entry) => [
    entry.retry_at ??
      (entry.refused_at === undefined
        ? undefined
        : entry.refused_at + 86_400_000),
    ...entry.readings.map((reading) => reading.period_end),
  ]);
  const now = useExpiry(times);
  const lines = suite.services.flatMap((service) => {
    if (!row.on.includes(service.name)) {
      return [];
    }
    const entry = entries.find((item) => item.service === service.id);
    const detail = entry === undefined ? undefined : limitWords(entry, now);
    if (detail === undefined && !opened) {
      return [];
    }
    const prefix = suite.services.length > 1 ? `${service.name} · ` : "";
    let text = "Limit unknown";
    if (AsyncResult.isFailure(result)) {
      text = "Couldn't read limits";
    } else if (AsyncResult.isInitial(result) || result.waiting) {
      text = "Checking limits…";
    }
    return [
      <span
        className={detail?.warning === true ? statusToneClasses.bad : QUIET}
        key={service.id}
      >
        {prefix}
        {detail?.text ?? text}
        {!opened &&
          service.plansUrl !== undefined &&
          detail !== undefined &&
          !detail.warning && (
            <>
              {" "}
              ·{" "}
              <a
                className="underline"
                href={service.plansUrl}
                rel="noopener noreferrer"
                target="_blank"
              >
                View plans
              </a>
            </>
          )}
      </span>,
    ];
  });
  return lines.length === 0 ? null : (
    <span className="flex flex-col gap-1">{lines}</span>
  );
};
