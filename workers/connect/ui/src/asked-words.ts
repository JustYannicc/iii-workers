import type { InputRow, SuiteRow } from "./suites.ts";

/** What an input is called; of a sign-in shared by several services, also whose it is. */
export const inputName = (suite: SuiteRow, input: InputRow): string =>
  suite.services.length > 1
    ? `${input.label} · ${input.serviceName}`
    : input.label;

const cannotWork = ({ serviceName }: InputRow): string =>
  `${serviceName} can't work without this.`;

/** Why the row asks: what was tried, or that the service cannot do without. */
export const whyAsked = (input: InputRow): string => {
  if (input.asked === undefined) {
    return cannotWork(input);
  }
  return input.asked.doing === undefined
    ? `Something tried to use ${input.serviceName} and was stopped. It needs this from you.`
    : `Something tried to ${input.asked.doing} and was stopped. It needs this from you.`;
};

const eitherOf = (things: readonly string[]): string =>
  things.length < 2
    ? things.join("")
    : `${things.slice(0, -1).join(", ")} or ${things.at(-1) ?? ""}`;

/** What stops once a saved input is deleted. */
export const stopsWithout = (input: InputRow): string => {
  if (input.always === true) {
    return cannotWork(input);
  }
  return input.does === undefined
    ? `Whatever uses it in ${input.serviceName} stops working.`
    : `Without it, iii can't ${eitherOf(input.does)}.`;
};
