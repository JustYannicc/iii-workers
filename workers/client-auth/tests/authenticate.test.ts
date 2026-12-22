import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { engineClientsList } from "connect/contracts";
import { call } from "iii-effect";
import { test } from "vitest";

import { generationOf, sort } from "../src/clients.ts";
import { authenticate, NotAllowed, self } from "../src/contracts.ts";
import { fixture, limit, newKey, PROXY, run, runSilent } from "./support.ts";

const lender = (digest: string, id = "t3-lender") => ({
  digest,
  functions: ["secrets::lend::ask", "secrets::lend::get"],
  id,
});

const upgrade = (
  headers: Record<string, string>,
  endpoint = "/",
  pins = true
) =>
  call(authenticate, {
    endpoint,
    headers,
    ip_address: "127.0.0.1",
    query_params: {},
    registration_namespace: pins,
  });

test("admits a listed key from the proxy with exactly its functions, pinned to its id and key", async () => {
  const key = newKey();
  const { result } = await run(
    fixture([lender(key.digest)]),
    upgrade({ authorization: key.bearer })
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    allow_function_registration: false,
    allowed_functions: [
      "secrets::lend::ask",
      "secrets::lend::get",
      "client-auth::self",
    ],
    context: { client: "t3-lender" },
    forbidden_functions: [
      "engine::baggage::get",
      "engine::baggage::get_all",
      "engine::baggage::set",
      "engine::channels::create",
      "engine::log::debug",
      "engine::log::error",
      "engine::log::info",
      "engine::log::trace",
      "engine::log::warn",
    ],
    namespaces: { default: [] },
    registration_namespace: `c.t3-lender.${generationOf(key.digest)}`,
  });
});

test("a new key for the same client gets a new namespace", async () => {
  const first = newKey();
  const second = newKey();
  const a = await run(
    fixture([lender(first.digest)]),
    upgrade({ authorization: first.bearer })
  );
  const b = await run(
    fixture([lender(second.digest)]),
    upgrade({ authorization: second.bearer })
  );
  assert.ok(a.result._tag === "Success" && b.result._tag === "Success");
  assert.notEqual(
    a.result.success.registration_namespace,
    b.result.success.registration_namespace
  );
});

/** Every refusal must look the same to the caller: the same tag and nothing else. */
const refusedPlainly = (
  result: Awaited<ReturnType<typeof run>>["result"],
  why: string
) => {
  assert.ok(result._tag === "Failure", `${why}: expected a refusal`);
  assert.ok(result.failure instanceof NotAllowed, why);
  assert.deepEqual(
    Object.keys(result.failure).filter((key) => key !== "_tag"),
    [],
    why
  );
};

test("refuses every way in that is not a listed key on / from the proxy, all alike", async () => {
  const key = newKey();
  const other = newKey();
  const listed = () => fixture([lender(key.digest)]);
  const cases: [string, Parameters<typeof run>][] = [
    ["no header", [listed(), upgrade({})]],
    ["an unknown key", [listed(), upgrade({ authorization: other.bearer })]],
    [
      "a key in capitals",
      [listed(), upgrade({ authorization: `Bearer ${key.key.toUpperCase()}` })],
    ],
    [
      "another scheme",
      [listed(), upgrade({ authorization: `Basic ${key.key}` })],
    ],
    [
      "text after the key",
      [listed(), upgrade({ authorization: `${key.bearer} x` })],
    ],
    [
      "text before the scheme",
      [listed(), upgrade({ authorization: `x ${key.bearer}` })],
    ],
    [
      "a browser page",
      [
        listed(),
        upgrade({ authorization: key.bearer, origin: "http://127.0.0.1:3000" }),
      ],
    ],
    [
      "a browser page whose header is not in lower case",
      [
        listed(),
        upgrade({ Origin: "http://127.0.0.1", authorization: key.bearer }),
      ],
    ],
    [
      "a proxy that holds no session to a namespace",
      [listed(), upgrade({ authorization: key.bearer }, "/", false)],
    ],
    [
      "a caller the engine does not name",
      [listed(), upgrade({ authorization: key.bearer }), { caller: "" }],
    ],
    ["telemetry", [listed(), upgrade({ authorization: key.bearer }, "/otel")]],
    [
      "another caller than the proxy",
      [
        listed(),
        upgrade({ authorization: key.bearer }),
        { caller: "intruder" },
      ],
    ],
    [
      "an unnamed caller and no proxy configured",
      [
        listed(),
        upgrade({ authorization: key.bearer }),
        { caller: "", proxy: undefined },
      ],
    ],
    [
      "no proxy configured",
      [listed(), upgrade({ authorization: key.bearer }), { proxy: undefined }],
    ],
  ];
  const results = await Promise.all(
    cases.map(async ([, args]) => await run(...args))
  );
  for (const [index, { result }] of results.entries()) {
    refusedPlainly(result, cases[index]?.[0] ?? "case");
  }
});

