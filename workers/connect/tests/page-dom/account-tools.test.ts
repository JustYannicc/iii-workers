// @vitest-environment happy-dom
// A command-line tool shows on the account it uses, as one line of the row that is there anyway.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { test, vi } from "vitest";

import {
  answers,
  keyAccount,
  service,
  withReadiness,
} from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";
import { lineOf } from "./flow-dom.ts";

const account = (name: string) => ({
  ...keyAccount("tasks", name),
  default: name === "work",
  named: true,
  proof: "proved",
});

test("the row of a connected account names the tool that uses it, and not one that fails", async () => {
  const reply = answers([]);
  const tool = { account: "work", service: "tasks" };
  const client = fakeConsole(
    withReadiness((id, payload) => {
      switch (id) {
        case "connect::connections::list": {
          return {
            tools: [
              { ...tool, name: "tasker", works: true },
              { ...tool, name: "taskctl", works: false },
            ],
            workers: [],
          };
        }
        case "connect::services::list": {
          return {
            services: [
              {
                ...service("tasks", "Tasks", "key"),
                accounts: ["work", "home"],
              },
            ],
          };
        }
        case "connect::accounts::list": {
          return { accounts: [account("work"), account("home")] };
        }
        case "connect::mcp-accounts::list":
        case "connect::steps::list": {
          return { services: [] };
        }
        default: {
          return reply(id, payload);
        }
      }
    })
  );
  const { container } = await mountConnections(client);
  await vi.waitFor(() => {
    assert.match(
      lineOf(container, "work").textContent,
      /Also used by the command-line tool tasker\./u
    );
  });
  const work = lineOf(container, "work").textContent;
  assert.match(work, /Connected/u);
  assert.doesNotMatch(work, /taskctl/u);
  assert.doesNotMatch(lineOf(container, "home").textContent, /command-line/u);
});
