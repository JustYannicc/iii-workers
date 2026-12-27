// What the Connections page draws for the account, by the page's own code on connect's own answers.
import * as Schema from "effect/Schema";

import {
  listAccounts,
  listServices,
} from "../workers/connect/src/contracts.ts";
import { statusFrom } from "../workers/connect/ui/src/one-flow/account-status.ts";
import { suitesOf } from "../workers/connect/ui/src/suites.ts";

const Services = Schema.decodeUnknownSync(listServices.output);
const Accounts = Schema.decodeUnknownSync(listAccounts.output);

export const drawnFrom = (services: Schema.Json, accounts: Schema.Json) => {
  const suite = suitesOf(
    Services(services).services,
    Accounts(accounts).accounts
  ).find(({ id }) => id === "cloakbrowser");
  const account = suite?.accounts.at(0);
  const status =
    suite === undefined || account === undefined
      ? undefined
      : statusFrom(suite, account);
  return { said: status?.said ?? "", state: status?.state ?? "none" };
};
