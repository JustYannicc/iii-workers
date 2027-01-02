// A change stays on the account until the person has seen it.
import { Button } from "console-blocks/ui/button";
import { Private, useAtomSet, useBroadcasting } from "iii-effect-ui/react";
import { useState } from "react";

import { changeWords, restoreChoice } from "../agents-way-changes.ts";
import type { Change } from "../agents-way-changes.ts";
import { useOneSend } from "../one-send.ts";
import { seeAgentsWayHere } from "../state.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { AS_LINK } from "./check-now.tsx";
import type { Check } from "./check-now.tsx";
import { MENU_WORDS } from "./flow.ts";

type Way = NonNullable<AccountRow["agentsWay"]>;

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
  change,
  name,
  normal = false,
}: {
  readonly change: Change;
  readonly name: string;
  readonly normal?: boolean;
}) => {
  const live = useBroadcasting();
  const value = pageName(change.by);
  return (
    <p className="wrap-anywhere">
      {changeWords(change, name, normal)}
      a page of iii&apos;s console (
      <bdi>{live ? <Private value={value} what="page" /> : value}</bdi>).
    </p>
  );
};

const Earlier = ({
  entries,
  name,
  older = 0,
}: {
  readonly name: string;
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
            <Changed change={entry} key={entry.at} name={name} />
          ))}
          {older > 0 && <p>{`and ${older} more before that`}</p>}
        </div>
      )}
    </>
  );
};

export const AgentsWayLine = ({
  locked,
  name,
  onUses,
  onPress,
  way,
}: {
  readonly locked: boolean;
  readonly onUses: () => void;
  readonly name: string;
  readonly onPress: (again: boolean) => Promise<void>;
  readonly way: Way;
}) => {
  const { busy, inFlight, send } = useOneSend();
  const newest = way.went_back?.at(-1);
  if (way.went_back === undefined || newest === undefined) {
    return null;
  }
  const normal = way.agents_use === "api";
  const off = way.went_back.some(({ what }) => what.includes("tools_off"));
  const offer = way.switched_off !== true && restoreChoice(way) !== undefined;
  const press = (again: boolean) => {
    if (!inFlight()) {
      void send(async () => {
        await onPress(again);
      });
    }
  };
  return (
    <div className="flex min-w-0 flex-col items-start gap-1 py-1 text-sm">
      <Changed change={newest} name={name} normal={normal} />
      <Earlier
        name={name}
        entries={way.went_back.slice(0, -1)}
        older={way.older}
      />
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
        {off && (
          <>
            <Button
              disabled={locked || busy}
              onClick={onUses}
              size="sm"
              variant="outline"
            >
              {MENU_WORDS.uses}
            </Button>
            <p>{`Tick ${name}'s tools there and sign in to turn them on again.`}</p>
          </>
        )}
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
  onUses,
  suite,
  way,
}: {
  readonly account: string;
  readonly locked: boolean;
  readonly onUses: () => void;
  readonly suite: SuiteRow;
  readonly way: Way;
}) => {
  const see = useAtomSet(seeAgentsWayHere, { mode: "promise" });
  return (
    <AgentsWayLine
      locked={locked}
      name={suite.name}
      onUses={onUses}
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
  onUses,
}: {
  readonly check: Check | undefined;
  readonly locked: boolean;
  readonly onUses: () => void;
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
      onUses={onUses}
      suite={suite}
      way={way}
    />
  );
};
