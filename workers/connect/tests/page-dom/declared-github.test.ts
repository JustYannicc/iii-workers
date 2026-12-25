// @vitest-environment happy-dom
// A sign-in whose copy waits for the person's Allow, in its three states, on the whole page.
import assert from "node:assert/strict";

import { fakeConsole } from "iii-effect-ui/testing";
import { test } from "vitest";

import type { Account, ServiceEntry } from "../../ui/src/suites.ts";
import { answers, service } from "../service-answers.ts";
import { mountConnections, searchList } from "./connections-page.ts";
import { buttonIn, dialog, lineOf, pressIn } from "./flow-dom.ts";

const serveOrigin = (network: string) =>
  `https://connect.${network}.ts.net:8443`;
const SERVE = serveOrigin("example");
const REVIEW = `${SERVE}/connect/deliver?service=github&account=main`;

const draw = async (base: string, step: "setup" | "review" | "allowed") => {
  const connected = step !== "setup";
  const github: ServiceEntry = {
    ...service("github", "GitHub", "sign_in"),
    accounts: connected ? ["main"] : [],
    connecting: { app_from: { url: "https://example.com/settings/apps/new" } },
    declared: {
      kind: "key",
      one_copy: true,
      owner: "running",
      readers: "owner",
      review_accounts:
        step === "review" ? [{ account: "main", url: REVIEW }] : [],
    },
  };
  const account: Account = {
    account: "main",
    connected_at: "2026-01-01T00:00:00Z",
    default: true,
    sign_in_url: "https://engine.example.com/connect/github",
    ...(step === "allowed"
      ? { delivers: true as const }
      : { delivery_pending: true as const }),
    identity: { id: "101", name: "example-login" },
    labels: [],
    scopes: ["read:user", "repo"],
    service: "github",
    services: ["github"],
    proof: "proved",
    status: "connected",
  };
  const client = {
    accounts_bound: connected ? ["main"] : [],
    default: connected,
    name: "GitHub",
    redirect_uri: `${base}/connect/callback`,
    secret_set: connected,
    services: ["github"],
    state: connected ? "set" : "needed",
    suite: "github",
  };
  const reply = answers([]);
  const host = fakeConsole((id, payload) => {
    switch (id) {
      case "connect::services::list": {
        return { services: [github] };
      }
      case "connect::accounts::list": {
        return { accounts: connected ? [account] : [] };
      }
      case "connect::clients::list": {
        return { clients: [client] };
      }
      case "connect::mcp-accounts::list":
      case "connect::steps::list": {
        return { services: [] };
      }
      default: {
        return reply(id, payload);
      }
    }
  });
  const page = await mountConnections(host);
  searchList(page.container).find("GitHub");
  return page;
};

test.for([SERVE, "https://auth.example.com"])(
  "GitHub with its callback at %s has to be allowed, on Serve, before it is used",
  async (base) => {
    const setup = await draw(base, "setup");
    await setup.press("Add account for GitHub");
    assert.ok(dialog().textContent.includes(`${base}/connect/callback`));
    await pressIn(dialog(), "Cancel");

    const waiting = await draw(base, "review");
    const line = lineOf(waiting.container, "example-login");
    assert.match(line.textContent, /Error.*until you allow it/u);
    assert.doesNotMatch(line.textContent, /Connected|next check/u);
    const allow = line.querySelector("a");
    assert.deepEqual([allow?.textContent, allow?.href], ["Allow", REVIEW]);
    assert.equal(
      buttonIn(waiting.container, "Add account for GitHub").disabled,
      false
    );

    const allowed = await draw(base, "allowed");
    const used = lineOf(allowed.container, "example-login");
    assert.equal(used.querySelector("a"), null);
    assert.match(used.textContent, /Connected/u);
    assert.doesNotMatch(document.body.textContent, /GH_TOKEN|secret:\/\//iu);
  }
);
