// What it would take to put the account back on the tools without relaxing either answer.
import type { AccountRow } from "./suites.ts";

type Way = NonNullable<AccountRow["agentsWay"]>;
export type Change = NonNullable<Way["went_back"]>[number];

const AFTER = { api: 0, by_date: 1, refuse: 2 };

export const restoreChoice = (way: Way) => {
  const entries = way.went_back;
  if (
    way.agents_use === "unknown" ||
    entries === undefined ||
    entries.some(({ what }) => what.includes("tools_off"))
  ) {
    return;
  }
  const onTools = way.agents_use === "tools";
  const choices = onTools ? [...entries, way] : entries;
  const without_tool = choices.some((entry) => entry.without_tool === "refuse")
    ? "refuse"
    : "api";
  let agents_after_untick: Way["agents_after_untick"] = "api";
  for (const { agents_after_untick: answer } of choices) {
    if (AFTER[answer] > AFTER[agents_after_untick]) {
      agents_after_untick = answer;
    }
  }
  if (onTools) {
    const tighter = entries.some(
      ({ what }) =>
        (what.includes("without_tool") &&
          without_tool === "refuse" &&
          way.without_tool !== "refuse") ||
        (what.includes("agents_after_untick") &&
          AFTER[agents_after_untick] > AFTER[way.agents_after_untick])
    );
    if (!tighter) {
      return;
    }
  }
  return { agents_use: "tools", without_tool, agents_after_untick } as const;
};

const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long" });
const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
});

const general = "agents may use the API more than before";

const sentence = (what: string, name: string) => {
  switch (what) {
    case "agents_use": {
      return "this account was set back to the normal way for agents";
    }
    case "without_tool": {
      return `agents were allowed to use the normal way where ${name} has no tool for something`;
    }
    case "agents_after_untick": {
      return `agents were allowed to go on using this account the normal way while ${name}'s tools are turned off`;
    }
    case "tools_off": {
      return `${name}'s tools were turned off for agents, who go on using this account the normal way`;
    }
    default: {
      return general;
    }
  }
};

export const changeWords = (
  { at, what }: Change,
  name: string,
  normal: boolean
) => {
  const time = new Date(at);
  const date = Number.isFinite(time.getTime())
    ? `${day.format(time)}, ${clock.format(time)}`
    : "an unknown time";
  if (what.length === 1 && what[0] === "agents_use") {
    return normal
      ? `Agents use this account the normal way again since ${date}. It was set from `
      : `On ${date}, this account was set back to the normal way for agents, from `;
  }
  const lines = new Set(what.map((field) => sentence(field, name)));
  const [first = general, ...rest] = lines;
  const more = rest.map(
    (line) => `${line.charAt(0).toUpperCase()}${line.slice(1)}.`
  );
  const opening =
    first === general ? `On ${date}: ${first}.` : `On ${date}, ${first}.`;
  return [opening, ...more, "It was set from "].join(" ");
};
