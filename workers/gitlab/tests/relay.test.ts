// The way for Git to fetch a project: for the ide worker alone, for the project as GitLab has it now,
// at the GitLab the account is connected at. Connect, which has the token, is a stand-in.
import assert from "node:assert/strict";

import { closeGitRelay, openGitRelay } from "connect/contracts";
import { Effect } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { closeRelay, openRelay } from "../src/contracts.ts";
import { gitlab, ok, project, user } from "./fixtures.ts";

const HASH = "5b".repeat(32);
const asked = { repository: "team/engine", secret_sha256: HASH };

const world = ({ caller = "ide", site = "gitlab.example.com" } = {}) => {
  const relayed: unknown[] = [];
  const made = gitlab(
    ({ path }) => ok(path.endsWith("/user") ? user : project),
    {
      caller: { worker: caller },
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId === openGitRelay.id) {
          relayed.push(payload);
          return Effect.succeed({ account: "work", id: "relay-1", port: 4711 });
        }
        if (functionId === closeGitRelay.id) {
          relayed.push(payload);
          return Effect.succeed({ closed: true });
        }
        return proceed;
      },
      site,
    }
  );
  return { ...made, relayed };
};

test("the ide worker gets a port, and what the project and the account are called now", async () => {
  const { relayed, run } = world();
  const opened = await run(call(openRelay, asked));
  assert.ok(opened._tag === "Success", String(opened));
  assert.ok("port" in opened.success, JSON.stringify(opened.success));
  assert.deepEqual(opened.success.repository, {
    full_name: "team/engine",
    id: 42,
    visibility: "private",
  });
  assert.equal(opened.success.login, "ada");
  assert.equal(opened.success.host, "gitlab.example.com");
  assert.equal(opened.success.port, 4711);
  assert.deepEqual(relayed, [
    {
      account: opened.success.account,
      host: "gitlab.example.com",
      path: "team/engine",
      secret_sha256: HASH,
      service: "gitlab",
    },
  ]);
  const closed = await run(call(closeRelay, { id: "relay-1" }));
  assert.ok(closed._tag === "Success" && closed.success.closed);
});

test("any other caller is refused before anything is asked", async () => {
  for (const caller of ["harness", "browser:console-1", "ide-2"]) {
    const { relayed, run, sent } = world({ caller });
    // oxlint-disable-next-line no-await-in-loop -- a world of its own each
    const opened = await run(call(openRelay, asked));
    assert.ok(opened._tag === "Failure", caller);
    assert.equal(opened.failure._tag, "NotForThisCaller");
    // oxlint-disable-next-line no-await-in-loop
    const closed = await run(call(closeRelay, { id: "relay-1" }));
    assert.ok(closed._tag === "Failure", caller);
    assert.deepEqual([sent.length, relayed.length], [0, 0], caller);
  }
});

test("a project at another GitLab than the account's is not opened with it", async () => {
  const { relayed, run, sent } = world();
  const elsewhere = { ...asked, host: "gitlab.com" };
  for (const input of [elsewhere, { ...elsewhere, account: "work" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as the ide worker would
    const opened = await run(call(openRelay, input));
    assert.ok(opened._tag === "Success", String(opened));
    assert.deepEqual(opened.success, { refused: "other_host" });
  }
  assert.deepEqual([sent.length, relayed.length], [0, 0]);
});

test("why GitLab does not let the account in is one word", async () => {
  const words = [
    [401, "bad_token"],
    [403, "forbidden"],
    [404, "not_found"],
    [429, "rate_limited"],
    [500, "failed"],
  ] as const;
  for (const [status, refused] of words) {
    const relayed: unknown[] = [];
    const { run } = gitlab(() => ({ body: { message: "no" }, status }), {
      caller: { worker: "ide" },
      intercept: ({ functionId, payload }, proceed) => {
        if (functionId === openGitRelay.id) {
          relayed.push(payload);
        }
        return proceed;
      },
    });
    // oxlint-disable-next-line no-await-in-loop -- a world of its own each
    const opened = await run(call(openRelay, asked));
    assert.ok(opened._tag === "Success", String(opened));
    assert.deepEqual(opened.success, { refused }, String(status));
    assert.equal(relayed.length, 0);
  }
});
