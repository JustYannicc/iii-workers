// @vitest-environment happy-dom
// The MCP accounts come from a list of their own, which can take longer than the others. By name the
// page doesn't wait for it: its rows have their places, say Checking and offer nothing until then.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { act } from "react";
import { onTestFinished, test, vi } from "vitest";

import { answers, keyAccount, service } from "../service-answers.ts";
import { mountConnections } from "./connections-page.ts";

const lapsed = {
  ...keyAccount("music", "home"),
  status: "needs_sign_in" as const,
};

/** The page while the MCP accounts are still to come, and what lets them in. */
const mount = async (account: Readonly<Record<string, string>>) => {
  const reply = answers([]);
  const mcp = Promise.withResolvers<undefined>();
  const client = fakeConsole(async (id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return {
          services: [
            service("clouds", "Clouds", "mcp_client"),
            service("music", "Music", "key"),
            service("albums", "Albums", "key"),
          ],
        };
      }
      case "connect::accounts::list": {
        return { accounts: [lapsed] };
      }
      case "connect::steps::list": {
        return { services: [] };
      }
      case "connect::mcp-accounts::list": {
        await mcp.promise;
        return {
          services: [
            {
              accounts: [
                {
                  by: "connect",
                  label: "main",
                  server: "clouds-main",
                  ...account,
                },
              ],
              guard: "ready",
              guard_glob: "mcp::clouds-*::*",
              mcp_client: "ready",
              service: "clouds",
            },
          ],
        };
      }
      default: {
        return await reply(id, payload);
      }
    }
  });
  const page = await mountConnections(client);
  const names = () =>
    [...page.container.querySelectorAll("h3")].map(
      ({ textContent }) => textContent
    );
  const row = () => {
    const found = [...page.container.querySelectorAll("section")].find(
      (each) => each.querySelector("h3")?.textContent === "Clouds"
    );
    assert.ok(found);
    return found;
  };
  const comes = async () => {
    await act(async () => {
      mcp.resolve(undefined);
      await Promise.resolve();
    });
  };
  const needsYou = () =>
    [...page.container.querySelectorAll("h2")].some(
      ({ textContent }) => textContent === "Needs you"
    );
  return { ...page, comes, names, needsYou, row };
};

test("by name nothing waits for the MCP accounts: their row says Checking, offers nothing, and keeps its place once they are in", async () => {
  const { comes, container, names, needsYou, row } = await mount({
    proof: "proved",
    proved_at: new Date().toISOString(),
    state: "connected",
  });
  await vi.waitFor(() => {
    assert.ok(needsYou());
  });
  const before = names();
  assert.match(row().textContent, /Checking/u);
  assert.doesNotMatch(row().textContent, /Add account|Connected/u);
  assert.equal(row().querySelectorAll("button").length, 0);
  assert.match(container.textContent, /1 needs attention\./u);
  const connected = /(?<count>\d+) of (?<all>\d+) connected/u;
  const count = () =>
    Number(connected.exec(container.textContent)?.groups?.count);
  const had = count();
  await comes();
  await vi.waitFor(() => {
    assert.match(row().textContent, /Connected/u);
  });
  assert.match(row().textContent, /Add account/u);
  assert.deepEqual(names(), before);
  assert.equal(count(), had + 1);
});

test("in another order the list above waits for them, as the order does", async () => {
  localStorage.setItem("connect.services-sort", "attention");
  onTestFinished(() => {
    localStorage.clear();
  });
  const { comes, needsYou, row } = await mount({ state: "sign_in_again" });
  assert.match(row().textContent, /Checking/u);
  assert.equal(needsYou(), false);
  await comes();
  await vi.waitFor(() => {
    assert.ok(needsYou());
  });
});

test("a first read that failed is not taken for one still to come when it is made again", async () => {
  const reply = answers([]);
  const again = Promise.withResolvers<undefined>();
  let reads = 0;
  const client = fakeConsole(async (id, payload) => {
    if (id === "connect::services::list") {
      return { services: [service("clouds", "Clouds", "mcp_client")] };
    }
    if (id === "connect::mcp-accounts::list") {
      reads += 1;
      if (reads > 1) {
        await again.promise;
      }
      throw new Error("not now");
    }
    return await reply(id, payload);
  });
  const { container } = await mountConnections(client);
  await vi.waitFor(() => {
    assert.match(container.textContent, /Clouds/u);
    assert.doesNotMatch(container.textContent, /Checking/u);
  });
  const before = reads;
  const retry = [...container.querySelectorAll("button")].find(
    ({ textContent }) => textContent === "Check MCP accounts"
  );
  assert.ok(retry, container.textContent);
  await act(async () => {
    retry.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    assert.equal(reads, before + 1);
  });
  assert.doesNotMatch(container.textContent, /Checking/u);
  await act(async () => {
    again.resolve(undefined);
    await Promise.resolve();
  });
});
