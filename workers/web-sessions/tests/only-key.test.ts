// A header from a stored value whose path has `*`: the only key there, for a site that files what it keeps
// under an id of the account's. Where there is none or more than one key nothing is taken, and nothing is
// said of what is there. That the page itself reads such a path alike is in page-scripts.test.ts.
import assert from "node:assert/strict";

import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { call } from "iii-effect";
import { test } from "vitest";

import { fieldOf } from "../src/auth.ts";
import { CONTRACT, json, register } from "../src/contracts.ts";
import { saveAccount } from "../src/records.ts";
import { fakeBrowser } from "../src/testing/fake-browser.ts";
import { harness, until } from "./harness.ts";

const garden = "https://garden.example.com";
const field = "plots.*.gate.pass";
const diary = (plots: Readonly<Record<string, string>>) =>
  JSON.stringify({
    plots: Object.fromEntries(
      Object.entries(plots).map(([plot, pass]) => [plot, { gate: { pass } }])
    ),
    season: 2026,
  });
const ONE = diary({ "plot-17": "rosehip" });
const SEVERAL = diary({ "plot-17": "rosehip", "plot-31": "foxglove" });

test.each([
  ["the only key", ONE, field, "rosehip"],
  ["the only key at the end", '{"pass":{"a":"rosehip"}}', "pass.*", "rosehip"],
  ["no key", diary({}), field, undefined],
  ["several keys", SEVERAL, field, undefined],
  ["no object to have keys", '{"plots":"rosehip"}', field, undefined],
  ["nothing there", '{"plots":null}', field, undefined],
  [
    "a key by its name among several",
    SEVERAL,
    "plots.plot-31.gate.pass",
    "foxglove",
  ],
  ["a name that is not there", ONE, "plots.plot-9.gate.pass", undefined],
  ["something that is no text", ONE, "plots.*.gate", undefined],
  ["no JSON", "rosehip", field, undefined],
])("a path reads %s", (_what, stored, path, value) => {
  assert.equal(fieldOf(stored, path), value);
});

const who = { account: "allotment", site: "stand-in" };

/** One call of a site that lets in whoever brings a pass, with the diary its page kept. */
const visit = async (stored: string) => {
  const passes: (string | null)[] = [];
  const browser = fakeBrowser({
    send: async (url, init) => {
      await Promise.resolve();
      if (url.pathname !== "/beds") {
        return new Response("Garden");
      }
      const pass = new Headers(init.headers).get("x-gate-pass");
      passes.push(pass);
      return Response.json({ beds: 4 }, { status: pass === null ? 401 : 200 });
    },
  });
  const h = harness({ browser, testClock: true });
  const result = await h.run(
    Effect.gen(function* beds() {
      yield* call(register, {
        apis: [
          {
            auth: [
              {
                field,
                header: "x-gate-pass",
                origin: garden,
                storage: "diary",
              },
            ],
            origin: garden,
          },
        ],
        contract: CONTRACT,
        endpoints: [{ method: "GET", path: "/beds" }],
        id: who.site,
        name: "Garden",
        origins: [garden],
        pages: [],
        signed_in: { endpoint: "/beds" },
        transport: "page",
      });
      h.kept.set(`${who.site}/${who.account}`, {
        cookies: [],
        hosts: ["garden.example.com"],
        saved_at: "",
        storage: { [garden]: { diary: stored } },
      });
      yield* saveAccount({ ...who, state: "connected" });
      const task = yield* Effect.forkChild(
        Effect.result(call(json, { ...who, method: "GET", path: "/beds" }))
      );
      yield* until(
        "the call",
        TestClock.adjust(250).pipe(Effect.map(() => task.pollUnsafe())),
        (exit) => exit !== undefined
      );
      return yield* Fiber.join(task);
    })
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  return { answer: result.success, events: JSON.stringify(h.events), passes };
};

test("a call carries the value under the only key", async () => {
  const { answer, passes } = await visit(ONE);
  assert.equal(answer._tag, "Success", JSON.stringify(answer));
  assert.deepEqual(passes, ["rosehip"]);
});

test.each([
  ["several keys", SEVERAL],
  ["no key", diary({})],
])(
  "with %s a call goes without the header, and its failure says nothing of them",
  async (_what, stored) => {
    const { answer, events, passes } = await visit(stored);
    assert.ok(answer._tag === "Failure", JSON.stringify(answer));
    assert.ok(passes.length > 0);
    assert.deepEqual(new Set(passes), new Set([null]));
    const { failure } = answer;
    const message = failure instanceof Error ? failure.message : "";
    const said = `${JSON.stringify(failure)} ${message} ${events}`;
    assert.doesNotMatch(said, /plot-|rosehip|foxglove/u);
  }
);
