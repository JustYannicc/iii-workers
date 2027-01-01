// The last switch back and any earlier ones the person has yet to see.
import { Button } from "console-blocks/ui/button";
import { Private, useAtomSet, useBroadcasting } from "iii-effect-ui/react";
import { useState } from "react";

import { useOneSend } from "../one-send.ts";
import { seeAgentsWayHere } from "../state.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { AS_LINK } from "./check-now.tsx";
import type { Check } from "./check-now.tsx";

type Way = NonNullable<AccountRow["agentsWay"]>;
type Change = NonNullable<Way["went_back"]>[number];

const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
});
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});

const characters = new Intl.Segmenter();
const pageName = (by: string) => {
  let value = "";
  let count = 0;
  for (const { segment } of characters.segment(by)) {
    if (count === 40) {
      break;
    }
    value += segment;
    count += 1;
  }
  return value;
};

const Changed = ({
  change: { at, by },
  normal = false,
}: {
  readonly change: Change;
  readonly normal?: boolean;
}) => {
  const live = useBroadcasting();
  const value = pageName(by);
  const time = new Date(at);
  const date = Number.isFinite(time.getTime())
    ? `${day.format(time)}, ${clock.format(time)}`
    : "an unknown time";
  return (
    <p className="wrap-anywhere">
      {normal
        ? `Agents use this account the normal way again since ${date}. It was set from `
        : `On ${date}, this account was set back to the normal way for agents, from `}
      a page of iii&apos;s console (
      <bdi>{live ? <Private value={value} what="page" /> : value}</bdi>).
    </p>
  );
};

const Earlier = ({
  entries,
  older = 0,
}: {
  readonly entries: readonly Change[];
  readonly older?: number | undefined;
}) => {
  const [expanded, setExpanded] = useState(false);
  const count = entries.length + older;
  if (count === 0) {
    return null;
  }
  return (
    <>
      <Button
        aria-expanded={expanded}
        className={AS_LINK}
        onClick={() => {
          setExpanded(!expanded);
        }}
        size="sm"
        variant="link"
      >
        {`and ${count} earlier`}
      </Button>
      {expanded && (
        <div className="flex flex-col gap-1">
          {entries.map((entry) => (
            <Changed change={entry} key={entry.at} />
          ))}
          {older > 0 && <p>{`and ${older} more before that`}</p>}
        </div>
      )}
    </>
  );
};

export const AgentsWayLine = ({
  locked,
  onPress,
  way,
}: {
  readonly locked: boolean;
  readonly onPress: (again: boolean) => Promise<void>;
  readonly way: Way;
}) => {
  const { busy, inFlight, send } = useOneSend();
  const newest = way.went_back?.at(-1);
  if (way.went_back === undefined || newest === undefined) {
    return null;
  }
  const normal = way.agents_use === "api";
  const offer = normal && way.switched_off !== true;
  const press = (again: boolean) => {
    if (!inFlight()) {
      void send(async () => {
        await onPress(again);
      });
    }
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 py-1 text-sm">
      <Changed change={newest} normal={normal} />
      <Earlier entries={way.went_back.slice(0, -1)} older={way.older} />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={locked || busy}
          onClick={() => {
            press(false);
          }}
          size="sm"
          variant="outline"
        >
          Got it
        </Button>
        {offer &&
          (way.ready ? (
            <Button
              disabled={locked || busy}
              onClick={() => {
                press(true);
              }}
              size="sm"
              variant="outline"
            >
              Set it again
            </Button>
          ) : (
            <p>Sign in for agents again to set it back.</p>
          ))}
      </div>
    </div>
  );
};

const AccountNotice = ({
  account,
  locked,
  suite,
  way,
}: {
  readonly account: string;
  readonly locked: boolean;
  readonly suite: SuiteRow;
  readonly way: Way;
}) => {
  const see = useAtomSet(seeAgentsWayHere, { mode: "promise" });
  return (
    <AgentsWayLine
      locked={locked}
      onPress={async (again) => {
        await see({ account, again, suite, way });
      }}
      way={way}
    />
  );
};

export const AgentsWayNotice = ({
  check,
  locked,
}: {
  readonly check: Check | undefined;
  readonly locked: boolean;
}) => {
  if (check === undefined || !("suite" in check)) {
    return null;
  }
  const {
    row: { account, agentsWay: way },
    suite,
  } = check;
  return way?.went_back === undefined ? null : (
    <AccountNotice
      account={account}
      key={way.account_id}
      locked={locked}
      suite={suite}
      way={way}
    />
  );
};
