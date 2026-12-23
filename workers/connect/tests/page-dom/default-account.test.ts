// @vitest-environment happy-dom
// Which account is the default, on the whole page: moved in one press from the menu, and an error on
// the account until connect has confirmed that the server uses it.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { test, vi } from "vitest";

import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { choose, dialogIsOpen, lineOf } from "./flow-dom.ts";

const LIST = "connect::accounts::list";
const SET = "connect::accounts::set-default";
const CHOICE = { account: "work", service: "tasks" };
const NAMES = { home: "Personal", work: "Office" };

const listed = (chosen: string, pending = false) =>
  (["home", "work"] as const).map((account) => {
    const { key_unchecked: _unchecked, ...row } = keyAccount("tasks", account);
    const shown = {
      ...row,
      default: account === chosen,
      display_name: NAMES[account],
      proof: "proved" as const,
    };
    return account === chosen && pending
      ? { ...shown, delivery_pending: true }
      : shown;
  });

test("Make default waits for a check to confirm the switch after a failed copy", async () => {
  let accounts = listed("home");
  const reply = answers([]);
  const client = fakeConsole((id, payload) => {
    switch (id) {
      case LIST: {
        return { accounts };
      }
      case "connect::services::list": {
        return {
          services: [
            {
              ...service("tasks", "Tasks", "key"),
              accounts: ["home", "work"],
              declared: {
                kind: "key",
                one_copy: true,
                owner: "running",
                readers: "owner",
              },
            },
          ],
        };
      }
      case "connect::mcp-accounts::list":
      case "connect::steps::list": {
        return { services: [] };
      }
      case SET: {
        return CHOICE;
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const { container } = await mountConnections(client);
  searchList(container).find("Tasks");
  const says = (account: string) => lineOf(container, account).textContent;
  const choices = () =>
    client.calls.flatMap(({ functionId, payload }) =>
      functionId === SET ? [payload] : []
    );
  assert.match(says("Personal"), /ConnectedDefault/u);
  assert.doesNotMatch(says("Office"), /Default/u);

  await choose(container, "Office", "Make default");
  assert.equal(dialogIsOpen(), false);
  assert.deepEqual(choices(), [CHOICE]);

  const reads = async (next: typeof accounts) => {
    accounts = next;
    const before = client.calls.length;
    await act(async () => {
      await client.fire("connect::accounts::on-checks-finished", {});
    });
    // A second change within a second is read when that second is over.
    await vi.waitFor(
      () => {
        assert.ok(
          client.calls
            .slice(before)
            .some(({ functionId }) => functionId === "connect::accounts::list")
        );
      },
      { timeout: 5000 }
    );
    await act(async () => {
      await Promise.resolve();
    });
  };
  // The copy did not go through: said until a check has confirmed it, and never as connected.
  const waits = () => {
    assert.match(
      says("Office"),
      /Error.*previous account may still be in use/u
    );
    assert.doesNotMatch(says("Personal"), /Default|Error/u);
  };
  await reads(listed("work", true));
  waits();
  await reads(listed("work", true));
  waits();
  await reads(listed("work"));
  assert.match(says("Office"), /ConnectedDefault/u);
  assert.doesNotMatch(says("Office"), /previous account/u);
  assert.deepEqual(choices(), [CHOICE]);
});
