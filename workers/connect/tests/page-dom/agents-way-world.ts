// A Connections page with the two sign-ins of one account and the answers its saves can get.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { fakeConsole, typedFailure } from "iii-effect-ui/testing";
import { act } from "react";

import {
  agentsWaySeen,
  chooseAgentsWay,
  leaveOutServices,
  listAccounts,
} from "../../src/contracts.ts";
import { sample } from "../../ui/fixtures/sample.ts";
import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { dialog, pressInMenu } from "./one-dialog.ts";

export type Way = Pick<Account, "account_id" | "agents_tools" | "agents_way">;
const changed = (id: string) =>
  typedFailure(id, {
    _tag: "SignInFailed",
    kind: "wrong_person",
    reason: "Account replaced",
    said: { id: "accounts.agents-changed", args: {} },
  });
export const OWN = "google-agent-tools";
export const SIGN_IN = "Google's tools for agents";
const WHO = "ada@example.com at Google";
const services: readonly ServiceEntry[] = [
  ...sample.services.flatMap((member) =>
    member.suite === "google" ? [{ ...member, agent_tools: true as const }] : []
  ),
  {
    accounts: ["main"],
    apart: {
      because: "Asked for separately",
      ended: "Sign in again.",
      with: "google",
    },
    id: OWN,
    name: SIGN_IN,
    sign_in_url: "https://engine.example.com/connect/start",
    suite: "google-agents",
    suite_name: SIGN_IN,
    takes: "sign_in",
    unticked_because: "Asked for separately",
  },
];

export const open = async (
  initial: Way | undefined,
  {
    fail,
    unticked = false,
    keep = true,
    offered = true,
    afterSeen,
    counts = { copies: 0, deliveries: 0 },
  }: {
    readonly afterSeen?: Way;
    readonly counts?: (typeof chooseAgentsWay.output.Type)["still_out"];
    readonly offered?: boolean;
    readonly fail?: string;
    readonly unticked?: boolean;
    readonly keep?: boolean;
  } = {}
) => {
  const [, main] = sample.accounts;
  assert.ok(main);
  let way = initial;
  const other = answers([]);
  const writes: unknown[] = [];
  const choose = (input: typeof chooseAgentsWay.input.Type) => {
    if (fail === "changed") {
      way = undefined;
      throw changed(chooseAgentsWay.id);
    }
    const { account: _name, account_id, service, ...fields } = input;
    if (keep) {
      way =
        initial?.agents_tools?.switched_off === true
          ? undefined
          : {
              ...initial,
              account_id,
              agents_way: {
                ...(initial?.agents_way !== "unknown" && initial?.agents_way),
                ...fields,
                account_id,
                suite: service,
                chosen_at: "2027-01-02T10:00:00Z",
              },
            };
    }
    return { ...fields, still_out: counts };
  };
  const seen = (payload: typeof agentsWaySeen.input.Type) => {
    writes.push(payload);
    if (fail === agentsWaySeen.id) {
      throw new Error("Not saved");
    }
    way = afterSeen;
    if (fail === "changed") {
      throw changed(agentsWaySeen.id);
    }
    if (fail === "gone") {
      throw typedFailure(agentsWaySeen.id, { _tag: "NotInList" });
    }
    return {};
  };
  const client = fakeConsole((id, payload) => {
    if (id === listAccounts.id) {
      const account = { ...main, ...way };
      return {
        accounts: unticked
          ? [{ ...account, left_out: [OWN] }]
          : [account, { ...main, service: "google-agents", services: [OWN] }],
      };
    }
    if (id === "connect::services::list") {
      return {
        services: offered
          ? services
          : services.filter(({ id: service }) => service !== OWN),
      };
    }
    if (id === "connect::clients::list") {
      return {
        clients: sample.clients.slice(0, 1).map((app) => ({
          ...app,
          agents: {
            client_id: "second",
            how: "Create an app.",
            secret_set: true,
          },
        })),
      };
    }
    if (id === agentsWaySeen.id) {
      return seen(Schema.decodeUnknownSync(agentsWaySeen.input)(payload));
    }
    if (id === chooseAgentsWay.id || id === leaveOutServices.id) {
      writes.push(payload);
      if (fail === "missing") {
        throw Object.assign(new Error("missing handler"), {
          code: "function_not_found",
        });
      }
      if (fail === id) {
        throw new Error("Not saved");
      }
      if (id === leaveOutServices.id) {
        return main;
      }
      return choose(Schema.decodeUnknownSync(chooseAgentsWay.input)(payload));
    }
    return other(id, payload);
  });
  const page = await mountConnections(client);
  const show = async () => {
    await pressInMenu(page.press, WHO, "What it may do");
  };
  await show();
  return {
    ...page,
    show,
    writes,
    row: () => page.container.textContent,
    elsewhere: async (next: Way) => {
      way = next;
      await act(async () => {
        await client.fire(chooseAgentsWay.id, next);
      });
    },
  };
};

export const field = (name: string) => {
  const label = [...dialog().querySelectorAll("label")].find(
    ({ textContent }) => textContent === name
  );
  assert.ok(label, name);
  const input = dialog().querySelector(`[id="${label.htmlFor}"]`);
  assert.ok(input instanceof HTMLInputElement);
  return input;
};

export const tick = async (name: string) => {
  await act(async () => {
    field(name).click();
    await Promise.resolve();
  });
};
