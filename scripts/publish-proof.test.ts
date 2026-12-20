import assert from "node:assert/strict";

import { test } from "vitest";

import { optOf, recordsProof } from "./publish-proof.ts";
import {
  bumpMessage,
  INCOMPATIBLE,
  publishArgs,
  publishedSha256,
  standing,
} from "./registry.ts";

const ids = ["events::search", "events::on-config-change", "connect::status"];
const proof = {
  call: "events::search",
  proven: "2026-12-14",
  trace: "0123456789abcdef0123456789abcdef",
};
type Publish = boolean | string | Readonly<Record<string, string>>;
const withPublish = (publish: Publish) =>
  JSON.stringify({ iii: { publish }, name: "events" });
const problemsOf = (publish: Publish): readonly string[] => {
  const opt = optOf(withPublish(publish), "events", ids);
  return opt.kind === "refused" ? opt.problems : [];
};

test("a worker without iii.publish stays off the registry", () => {
  assert.deepEqual(optOf('{ "name": "events" }', "events", ids), {
    kind: "off",
  });
  assert.deepEqual(optOf('{ "iii": {} }', "events", ids), { kind: "off" });
});

test("a complete proof opts the worker in", () => {
  assert.deepEqual(optOf(withPublish(proof), "events", ids), {
    kind: "proof",
    proof,
  });
  assert.equal(recordsProof(withPublish(proof), "events"), true);
});

test("the old switch is refused, saying to record proof", () => {
  for (const old of [true, "yes"]) {
    const [problem = ""] = problemsOf(old);
    assert.match(problem, /no longer enough/u);
    assert.match(problem, /proven/u);
  }
  assert.equal(recordsProof(withPublish(true), "events"), false);
});

test("publish: false is the same as no field", () => {
  assert.deepEqual(optOf(withPublish(false), "events", ids), { kind: "off" });
});

test("a template is refused even with a complete proof", () => {
  const greeter = JSON.stringify({
    iii: { publish: { ...proof, call: "greeter::greet" } },
    name: "greeter",
  });
  const opt = optOf(greeter, "greeter", ["greeter::greet"]);
  assert.equal(opt.kind, "refused");
  assert.match(
    opt.kind === "refused" ? opt.problems.join("\n") : "",
    /template/u
  );
  assert.equal(recordsProof(greeter, "greeter"), false);
});

test("a proof from a day still to come is refused", () => {
  assert.match(
    problemsOf({ ...proof, proven: "2999-01-01" }).join("\n"),
    /still to come/u
  );
  // Today anywhere on Earth is not the future: UTC+14 is a day ahead of UTC.
  const now = Date.parse("2026-12-14T12:00:00Z");
  assert.equal(
    optOf(withPublish({ ...proof, proven: "2026-12-15" }), "events", ids, now)
      .kind,
    "proof"
  );
  assert.equal(
    optOf(withPublish({ ...proof, proven: "2026-12-16" }), "events", ids, now)
      .kind,
    "refused"
  );
});

test("an all-zero trace is refused", () => {
  assert.match(
    problemsOf({ ...proof, trace: "0".repeat(32) }).join("\n"),
    /not all zero/u
  );
});

test("each missing or malformed field is named", () => {
  assert.deepEqual(problemsOf({}).length, 3);
  assert.match(
    problemsOf({ ...proof, proven: "14.12.2026" }).join("\n"),
    /YYYY/u
  );
  assert.match(
    problemsOf({ ...proof, proven: "2026-02-30" }).join("\n"),
    /YYYY/u
  );
  assert.match(
    problemsOf({ ...proof, trace: "0123456789ABCDEF0123456789ABCDEF" }).join(
      "\n"
    ),
    /trace/u
  );
  assert.match(problemsOf({ ...proof, trace: "abc" }).join("\n"), /trace/u);
});

test("the call is one of the worker's own contracts", () => {
  assert.match(
    problemsOf({ ...proof, call: "connect::status" }).join("\n"),
    /events's own functions/u
  );
  assert.match(
    problemsOf({ ...proof, call: "events::gone" }).join("\n"),
    /does not define/u
  );
});

test("a router provider's proof may go through its provider::<id>:: functions", () => {
  const routed = [
    "provider::sherpa::voices",
    "provider-sherpa::on-config-change",
  ];
  const opt = optOf(
    JSON.stringify({
      iii: { publish: { ...proof, call: "provider::sherpa::voices" } },
      name: "provider-sherpa",
    }),
    "provider-sherpa",
    routed
  );
  assert.equal(opt.kind, "proof");
  const other = optOf(
    JSON.stringify({
      iii: { publish: { ...proof, call: "provider::edge::voices" } },
      name: "provider-sherpa",
    }),
    "provider-sherpa",
    [...routed, "provider::edge::voices"]
  );
  assert.equal(other.kind, "refused");
});

test("a proof holds nothing beyond its three fields", () => {
  assert.match(
    problemsOf({ ...proof, account: "someone" }).join("\n"),
    /remove "account"/u
  );
});

const answering =
  (status: number, body: Readonly<Record<string, string>>): typeof fetch =>
  // oxlint-disable-next-line require-await -- fetch's shape: it answers a promise
  async () =>
    Response.json(body, { status });

test("the registry's digest, absence, or a refusal that stops the check", async () => {
  assert.equal(
    await publishedSha256(
      "events",
      "0.2.0",
      answering(200, { name: "events", sha256: "abc", version: "0.2.0" })
    ),
    "abc"
  );
  assert.equal(
    await publishedSha256("events", "0.2.0", answering(404, { error: "no" })),
    undefined
  );
  // Published for another engine line: a new version is the only fix, so it reads as a bump.
  const incompatible = await publishedSha256(
    "events",
    "0.2.0",
    answering(409, { code: "incompatible_engine" })
  );
  assert.equal(incompatible, INCOMPATIBLE);
  assert.equal(standing("abc", incompatible), "bump");
  const events = {
    dir: "",
    folder: "events",
    ids: [],
    name: "events",
    opt: { kind: "off" },
    version: "0.2.0",
  } as const;
  assert.match(
    bumpMessage(events, incompatible),
    /another engine line: bump the version/u
  );
  assert.match(bumpMessage(events, "def"), /other bytes: bump the version/u);
  await assert.rejects(
    publishedSha256("events", "0.2.0", answering(503, { error: "down" })),
    /503/u
  );
});

test("a published version with other bytes asks for a bump", () => {
  assert.equal(standing("a", undefined), "new");
  assert.equal(standing("a", "a"), "published");
  assert.equal(standing("a", "b"), "bump");
});

test("publish-worker only accepts its documented switches and defaults to dry runs", () => {
  assert.deepEqual(publishArgs(["reader"]), {
    folder: "reader",
    real: false,
    start: false,
  });
  assert.deepEqual(publishArgs(["reader", "--start", "--publish"]), {
    folder: "reader",
    real: true,
    start: true,
  });
  for (const args of [
    [],
    ["--publish"],
    ["reader", "--publish", "--tag", "next"],
    ["reader", "--tag=next"],
    ["reader", "--strat"],
    ["reader", "other"],
  ]) {
    assert.equal(publishArgs(args), null);
  }
});
