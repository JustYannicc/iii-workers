// The account's choice for agents, edited with the service ticks and sent only on Save.
import { useEffect, useId, useState } from "react";
import type { ReactElement } from "react";

import { switchName, untickedWords } from "../agents-way-words.ts";
import type { UsesChange } from "../manage.ts";
import type { AccountRow, ServiceChoice, SuiteRow } from "../suites.ts";
import { chooseAgain } from "./agents-way-unknown.tsx";
import type { Answers } from "./agents-way-unknown.tsx";

type Listed = NonNullable<AccountRow["agentsWay"]>;
type Way = NonNullable<UsesChange["way"]>;

const Unticked = ({
  name,
  way,
}: {
  readonly name: string;
  readonly way: Listed;
}) => {
  const [now, setNow] = useState(() => Date.now());
  const until = Date.parse(way.api_until ?? "");
  useEffect(() => {
    if (!(now < until)) {
      return;
    }
    // A browser timer cannot span more than about 25 days.
    const timer = setTimeout(
      () => {
        setNow(Date.now());
      },
      Math.min(until - now, 2_147_483_647)
    );
    return () => {
      clearTimeout(timer);
    };
  }, [now, until]);
  const words = untickedWords(name, way, now);
  return words === undefined ? null : (
    <output className="text-pretty">{words}</output>
  );
};

const ANSWERS = [
  ["api", "Use the normal way"],
  ["refuse", "Don't do it"],
] as const;

const Control = ({
  change,
  unticked,
  listed,
  name,
  help,
  way,
}: {
  readonly change: (next: Way) => void;
  readonly unticked: boolean;
  readonly listed: Listed;
  readonly name: string;
  readonly help: string;
  readonly way: Way;
}) => {
  const id = useId();
  const on = way.agents_use === "tools";
  const locked = !listed.ready;
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t px-2 pt-3">
      <div className="flex items-start gap-2.5">
        <input
          aria-describedby={`${id}-about`}
          checked={on}
          className="accent-primary mt-0.5 size-4 shrink-0"
          disabled={!on && locked}
          id={id}
          onChange={(event) => {
            change({
              account_id: way.account_id,
              agents_after_untick: listed.agents_after_untick,
              agents_use: event.currentTarget.checked ? "tools" : "api",
              without_tool:
                listed.agents_use === "tools"
                  ? listed.without_tool
                  : "undecided",
            });
          }}
          type="checkbox"
        />
        <div className="flex min-w-0 flex-col">
          <label htmlFor={id}>{switchName(name)}</label>
          <p
            className="text-muted-foreground text-xs text-pretty"
            id={`${id}-about`}
          >
            {locked
              ? `Agents need a working sign-in. ${help}`
              : `Agents then reach this account only through the tools ${name} offers them.`}
          </p>
        </div>
      </div>
      {on && (
        <fieldset
          aria-describedby={`${id}-less`}
          className="min-w-0"
          disabled={locked}
        >
          <legend>{`Where ${name} has no tool for something:`}</legend>
          {ANSWERS.map(([value, label]) => (
            <div className="flex items-start gap-2.5 py-1" key={value}>
              <input
                checked={way.without_tool === value}
                className="accent-primary mt-0.5 size-4 shrink-0"
                id={`${id}-${value}`}
                name={id}
                onChange={() => {
                  change({ ...way, without_tool: value });
                }}
                type="radio"
                value={value}
              />
              <label htmlFor={`${id}-${value}`}>{label}</label>
            </div>
          ))}
          <p
            className="text-muted-foreground text-xs text-pretty"
            id={`${id}-less`}
          >
            Many things have no tool yet. With “Don&apos;t do it”, agents can do
            much less on this account.
          </p>
        </fieldset>
      )}
      {on && unticked && <Unticked name={name} way={{ ...listed, ...way }} />}
    </div>
  );
};

interface Edit {
  readonly blocked: boolean;
  /** Some answers are given and others still missing: there is something to save or cancel. */
  readonly unfinished?: boolean;
  readonly change?: Way;
  readonly back?: Way;
  readonly control: ReactElement | null;
}

const signInHelp = (row: AccountRow, tools: ServiceChoice | undefined) => {
  if (tools !== undefined && row.choice?.on.includes(tools.id) === true) {
    return "Choose Sign in again on this account.";
  }
  if (
    tools !== undefined &&
    row.turnOn.some(({ service }) => service === tools.id)
  ) {
    return `Tick ${tools.name} above and sign in to add it.`;
  }
  return "Signing in for agents isn't available here.";
};

export const useAgentsWay = (
  suite: SuiteRow,
  row: AccountRow,
  leftOut: readonly string[]
): Edit => {
  const listed = row.agentsWay;
  const id = listed?.account_id;
  // A change in another window replaces the draft, never the account this dialog opened for.
  const current = JSON.stringify(listed);
  const [edit, setEdit] = useState<{
    readonly opened: string | undefined;
    readonly before: string | undefined;
    readonly draft?: Way;
    readonly answers?: Answers;
  }>({ opened: id, before: current });
  const { before, draft, opened } = edit;
  if (before !== current) {
    setEdit({ opened: opened ?? id, before: current });
  }
  if (listed === undefined) {
    return {
      blocked: false,
      control:
        row.agentsWayUnavailable === true ? (
          <p>
            iii can&apos;t read how agents use this account right now. Try again
            in a moment.
          </p>
        ) : null,
    };
  }
  if (opened !== listed.account_id) {
    return {
      blocked: true,
      control: (
        <p>This account changed. Close this dialog and open it again.</p>
      ),
    };
  }
  if (listed.agents_use === "unknown") {
    return chooseAgain(
      opened,
      suite.name,
      listed.ready,
      edit.answers ?? {},
      (answers) => {
        setEdit({ ...edit, answers });
      }
    );
  }
  const kept = {
    account_id: opened,
    agents_after_untick: listed.agents_after_untick,
    without_tool: listed.without_tool,
  };
  if (listed.switched_off === true && listed.agents_use === "api") {
    return { blocked: false, control: null };
  }
  if (listed.switched_off === true) {
    return {
      back: { ...kept, agents_use: "api" },
      blocked: false,
      control: (
        <p>{`Agents can't use this account right now: ${suite.name}'s own tools are switched off here.`}</p>
      ),
    };
  }
  const way = draft ?? { ...kept, agents_use: listed.agents_use };
  const tools = suite.choices?.find(({ apart }) => apart?.ended !== undefined);
  const changed =
    way.agents_use !== listed.agents_use ||
    (way.agents_use === "tools" && way.without_tool !== listed.without_tool);
  return {
    blocked:
      way.agents_use === "tools" &&
      way.without_tool === "undecided" &&
      listed.ready,
    ...(changed && { change: way }),
    control: (
      <Control
        change={(next) => {
          setEdit({ ...edit, draft: next });
        }}
        help={signInHelp(row, tools)}
        listed={listed}
        name={suite.name}
        unticked={tools !== undefined && leftOut.includes(tools.id)}
        way={way}
      />
    ),
  };
};