test("a record whose digest is that of nothing never admits a request without a key", async () => {
  const empty = createHash("sha256").update("", "ascii").digest("hex");
  const { result } = await run(fixture([lender(empty)]), upgrade({}));
  refusedPlainly(result, "empty digest");
});

test("refuses a key whose record asks above the ceiling, has limits nothing enforces, is malformed or shared", async () => {
  const key = newKey();
  const cases: [string, ReturnType<typeof fixture>][] = [
    [
      "above the ceiling",
      fixture([
        {
          ...lender(key.digest),
          functions: ["secrets::lend::ask", "mail::send"],
        },
      ]),
    ],
    [
      "limited, for functions that enforce no limits",
      fixture([{ ...lender(key.digest), limits: [limit()] }]),
    ],
    ["no functions", fixture([{ ...lender(key.digest), functions: [] }])],
    [
      "a pattern",
      fixture([{ ...lender(key.digest), functions: ["secrets::lend::*"] }]),
    ],
    [
      "a function named twice",
      fixture([
        {
          ...lender(key.digest),
          functions: ["secrets::lend::ask", "secrets::lend::ask"],
        },
      ]),
    ],
    [
      "more functions than a client may have",
      fixture([
        {
          ...lender(key.digest),
          functions: Array.from({ length: 257 }, (_, at) => `mail::f${at}`),
        },
      ]),
    ],
    [
      "two records with one id",
      fixture([lender(key.digest), lender(newKey().digest)]),
    ],
    [
      "two records with one digest",
      fixture([lender(key.digest), lender(key.digest, "other")]),
    ],
  ];
  const results = await Promise.all(
    cases.map(
      async ([, state]) =>
        await run(state, upgrade({ authorization: key.bearer }), {
          grantable: [
            "secrets::lend::ask",
            "secrets::lend::get",
            ...Array.from({ length: 257 }, (_, at) => `mail::f${at}`),
          ],
        })
    )
  );
  for (const [index, { result }] of results.entries()) {
    refusedPlainly(result, cases[index]?.[0] ?? "case");
  }
});

test("refuses an id, a digest or an empty list of limits connect's contract would not let through either", () => {
  const { digest } = newKey();
  const { admitted, refused } = sort(
    [
      lender(digest, "T3.lender"),
      lender(digest.toUpperCase(), "capitals"),
      { ...lender(newKey().digest, "no-limits-left"), limits: [] },
    ],
    () => "none"
  );
  assert.deepEqual(admitted, []);
  assert.deepEqual(refused, [
    { client: "(malformed id)", reason: "malformed" },
    { client: "capitals", reason: "malformed" },
    { client: "no-limits-left", reason: "malformed" },
  ]);
});

test("nobody may observe authenticate, whose input holds the bearer, or self, which every client holds", () => {
  assert.equal(authenticate.observable, false);
  assert.equal(self.observable, false);
});

test("refuses once connect has not answered for five seconds", async () => {
  const key = newKey();
  const { result, waited } = await runSilent(
    fixture([lender(key.digest)]),
    engineClientsList.id,
    upgrade({ authorization: key.bearer }),
    PROXY
  );
  assert.ok(waited);
  refusedPlainly(result, "connect silent");
});

test("refuses when connect does not answer", async () => {
  const key = newKey();
  const state = fixture([lender(key.digest)]);
  state.connectAway = true;
  const { result } = await run(state, upgrade({ authorization: key.bearer }));
  refusedPlainly(result, "connect away");
});

test("neither the key nor its digest reaches a wide event, admitted or refused", async () => {
  const key = newKey();
  const admitted = await run(
    fixture([lender(key.digest)]),
    upgrade({ authorization: key.bearer })
  );
  const refused = await run(
    fixture([lender(newKey().digest)]),
    upgrade({ authorization: key.bearer })
  );
  for (const { events } of [admitted, refused]) {
    assert.ok(events.length > 0);
    const text = JSON.stringify(events);
    assert.ok(!text.includes(key.key), "key on a wide event");
    assert.ok(!text.includes(key.digest), "digest on a wide event");
  }
  assert.ok(JSON.stringify(admitted.events).includes("t3-lender"));
});

test("the proxy's own name is what decides, not anything the upgrade carries", async () => {
  const key = newKey();
  const { result } = await run(
    fixture([lender(key.digest)]),
    upgrade({ authorization: key.bearer, "x-iii-worker": PROXY }),
    { caller: "rbac-proxy" }
  );
  refusedPlainly(result, "wrong proxy instance");
});
