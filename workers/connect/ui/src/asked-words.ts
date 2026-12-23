import type { InputRow } from "./suites.ts";

/** Why the row asks: what was tried, or that the service cannot do without. */
export const whyAsked = (input: InputRow): string => {
  if (input.asked === undefined) {
    return `${input.serviceName} can't work without this.`;
  }
  return input.asked.doing === undefined
    ? `Something tried to use ${input.serviceName} and was stopped. It needs this from you.`
    : `Something tried to ${input.asked.doing} and was stopped. It needs this from you.`;
};
