// What the machine must give the worker, from its environment: loopback http only, tokens by
// reference only, each bridge once. Anything else stops the worker at start, saying why.
import assert from "node:assert/strict";

import { test } from "vitest";

import { readMachine } from "../src/environment.ts";

const good = {
  MESSAGES_BRIDGES_NETWORKS:
    "whatsapp|http://127.0.0.1:29318|secret://MAUTRIX_WHATSAPP_PROVISIONING  signal|http://127.0.0.1:29328/|secret://MAUTRIX_SIGNAL_PROVISIONING",
  MESSAGES_BRIDGES_TOKEN: "secret://MESSAGES_BRIDGES_TOKEN",
  MESSAGES_BRIDGES_URL: "http://127.0.0.1:6167/",
  MESSAGES_BRIDGES_USER: "@iii:chats.example.org",
};

const problems = (env: Record<string, string | undefined>) => {
  const read = readMachine(env);
  return "problems" in read ? read.problems : [];
};

test("the agreed environment is read as it is written, addresses without a trailing slash", () => {
  assert.deepEqual(readMachine(good), {
    machine: {
      bridges: [
        {
          network: "whatsapp",
          secret: "secret://MAUTRIX_WHATSAPP_PROVISIONING",
          url: "http://127.0.0.1:29318",
        },
        {
          network: "signal",
          secret: "secret://MAUTRIX_SIGNAL_PROVISIONING",
          url: "http://127.0.0.1:29328",
        },
      ],
      homeserver: "http://127.0.0.1:6167",
      token: "secret://MESSAGES_BRIDGES_TOKEN",
      user: "@iii:chats.example.org",
    },
  });
});

test("an address beyond loopback, or not http, is refused, saying why", () => {
  assert.match(
    problems({
      ...good,
      MESSAGES_BRIDGES_URL: "http://matrix.example.org:6167",
    })[0] ?? "",
    /not a loopback address/u
  );
  assert.match(
    problems({ ...good, MESSAGES_BRIDGES_URL: "https://127.0.0.1:6167" })[0] ??
      "",
    /not http/u
  );
  assert.match(
    problems({
      ...good,
      MESSAGES_BRIDGES_URL: "http://user:pw@127.0.0.1:6167",
    })[0] ?? "",
    /user or password/u
  );
  assert.match(
    problems({
      ...good,
      MESSAGES_BRIDGES_NETWORKS:
        "whatsapp|http://bridge.example.org:29318|secret://X",
    })[0] ?? "",
    /not a loopback address/u
  );
});

test("a token or shared secret given as a value, not secret://NAME, is refused without repeating it", () => {
  const found = problems({
    ...good,
    MESSAGES_BRIDGES_NETWORKS:
      "whatsapp|http://127.0.0.1:29318|plain-shared-secret",
    MESSAGES_BRIDGES_TOKEN: "syt_raw_token",
  });
  assert.equal(found.length, 2);
  assert.ok(
    found.every(
      (each) =>
        !each.includes("syt_raw_token") && !each.includes("plain-shared-secret")
    )
  );
});

test("nothing set, an entry malformed, a network twice: each said", () => {
  assert.equal(problems({}).length, 4);
  assert.match(
    problems({
      ...good,
      MESSAGES_BRIDGES_NETWORKS: "whatsapp|http://127.0.0.1:1",
    })[0] ?? "",
    /network\|provisioning-url/u
  );
  assert.match(
    problems({
      ...good,
      MESSAGES_BRIDGES_NETWORKS:
        "whatsapp|http://127.0.0.1:1|secret://A whatsapp|http://127.0.0.1:2|secret://B",
    })[0] ?? "",
    /twice/u
  );
  assert.match(
    problems({ ...good, MESSAGES_BRIDGES_USER: "iii" })[0] ?? "",
    /not a Matrix user/u
  );
});
