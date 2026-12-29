// When connect answers and the service did not: a change says that nobody can tell whether it was made,
// wherever connect may have sent it, and not where it surely never left. Against connect's own request
// code and real connections on this machine.
import assert from "node:assert/strict";

import { Exit } from "effect";
import { call } from "iii-effect";
import { test } from "vitest";

import { provingRequest } from "../src/api.ts";
import { neverLeft, reachedNobody } from "../src/check-retry.ts";
import { request, requestSecret } from "../src/contracts.ts";
import {
  AnswerTooLarge,
  ServiceUnavailable,
  wasNotAsked,
  wasNotSent,
} from "../src/kit.ts";
import { asksForChange } from "../src/left-open.ts";
import { provider, signedIn, UNSURE } from "./redirecting.ts";

const WRITES = ["DELETE", "PATCH", "POST", "PUT"] as const;
/** Where the service here takes a request and breaks off, before its answer or in the middle of it. */
const CUT = ["/gone", "/half"];
/** The failure a call ended in. */
const failureOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail", String(exit));
  return reason.error;
};
/** The reason of the ServiceUnavailable a call ended in. */
const reasonOf = <A, E>(exit: Exit.Exit<A, E>) => {
  const error = failureOf(exit);
  assert.ok(error instanceof ServiceUnavailable, String(error));
  return error.reason;
};

test("a change cut off after it was sent, or in the middle of its answer, may have been made", async () => {
  const { home, kit, run } = await signedIn();
  const reasons = await Promise.all(
    CUT.flatMap((path) =>
      WRITES.map(async (method) =>
        reasonOf(await run(kit.send({ method, path })))
      )
    )
  );
  for (const reason of reasons) {
    assert.match(reason, /did not answer: .*\. Nobody can tell/u);
    assert.doesNotMatch(reason, /could not be reached/u);
    assert.match(reason, UNSURE);
  }
  // Each went out once.
  assert.equal(home.seen.length, reasons.length);
});

test("a worker that calls connect::request itself is told the same", async () => {
  const { run } = await signedIn();
  const asked = { method: "POST", path: "/gone", service: "tasks" } as const;
  assert.match(reasonOf(await run(call(request, asked))), UNSURE);
  assert.doesNotMatch(
    reasonOf(await run(call(request, { ...asked, reads: true }))),
    UNSURE
  );
});

test("only a POST is believed when it says that it reads", async () => {
  const { run } = await signedIn();
  for (const method of WRITES) {
    assert.equal(asksForChange({ method, reads: true }), method !== "POST");
  }
  const asked = { path: "/gone", reads: true, service: "tasks" } as const;
  assert.match(
    reasonOf(await run(call(request, { ...asked, method: "DELETE" }))),
    UNSURE
  );
});

test("a change sent again with a renewed sign-in, and cut off then, may have been made", async () => {
  const { home, kit, run } = await signedIn();
  const change = { method: "POST", path: "/lapsed" } as const;
  assert.match(reasonOf(await run(kit.send(change))), UNSURE);
  // Refused, then sent again with the new sign-in, and not a third time.
  const sent = home.seen.filter((one) => one === "POST /lapsed");
  assert.equal(sent.length, 2, home.seen.join(", "));
});

test("a change whose answer holds key material, and which got none, may have been made", async () => {
  const { home, run } = await signedIn();
  const asked = { path: "/licence", service: "tasks" } as const;
  assert.match(
    reasonOf(await run(call(requestSecret, { ...asked, method: "POST" }))),
    UNSURE
  );
  assert.doesNotMatch(
    reasonOf(await run(call(requestSecret, { ...asked, method: "GET" }))),
    UNSURE
  );
  assert.deepEqual(home.seen, ["POST /licence", "GET /licence"]);
});

test("a change whose answer is too large to hand on was sent, and may have been made", async () => {
  const { home, kit, run } = await signedIn({ most_answer_megabytes: 0.0001 });
  const failure = failureOf(
    await run(kit.send({ method: "POST", path: "/large" }))
  );
  assert.ok(failure instanceof AnswerTooLarge, String(failure));
  assert.match(
    failure.message,
    /The request was sent and may have taken effect\.$/u
  );
  assert.deepEqual(home.seen, ["POST /large"]);
});

test("a change whose repeated request got no answer may have been made", async () => {
  const { kit, leadsTo, run } = await signedIn();
  leadsTo("/gone");
  const path = "/to/307";
  assert.match(reasonOf(await run(kit.send({ method: "POST", path }))), UNSURE);
  const reads = [
    await run(kit.send({ method: "GET", path })),
    await run(kit.send({ method: "POST", path, reads: true })),
  ];
  for (const read of reads) {
    assert.doesNotMatch(reasonOf(read), /change/u);
  }
});

test("a read keeps its words, a search sent as a POST too", async () => {
  const { kit, run } = await signedIn();
  const reads = await Promise.all(
    CUT.flatMap((path) => [
      run(kit.send({ method: "GET", path })),
      run(kit.download({ method: "GET", path })),
      run(kit.send({ method: "POST", path, reads: true })),
    ])
  );
  for (const read of reads) {
    assert.doesNotMatch(reasonOf(read), /change/u);
  }
});

