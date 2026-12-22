// A client's limits: given only with functions that enforce them, answered by check to a function
// that says it does, and read fresh at each call.
import assert from "node:assert/strict";

import { call } from "iii-effect";
import { test } from "vitest";

import { generationOf } from "../src/clients.ts";
import {
  authenticate,
  check,
  refuseObserver,
  status,
} from "../src/contracts.ts";
import { fixture, limit, newKey, PROXY, run } from "./support.ts";
import type { Listed } from "./support.ts";

const LIST = "forge-reads::gitlab::mr::list";
const IDENTITY = "forge-reads::gitlab::user::view";
const PLAIN = "secrets::lend::ask";
const GRANTABLE = [
  PLAIN,
  { id: LIST, limits: "repository" },
  { id: IDENTITY, limits: "account" },
];
const CONNECTION = "conn-viewer";
const READS = { caller: "forge-reads", grantable: GRANTABLE };

/** A viewer signed in with these functions and limits, and a call about its connection. */
const viewer = (functions = [LIST, IDENTITY], limits?: Listed["limits"]) => {
  const { digest } = newKey();
  const state = fixture([
    {
      digest,
      functions,
      id: "viewer",
      ...(limits !== undefined && { limits }),
    },
  ]);
  state.workers.set(
    CONNECTION,
    `rbac-proxy:c.viewer.${generationOf(digest)}::app`
  );
  return state;
};

const ask = (function_id: string, applies?: "account" | "repository") =>
  call(check, {
    function_id,
    worker_id: CONNECTION,
    ...(applies !== undefined && { applies }),
  });

test("a repository read is told every limit whole, the identity read the accounts alone", async () => {
  const second = limit({
    account: "9a8b7c6d-1234-4abc-9def-001122334455",
    host: "code.example.org:8443",
    repositories: ["Team/Sub/Repo", "team/other"],
  });
  const state = viewer([LIST, IDENTITY], [limit(), second]);
  const read = await run(state, ask(LIST, "repository"), READS);
  assert.ok(read.result._tag === "Success");
  assert.deepEqual(read.result.success, {
    client: "viewer",
    limits: [limit(), second],
  });
  const identity = await run(state, ask(IDENTITY, "account"), READS);
  assert.ok(identity.result._tag === "Success");
  assert.deepEqual(identity.result.success, {
    client: "viewer",
    limits: [limit(), second].map(({ account, host, service }) => ({
      account,
      host,
      service,
    })),
  });
});

test("a function that says it enforces something else than it is listed for is refused", async () => {
  const asks = {
    "a plain function that says account": [PLAIN, "account"],
    "a plain function that says repository": [PLAIN, "repository"],
    "a repository read that says account": [LIST, "account"],
    "a repository read that says nothing": [LIST, undefined],
    "the identity read that says nothing": [IDENTITY, undefined],
    "the identity read that says repository": [IDENTITY, "repository"],
  } as const;
  const answers = await Promise.all(
    Object.entries(asks).map(async ([why, [id, applies]]) => {
      const state =
        id === PLAIN ? viewer([PLAIN]) : viewer([LIST, IDENTITY], [limit()]);
      const { result } = await run(state, ask(id, applies), READS);
      return [why, result] as const;
    })
  );
  for (const [why, result] of answers) {
    assert.ok(result._tag === "Failure", why);
    assert.equal(result.failure._tag, "NotAllowed", why);
  }
});

test("narrowed between two calls, the second is told the narrower limit, and none left refuses", async () => {
  const state = viewer(
    [LIST],
    [limit({ repositories: ["group/project", "group/other"] })]
  );
  const [client] = state.clients;
  assert.ok(client !== undefined);
  const before = await run(state, ask(LIST, "repository"), READS);
  client.limits = [limit()];
  const after = await run(state, ask(LIST, "repository"), READS);
  assert.ok(before.result._tag === "Success");
  assert.ok(after.result._tag === "Success");
  assert.deepEqual(after.result.success.limits, [limit()]);
  delete client.limits;
  const unlimited = await run(state, ask(LIST, "repository"), READS);
  assert.ok(unlimited.result._tag === "Failure");
  assert.equal(unlimited.result.failure._tag, "NotAllowed");
});

test("a record whose functions and limits do not fit together is refused whole, and status says why", async () => {
  const { repositories: _none, ...account } = limit({ service: "github" });
  const records: readonly (readonly [Omit<Listed, "digest">, string])[] = [
    [{ functions: [LIST], id: "no-limits" }, "limits_missing"],
    [
      { functions: [LIST], id: "no-repository", limits: [limit(), account] },
      "limits_missing",
    ],
    [
      { functions: [LIST, PLAIN], id: "one-plain", limits: [limit()] },
      "limits_ignored",
    ],
    [
      {
        functions: [LIST],
        id: "twice",
        limits: [limit(), limit({ repositories: ["a/b"] })],
      },
      "malformed",
    ],
    [
      { functions: [LIST, "mail::send"], id: "not-listed", limits: [limit()] },
      "above_ceiling",
    ],
  ];
  const signing = records.map(([record, reason]) => ({
    key: newKey(),
    reason,
    record,
  }));
  const state = fixture(
    signing.map(({ key, record }) => ({ ...record, digest: key.digest }))
  );
  const said = await run(state, call(status, {}), { grantable: GRANTABLE });
  assert.ok(said.result._tag === "Success");
  assert.deepEqual(
    said.result.success.refused,
    signing.map(({ reason, record }) => ({ client: record.id, reason }))
  );
  const upgrades = await Promise.all(
    signing.map(
      async ({ key }) =>
        await run(
          state,
          call(authenticate, {
            endpoint: "/",
            headers: { authorization: key.bearer },
            registration_namespace: true,
          }),
          { grantable: GRANTABLE }
        )
    )
  );
  for (const { result } of upgrades) {
    assert.ok(result._tag === "Failure");
  }
});

test("no wide event names a limit's account, host or repository", async () => {
  const { events, result } = await run(
    viewer([LIST, IDENTITY], [limit()]),
    ask(LIST, "repository"),
    READS
  );
  assert.ok(result._tag === "Success");
  const text = JSON.stringify(events);
  for (const value of [limit().account, limit().host, "group/project"]) {
    assert.ok(!text.includes(value), value);
  }
});

test("nobody may observe check, whose answer is what a client may read", () => {
  assert.equal(check.observable, false);
});

test("no client may observe anything: the proxy's hook is refused, whoever asks", async () => {
  const asked = await Promise.all(
    [PROXY, "forge-reads", ""].map(
      async (caller) =>
        await run(fixture(), call(refuseObserver, {}), { caller })
    )
  );
  for (const { result } of asked) {
    assert.ok(result._tag === "Failure");
    assert.equal(result.failure._tag, "NotAllowed");
  }
});
