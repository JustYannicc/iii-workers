// What an OAuth app goes by on a stream or a shared screen: its own name, unless that is or holds an
// email or a phone number, or was made from one of an account on the page. Then a stand-in takes its
// place, numbered where the service has several apps. The name itself stays with the app
// (OAuthApp.name) for whatever is sent, and nothing draws it. A Client ID that gives one away is
// marked, and only said to be hidden.
import { emailOf, identityName } from "./account-name.ts";
import type { McpRow } from "./mcp-accounts.ts";
import { holdsMadeFrom, isPersonal, personalParts } from "./personal.ts";
import type { StepRow } from "./steps.ts";
import type { OAuthApp, Snapshot, SuiteRow } from "./suites.ts";

/** Every email and phone number the page's lists know an account by. */
export const detailsOnPage = (
  { accounts }: Pick<Snapshot, "accounts">,
  steps: readonly StepRow[],
  mcp: readonly McpRow[]
): readonly string[] => {
  const texts = [
    ...accounts.flatMap((account) => [emailOf(account), account.title]),
    ...steps.flatMap((step) =>
      step.accounts.flatMap(({ display_name: display, name, title }) => [
        display,
        name,
        title,
      ])
    ),
    ...mcp.flatMap((service) => service.accounts.map(({ title }) => title)),
  ];
  return [
    ...accounts.flatMap((account) =>
      account.from_email === true ? [account.title ?? account.account] : []
    ),
    ...accounts.flatMap((account) => identityName(account) ?? []),
    ...steps.flatMap((step) =>
      step.accounts.flatMap((account) => account.name ?? [])
    ),
    ...new Set(
      texts.flatMap((text = "") =>
        personalParts(text).flatMap((part) =>
          part.what === undefined ? [] : [part.text]
        )
      )
    ),
  ];
};

const STAND_IN = "OAuth app";

const covered = (
  clients: readonly OAuthApp[],
  details: readonly string[]
): readonly OAuthApp[] => {
  const gives = (text: string) =>
    isPersonal(text) || details.some((detail) => holdsMadeFrom(text, detail));
  const marked = (id: string | undefined) =>
    id !== undefined && gives(id) ? { hidesClientId: true as const } : {};
  const taken = new Set(
    clients.flatMap(({ name }) => (gives(name) ? [] : [name]))
  );
  let number = 0;
  const next = (): string => {
    if (clients.length === 1) {
      return STAND_IN;
    }
    do {
      number += 1;
    } while (taken.has(`${STAND_IN} ${number}`));
    return `${STAND_IN} ${number}`;
  };
  return clients.map((client) => ({
    ...client,
    ...marked(client.clientId),
    ...(client.agents !== undefined && {
      agents: { ...client.agents, ...marked(client.agents.clientId) },
    }),
    ...(gives(client.name) && { standIn: next() }),
  }));
};

/** The services as they stand on a stream or a shared screen: each app by a name anybody may read. */
export const withAppsCovered = (
  suites: readonly SuiteRow[],
  details: readonly string[]
): readonly SuiteRow[] =>
  suites.map((suite) => ({
    ...suite,
    ...(suite.clients !== undefined && {
      clients: covered(suite.clients, details),
    }),
    ...(suite.otherWays !== undefined && {
      otherWays: withAppsCovered(suite.otherWays, details),
    }),
  }));