test("a change nobody was there to take was surely not made", async () => {
  const { home, kit, run } = await signedIn();
  await home.stop();
  const failure = failureOf(
    await run(kit.send({ method: "POST", path: "/x" }))
  );
  assert.ok(failure instanceof ServiceUnavailable, String(failure));
  assert.match(
    failure.message,
    /^No usable answer from tasks, and the saved sign-in was kept: .* did not answer: it could not be reached$/u
  );
  assert.deepEqual(home.seen, []);
  // A worker reads that from a mark, not from the words; what it makes again by itself stays the same.
  assert.equal(failure.not_sent, true);
  assert.equal(wasNotSent(failure), true);
  assert.equal(wasNotAsked(failure), false);
});

test("a change cut off after it was sent carries no such mark", async () => {
  const { kit, run } = await signedIn();
  for (const path of [...CUT, "/lapsed"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other.
    const failure = failureOf(await run(kit.send({ method: "POST", path })));
    assert.ok(failure instanceof ServiceUnavailable, String(failure));
    assert.equal(failure.not_sent, undefined, path);
    assert.equal(wasNotSent(failure), false, path);
  }
});

test("one refused and sent again went out the first time, though nobody was there for the second", async () => {
  const { home, kit, run } = await signedIn();
  const path = "/lapsed-last";
  const failure = failureOf(await run(kit.send({ method: "POST", path })));
  assert.ok(failure instanceof ServiceUnavailable, String(failure));
  assert.match(failure.reason, /it could not be reached$/u);
  assert.deepEqual(
    home.seen.filter((one) => one.startsWith("POST")),
    [`POST ${path}`]
  );
  assert.equal(failure.not_sent, undefined);
  assert.equal(wasNotSent(failure), false);
});

test("connect's own check of a key changes nothing, whatever its method", () => {
  const check = { body: {}, method: "POST", path: "/search" } as const;
  const { identity: _identity, ...service } = provider.service;
  const asked = provingRequest({
    ...service,
    api: { ...service.api, check },
    auth: { in: "header", name: "x-key", type: "api_key" },
  });
  assert.ok(asked !== undefined);
  assert.equal(asked.method, "POST");
  assert.equal(asksForChange(asked), false);
});

/** What Node's own fetch fails with. */
const failureAt = async (url: string) => {
  try {
    await fetch(url, { body: "x", method: "POST" });
  } catch (error) {
    assert.ok(error instanceof Error);
    return error;
  }
  return assert.fail("expected no answer");
};
test("Node's own errors tell what never left from what may have", async () => {
  const { home } = await signedIn();
  assert.equal(neverLeft(await failureAt(`${home.origin}/gone`)), false);
  await home.stop();
  const { port } = new URL(home.origin);
  assert.equal(neverLeft(await failureAt(home.origin)), true);
  // By a name with several addresses, each of which refuses.
  assert.equal(neverLeft(await failureAt(`http://localhost:${port}`)), true);
  assert.equal(neverLeft(await failureAt("http://no-such.example.com")), true);
  assert.equal(neverLeft({ _tag: "TimeoutError" }), false);
});

/** An error of Node's as the HTTP client hands it on: `code` while it did `syscall`. */
const nodeError = (code: string, syscall?: string) =>
  Object.assign(new Error(code), syscall === undefined ? {} : { syscall }, {
    code,
  });
const wrapped = (cause: Error) => new Error("fetch failed", { cause });
test("only an address nobody found or a connection nobody took says that nobody took the request", async () => {
  const { home } = await signedIn();
  assert.equal(reachedNobody(await failureAt(`${home.origin}/gone`)), false);
  await home.stop();
  assert.equal(reachedNobody(await failureAt(home.origin)), true);
  const refused = nodeError("ECONNREFUSED", "connect");
  const late = nodeError("ETIMEDOUT", "connect");
  for (const error of [
    refused,
    nodeError("ENETUNREACH", "connect"),
    nodeError("ENOTFOUND", "getaddrinfo"),
    nodeError("EAI_AGAIN", "getaddrinfo"),
    new AggregateError(
      [refused, nodeError("EHOSTUNREACH", "connect")],
      "each address"
    ),
  ]) {
    assert.equal(reachedNobody(wrapped(error)), true, String(error));
  }
  for (const error of [
    late,
    nodeError("ECONNRESET", "connect"),
    nodeError("ECONNRESET", "read"),
    nodeError("EPIPE", "write"),
    nodeError("ENETUNREACH", "write"),
    nodeError("UND_ERR_CONNECT_TIMEOUT"),
    nodeError("UND_ERR_SOCKET"),
    nodeError("ERR_SSL_SSL/TLS_ALERT_HANDSHAKE_FAILURE"),
    nodeError("ERR_SSL_WRONG_VERSION_NUMBER"),
    // One of its addresses may have taken it.
    new AggregateError([refused, late], "each address"),
    new AggregateError([], "each address"),
  ]) {
    assert.equal(reachedNobody(wrapped(error)), false, String(error));
  }
  assert.equal(reachedNobody({ _tag: "TimeoutError" }), false);
});
