// What the person's choice means with the tools off, and what still needs taking back.

import type { chooseAgentsWay } from "../../src/contracts.ts";
import type { AccountRow } from "./suites.ts";

type Listed = NonNullable<AccountRow["agentsWay"]>;

const day = {
  day: "numeric",
  month: "long",
  timeZone: "CET",
} as const;
const dates = new Intl.DateTimeFormat("en-GB", { ...day, year: "numeric" });
const days = new Intl.DateTimeFormat("en-GB", day);

export const switchName = (name: string) => `Agents use ${name}'s own tools`;

/** With the tools unticked, the last whole day is the day just before connect's cutoff. */
export const untickedWords = (name: string, way: Listed, now: number) => {
  if (way.agents_use !== "tools" || way.agents_after_untick === "api") {
    return;
  }
  const again = `until you turn ${name}'s tools on again, or turn off “${switchName(name)}”.`;
  const until = Date.parse(way.api_until ?? "");
  if (way.agents_after_untick === "by_date" && now < until) {
    return `Agents keep using this account the normal way until ${dates.format(until - 1)}. After that they can't use it ${again} ${name}'s rule for AI agents starts on ${days.format(until)}.`;
  }
  return `Agents can't use this account ${again}`;
};

type Outstanding = (typeof chooseAgentsWay.output.Type)["still_out"];

export const stillOut = ({ copies, deliveries }: Outstanding) => {
  const left = [];
  if (copies !== null && copies > 0) {
    left.push(`${copies} ${copies === 1 ? "copy" : "copies"}`);
  }
  if (deliveries !== null && deliveries > 0) {
    left.push(`${deliveries} ${deliveries === 1 ? "delivery" : "deliveries"}`);
  }
  const words = [];
  if (left.length > 0) {
    const verb = (copies ?? 0) + (deliveries ?? 0) === 1 ? "is" : "are";
    words.push(`${left.join(" and ")} ${verb} still out, iii tries again.`);
  }
  if (copies === null || deliveries === null) {
    words.push(
      "iii couldn't check whether every copy has been taken back. It tries again."
    );
  }
  return words.length > 0 ? words.join(" ") : undefined;
};
