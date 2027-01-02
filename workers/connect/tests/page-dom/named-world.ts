// The whole Connections page with emails and phone numbers on its accounts, for the tests of what each
// goes by: readable on a console of one's own, covered on a stream or a shared screen.
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";

import { Schema } from "effect";
import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, vi } from "vitest";

import {
  linkNewKey,
  replaceConsent,
  updateClient,
} from "../../src/contracts.ts";
import type { StepRow } from "../../ui/src/steps.ts";
import type {
  Account,
  ClientEntry,
  ServiceEntry,
} from "../../ui/src/suites.ts";
import {
  answers,
  chat,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { dialog } from "./flow-dom.ts";

export const signedIn = (
  id: string,
  email: string,
  day: number,
  more: Partial<Account> = {}
): Account => {
  const {
    identity_unknown: _unknown,
    key_unchecked: _unchecked,
    ...account
  } = keyAccount(id, email.replaceAll(/[@.]/gu, "-"));
  return {
    ...account,
    connected_at: `2026-03-0${day}T09:00:00Z`,
    default: day === 1,
    identity: { id: `u${day}`, name: email },
    proof: "proved",
    proved_at: "2026-12-14T09:00:00Z",
    ...more,
  };
};

export const MUSIC: ServiceEntry = {
  ...service("music", "Music", "sign_in"),
  accounts: ["ada-example-com", "bo-example-com", "cleo"],
};
export const ADA = signedIn("music", "ada@example.com", 1);
export const BO = signedIn("music", "bo@example.com", 2);
export const WORK = { ...BO, title: "Work" };
export const OUT = {
  reason: "Music signed ada@example.com out.",
  status: "needs_sign_in",
} as const;

const PHONES: StepRow = {
  ...chat,
  accounts: ["01", "02"].map((last, index) => ({
    account: index === 0 ? "main" : "main-2",
    name: `+41 79 000 00 ${last}`,
    status: "connected",
  })),
  accounts_kept: "several",
};

const APP: ClientEntry = {
  accounts_bound: ["ada-example-com", "bo-example-com"],
  client_id: "music-app",
  client_ref: "legacy",
  default: true,
  name: "Music app",
  redirect_uri: "https://engine.example.org/connect/callback",
  secret_set: true,
  services: ["music"],
  state: "set",
  suite: "music",
};

/** Another app of the same service, by the name it was saved under. */
export const appNamed = (
  name: string,
  more: Partial<ClientEntry> = {}
): ClientEntry => ({
  ...APP,
  accounts_bound: [],
  client_id: `client-${name.length}`,
  client_ref: crypto.randomUUID().replaceAll("-", ""),
  default: false,
  name,
  ...more,
});

const REMOVE = "connect::accounts::remove";
export const CONSENT = "00000000-0000-4000-8000-000000000001";

export const show = async ({
  accounts = [ADA, BO],
  clients = [APP],
  cloud = "connected",
  cloudTitle = "dana@example.com",
  phones = PHONES.accounts,
  services = [MUSIC],
}: {
  readonly accounts?: readonly Account[];
  readonly clients?: readonly ClientEntry[];
  /** How the MCP server's account stands. */
  readonly cloudTitle?: string;
  readonly cloud?: "connected" | "sign_in_again";
  readonly phones?: StepRow["accounts"];
  readonly services?: readonly ServiceEntry[];
} = {}) => {
  const reply = answers([]);
  let apps = clients;
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::services::list": {
          return {
            services: [...services, service("cloud", "Cloud", "mcp_client")],
          };
        }
        case "connect::accounts::list": {
          return { accounts };
        }
        case "connect::clients::list": {
          return { clients: apps };
        }
        case updateClient.id: {
          const { client_ref: ref, name } = Schema.decodeUnknownSync(
            updateClient.input
          )(payload);
          apps = apps.map((each) =>
            each.client_ref === ref && name !== undefined
              ? { ...each, name }
              : each
          );
          return apps.find((each) => each.client_ref === ref);
        }
        case "connect::steps::list": {
          return { services: [{ ...PHONES, accounts: phones }] };
        }
        case "connect::mcp-accounts::list": {
          return {
            services: [
              {
                accounts: [
                  {
                    by: "connect",
                    label: "main",
                    server: "cloud-main",
                    state: cloud,
                    title: cloudTitle,
                  },
                ],
                guard: "ready",
                guard_glob: "mcp::cloud-*::*",
                mcp_client: "ready",
                service: "cloud",
              },
            ],
          };
        }
        case "connect::accounts::rename": {
          return { account: BO.account, service: "music" };
        }
        case "connect::mcp-accounts::rename": {
          return { renamed: true };
        }
        case replaceConsent.id: {
          return { consent: CONSENT };
        }
        case linkNewKey.id: {
          return accounts[0];
        }
        case REMOVE: {
          return { removed: true };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const page = await mountConnections(client);
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    // The last list that is read, however it names its accounts.
    assert.match(
      page.container.textContent,
      /WhatsApp[^]*(?:Account [12]|79 000 00 0[24])/u
    );
  });
  return {
    ...page,
    removals: () =>
      client.calls.filter(({ functionId }) => functionId === REMOVE).length,
  };
};

/** The document whole: what is drawn in a dialog or a menu is outside the page's own element. */
export const everything = () => document.documentElement.outerHTML;

/** All a page holds: the document with every attribute, and what stands in its fields now. */
export const heldNow = () =>
  [
    everything(),
    ...[
      ...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
        "input, textarea"
      ),
    ].map(({ value }) => value),
  ].join("\n");

/** The console goes on a stream or a shared screen, or comes off it. */
export const onStream = async (live: boolean) => {
  await act(async () => {
    document.documentElement.toggleAttribute("data-broadcast", live);
    await setImmediate();
  });
};
/** The same until the test is over. */
export const broadcast = async () => {
  onTestFinished(async () => {
    await onStream(false);
  });
  await onStream(true);
};

export const later = (milliseconds: number) => {
  act(() => {
    vi.advanceTimersByTime(milliseconds);
  });
};

export const title = () => dialog().querySelector("h2")?.textContent;
