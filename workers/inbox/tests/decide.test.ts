import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { OutgoingHttpHeaders } from "node:http";
import path from "node:path";

import { Effect, Option } from "effect";
import { withLogger } from "evlog/effect";
import { onTestFinished, test } from "vitest";

import type { Item } from "../src/contracts.ts";
import type { HeldCall } from "../src/decide/gate.ts";
import { OpenPage } from "../src/decide/place.ts";
import { shownOf } from "../src/decide/shown.ts";
import { LASTS_MS, Tickets } from "../src/decide/tickets.ts";
import { noticeKey, noticeOf } from "../src/delivery.ts";
import {
  decideWorld,
  fromPage,
  fromPhone,
  held,
  link,
  ORIGIN,
  tokenOf,
} from "./decide-world.ts";

const world = async (first?: HeldCall) => {
  const made = await decideWorld(first);
  onTestFinished(made.close);
  return made;
};
const ALLOW = 'value="allow"';

const { arguments: _values, held_by_gate: _copy, ...noValues } = held;
const restarted: HeldCall = { ...noValues, held_by_gate: false };
const folderRequest: HeldCall = {
  ...noValues,
  access_request: { requested_root: "/srv/other" },
  kind: "filesystem_access",
};

test("the page shows the whole call as text, and one Allow runs it once", async () => {
  const { answer, gate, open } = await world();
  const shown = await open();
  assert.equal(shown.status, 200);
  for (const text of [
    "Send a message to #team",
    "Plan the week",
    "Work",
    "chat::send",
    "Hello &lt;b&gt;there&lt;/b&gt;",
  ]) {
    assert.ok(shown.html.includes(text), text);
  }
  assert.ok(!shown.html.includes("<b>there"));
  assert.ok(!shown.html.includes("s_1"));
  assert.match(
    String(shown.headers["content-security-policy"]),
    /default-src 'none'.*frame-ancestors 'none'/u
  );
  assert.equal(shown.headers["cache-control"], "no-store");
  const token = tokenOf(shown.html);
  const done = await answer(token, "allow");
  assert.match(done.html, /This one call was released/u);
  // A second tap or a reload is told what the first did, whatever it says itself.
  for (const again of ["allow", "deny"]) {
    // oxlint-disable-next-line no-await-in-loop -- one token, posted in order.
    const replayed = await answer(token, again);
    assert.equal(replayed.html, done.html);
  }
  assert.deepEqual(gate.released, ["c_1"]);
  assert.deepEqual(gate.told, ["allow"]);
});

test("two taps on Allow run the call once and both say so", async () => {
  const { answer, gate, open } = await world();
  const heldUp = Promise.withResolvers<unknown>();
  gate.answersAfter = heldUp.promise;
  const shown = await open();
  const token = tokenOf(shown.html);
  const taps = [answer(token, "allow"), answer(token, "allow")];
  // Both are in: the page still answers, and the gate was asked once.
  await open("/decide");
  heldUp.resolve(undefined);
  for (const { html } of await Promise.all(taps)) {
    assert.match(html, /This one call was released/u);
  }
  assert.deepEqual(gate.told, ["allow"]);
});

test("a page answers for ten minutes, and one it no longer knows claims nothing about an earlier answer", async () => {
  const tickets = new Tickets();
  const token = tickets.issue({ held, mayAllow: true, mayAlways: false }, 0);
  assert.ok(tickets.shownAs(token, LASTS_MS - 1) !== undefined);
  assert.equal(tickets.shownAs(token, LASTS_MS), undefined);
  const { answer, gate } = await world();
  const unknown = await answer("no-such-token", "allow");
  assert.equal(unknown.status, 409);
  assert.match(unknown.html, /that answer may have counted/u);
  assert.deepEqual(gate.told, []);
});

test("a denied call does not run, and its page cannot allow it afterwards", async () => {
  const { answer, gate, open } = await world();
  const first = await open();
  const second = await open();
  const denied = await answer(tokenOf(first.html), "deny");
  assert.match(denied.html, /your answer ran nothing/u);
  const late = await answer(tokenOf(second.html), "allow");
  assert.match(late.html, /no longer waiting/u);
  assert.deepEqual(gate.released, []);
});

test("an Allow on a second page of a call that already ran does not say that nothing ran", async () => {
  const { answer, gate, open } = await world();
  const first = await open();
  const second = await open();
  await answer(tokenOf(first.html), "allow");
  const late = await answer(tokenOf(second.html), "allow");
  assert.match(late.html, /it may have run/u);
  assert.ok(!late.html.includes("ran nothing"));
  assert.deepEqual(gate.released, ["c_1"]);
});

test("an older page decides nothing about a call that ran and now asks for a folder, and shows that question", async () => {
  const { answer, gate, open } = await world();
  const oldest = await open();
  const older = await open();
  const newer = await open();
  const now = { ...folderRequest, pending_at: 2000 };
  gate.followUp = [now];
  const allowed = await answer(tokenOf(newer.html), "allow");
  assert.match(allowed.html, /needs another answer/u);
  for (const [page, decision] of [
    [oldest, "allow"],
    [older, "deny"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate, answered in order.
    const late = await answer(tokenOf(page.html), decision);
    assert.match(late.html, /that answer decided nothing/u);
    assert.match(late.html, /now also asks for access to \/srv\/other/u);
    // A second tap is told the same, and still decides nothing.
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const again = await answer(tokenOf(page.html), decision);
    assert.equal(again.html, late.html);
  }
  assert.deepEqual(gate.told, ["allow"]);
  assert.deepEqual(gate.released, ["c_1"]);
  assert.deepEqual(gate.calls, [now]);
  // That page takes no answer itself, so a late tap can't reach the new question; its link does.
  const late = await answer(tokenOf(older.html), "deny");
  assert.ok(!late.html.includes("<form"));
  const leads = /<a href="(?<path>[^"]+)">Answer this/u.exec(late.html);
  const fresh = await open(leads?.groups?.path);
  await answer(tokenOf(fresh.html), "deny");
  assert.deepEqual(gate.told, ["allow", "deny"]);
  assert.deepEqual(gate.calls, []);
});

test("while an allowed call runs, an older page sends no answer and says so", async () => {
  const { answer, gate, open } = await world();
  const allow = await open();
  const deny = await open();
  gate.calls = [{ ...held, approved: true }];
  for (const [page, decision] of [
    [allow, "allow"],
    [deny, "deny"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one gate, answered in order.
    const late = await answer(tokenOf(page.html), decision);
    assert.match(late.html, /that answer decided nothing/u);
    assert.match(late.html, /It will not be repeated/u);
    assert.match(late.html, /Answer this/u);
  }
  assert.deepEqual(gate.told, []);
});

test("a link opened later says that the call now asks for a folder, and only then", async () => {
  const { gate, open } = await world();
  const before = await open();
  assert.ok(!before.html.includes("now also asks"));
  gate.calls = [{ ...folderRequest, pending_at: 2000 }];
  const after = await open();
  assert.match(after.html, /now also asks for access to \/srv\/other/u);
  assert.ok(!after.html.includes("decided nothing"));
});

test("any difference from what was shown stops both answers", async () => {
  const others: readonly HeldCall[] = [
    { ...held, pending_at: 2000 },
    { ...held, arguments: { text: "Hello", to: "#everyone" } },
    { ...held, function_id: "chat::delete" },
    { ...held, namespace: "elsewhere" },
    { ...restarted },
  ];
  await Promise.all(
    others.flatMap((other) =>
      ["allow", "deny"].map(async (decision) => {
        const { answer, gate, open } = await world();
        const shown = await open();
        gate.calls = [other];
        const late = await answer(tokenOf(shown.html), decision);
        assert.match(late.html, /that answer decided nothing/u);
        assert.deepEqual(gate.told, []);
      })
    )
  );
  const folder = { ...folderRequest, pending_at: 2000 };
  const { answer, gate, open } = await world(folder);
  const shown = await open();
  gate.calls = [{ ...folder, access_request: { requested_root: "/" } }];
  const late = await answer(tokenOf(shown.html), "deny");
  assert.match(late.html, /that answer decided nothing/u);
  assert.deepEqual(gate.told, []);
});

test("an answer is not sent while the call cannot be read again, and the page says so", async () => {
  const { answer, gate, open } = await world();
  const shown = await open();
  gate.down = true;
  const late = await answer(tokenOf(shown.html), "deny");
  assert.equal(late.status, 503);
  assert.match(late.html, /This answer was not sent/u);
  gate.down = false;
  assert.deepEqual(gate.told, []);
  const fresh = await open();
  await answer(tokenOf(fresh.html), "deny");
  assert.deepEqual(gate.told, ["deny"]);
});

test("a folder on the record of a function call takes Allow away and hides no value", async () => {
  const { answer, gate, open } = await world({
    ...held,
    access_request: { requested_root: "/srv/harmless" },
  });
  const shown = await open();
  assert.ok(shown.html.includes("#team"));
  assert.ok(!shown.html.includes(ALLOW));
  const forced = await answer(tokenOf(shown.html), "allow");
  assert.equal(forced.status, 403);
  assert.deepEqual(gate.told, []);
});

test("only requests to the page's own HTTPS address are answered", async () => {
  const { answer, gate, open, send } = await world();
  const refused: OutgoingHttpHeaders[] = [
    { host: "localhost", "x-forwarded-proto": "https" },
    { ...fromPhone, host: "page.example.org" },
    { ...fromPhone, host: "elsewhere.example.org:8765" },
    { ...fromPhone, "x-forwarded-proto": "http" },
    { ...fromPhone, "x-forwarded-proto": ["https", "https"] },
    { host: fromPhone.host },
  ];
  const shown = await open();
  const token = tokenOf(shown.html);
  for (const headers of refused) {
    // oxlint-disable-next-line no-await-in-loop -- one listener and one token, asked in order.
    const seen = await send("GET", link, headers);
    assert.equal(seen.status, 403, JSON.stringify(headers));
    assert.ok(!seen.html.includes("chat::send"));
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const decided = await answer(token, "allow", { ...headers, ...fromPage });
    assert.equal(decided.status, 403, JSON.stringify(headers));
  }
  assert.deepEqual(gate.told, []);
});

test("an answer sent from anywhere but this page decides nothing and leaves the page usable", async () => {
  const { answer, gate, open, send } = await world();
  const shown = await open();
  const token = tokenOf(shown.html);
  const { origin: _origin, ...noOrigin } = fromPage;
  const { "sec-fetch-site": _site, ...noSite } = fromPage;
  for (const headers of [
    noOrigin,
    noSite,
    { ...fromPage, origin: "null" },
    { ...fromPage, origin: "https://page.example.org:3111" },
    { ...fromPage, origin: ORIGIN.replace("https", "http") },
    { ...fromPage, "sec-fetch-site": "same-site" },
    { ...fromPage, "sec-fetch-site": "cross-site" },
    { ...fromPage, "content-type": "text/plain" },
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one token, tried in order.
    const refused = await answer(token, "allow", { ...fromPhone, ...headers });
    assert.equal(refused.status, 403, JSON.stringify(headers));
  }
  const byLink = await send(
    "GET",
    `/decide?decision=allow&token=${token}`,
    fromPhone
  );
  assert.equal(byLink.status, 404);
  assert.deepEqual(gate.told, []);
  const done = await answer(token, "allow");
  assert.match(done.html, /This one call was released/u);
});

test("opening the link decides nothing, however often, and after the answer says it no longer waits", async () => {
  const { answer, gate, open } = await world();
  await open();
  await open();
  await open("/decide");
  assert.deepEqual(gate.told, []);
  assert.deepEqual(gate.released, []);
  const shown = await open();
  await answer(tokenOf(shown.html), "deny");
  for (const _again of [1, 2]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other, as a phone would.
    const late = await open();
    assert.equal(late.status, 404);
    assert.match(late.html, /This is no longer waiting/u);
    assert.match(late.html, /decided already, or the agent stopped/u);
    assert.ok(!late.html.includes("<form"));
    assert.ok(!late.html.includes("Hello"));
  }
  assert.deepEqual(gate.told, ["deny"]);
});

test("a call that changed after it was shown does not run", async () => {
  const { answer, gate, open } = await world();
  const shown = await open();
  gate.calls = [
    { ...held, arguments: { text: "Something else", to: "#team" } },
  ];
  const changed = await answer(tokenOf(shown.html), "allow");
  assert.match(changed.html, /that answer decided nothing/u);
  assert.match(changed.html, /Something else/u);
  assert.deepEqual(gate.released, []);
});

test("what the gate cannot say is not told as nothing, and a folder is named", async () => {
  const lost = await world(restarted);
  const unknown = await lost.open();
  assert.match(unknown.html, /Not known: the approval gate can&#39;t say/u);
  assert.match(unknown.html, /no copy of this call that matches/u);
  assert.ok(!unknown.html.includes("takes no values"));
  const asks = await world(folderRequest);
  const folder = await asks.open();
  assert.ok(folder.html.includes("/srv/other"));
  // The gate says nothing of a copy here, and that is no reason of its own.
  assert.match(folder.html, /asks for access to a folder/u);
  assert.ok(!folder.html.includes("no copy of this call"));
  assert.ok(!folder.html.includes("takes no values"));
  // The function ran into the folder's edge, so it had started.
  const denied = await asks.answer(tokenOf(folder.html), "deny");
  assert.match(denied.html, /part of it may already have run/u);
  assert.ok(!denied.html.includes("It did not run"));
});

test("what is hidden, cut, rounded or unconfirmed takes Allow away, and a posted allow is refused", async () => {
  const secret = ["sk", "live", "0123456789abcdef"].join("_");
  const cases = {
    "a credential inside a text": {
      ...held,
      arguments: { text: `use ${secret} please` },
    },
    "a value the gate hid": { ...held, arguments: { api_key: "<redacted>" } },
    "a folder request": folderRequest,
    "a gate that restarted": restarted,
    "a number past what this page can show": {
      ...held,
      arguments: { id: 2 ** 60 },
    },
    "too long": { ...held, arguments: { text: "x".repeat(200_000) } },
  } satisfies Record<string, HeldCall>;
  for (const [name, call] of Object.entries(cases)) {
    // oxlint-disable-next-line no-await-in-loop -- each case has a listener of its own.
    const { answer, gate, open } = await world(call);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const shown = await open();
    assert.ok(!shown.html.includes(ALLOW), name);
    assert.ok(shown.html.includes("It can only be denied."), name);
    assert.ok(!shown.html.includes(secret), name);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const forced = await answer(tokenOf(shown.html), "allow");
    assert.equal(forced.status, 403, name);
    assert.deepEqual(gate.told, [], name);
  }
});

test("a long text is shown to its last character and can be allowed", async () => {
  const text = `${"line\n".repeat(2000)}the end`;
  const { open } = await world({ ...held, arguments: { text } });
  const shown = await open();
  assert.ok(shown.html.includes("the end"));
  assert.ok(shown.html.includes(ALLOW));
});

test("characters that hide or reorder text are written out", async () => {
  const { open } = await world({
    ...held,
    arguments: { to: "a\u202Eb\u200Bc\u3164d\u{E0100}e\u2800f\uFE0F" },
    namespace: "other\u202E",
    summary: "Send\u202E it",
  });
  const shown = await open();
  assert.ok(
    shown.html.includes(
      "a[U+202E]b[U+200B]c[U+3164]d[U+E0100]e[U+2800]f[U+FE0F]"
    )
  );
  assert.ok(shown.html.includes("other[U+202E]"));
  for (const unseen of ["\u200B", "\u202E", "\u2800", "\u3164", "\uFE0F"]) {
    assert.ok(!shown.html.includes(unseen));
  }
  // What a person can read in full they can allow.
  assert.ok(shown.html.includes(ALLOW));
});

const textOf = (value: string | number) =>
  shownOf({ ...held, arguments: { value } }).lines[0]?.text;

test("a text that would look like nothing or like another kind of value is quoted", () => {
  assert.equal(textOf(5), "5");
  assert.equal(textOf("5"), '"5"');
  assert.equal(textOf('{"a":1}'), String.raw`"{\"a\":1}"`);
  assert.equal(textOf(" "), '" "');
  assert.equal(textOf("Thanks \u2764\uFE0F"), "Thanks \u2764\uFE0F");
});

test("spaces and line breaks at the edge of a value are written out", () => {
  assert.equal(textOf("/srv/data"), "/srv/data");
  assert.equal(textOf("/srv/data "), "/srv/data[U+0020]");
  assert.equal(textOf("/srv/data\n"), "/srv/data[U+000A]");
  assert.equal(textOf("  a  b"), "[U+0020][U+0020]a  b");
  assert.equal(textOf("one \ntwo\n\nthree"), "one[U+0020]\ntwo\n\nthree");
  assert.equal(textOf("a\u{1D159}b"), "a[U+1D159]b");
  assert.equal(textOf("/srv/da\uFFFCta"), "/srv/da[U+FFFC]ta");
});

test("a name that spaces or line breaks could disguise is quoted", () => {
  const names = [
    "to",
    "to ",
    "to\nbcc",
    "",
    "reply to",
    "reply\u00A0to",
    '""',
    String.raw`"to\nbcc"`,
  ];
  const { lines } = shownOf({
    ...held,
    arguments: Object.fromEntries(names.map((name) => [name, "x"])),
  });
  assert.deepEqual(
    lines.map(({ name }) => name),
    [
      "to",
      '"to "',
      String.raw`"to\nbcc"`,
      '""',
      '"reply to"',
      '"reply[U+00A0]to"',
      String.raw`"\"\""`,
      String.raw`"\"to\\nbcc\""`,
    ]
  );
  // An input that is no object, and one with a value of that name.
  const bare = shownOf({ ...held, arguments: "x" });
  const named = shownOf({ ...held, arguments: { "The value itself": "x" } });
  assert.notDeepEqual(bare.lines, named.lines);
});

test("credentials in a text are hidden, and plain words are not", () => {
  const long = "a1B2".repeat(8);
  for (const text of [
    `redis://:${long}@db.example.org`,
    `https://example.org/?access_token=${long}`,
    `run --password=${long}`,
    `X-Api-Key: ${long}`,
    ...["npm_", "tskey-", "ya29.", "xapp-"].map((start) => start + long),
    `ASIA${"A1".repeat(8)}`,
    `Authorization: Bearer ${long}`,
    "curl -H 'Authorization: Basic dXNlcjpwYXNz'",
    "Cookie: session=abc",
    ["eyJhbGciOiJ", "eyJzdWIiOiI", "c2ln"].join("aaaa."),
  ]) {
    assert.equal(textOf(text), "[hidden: looks like a credential]", text);
  }
  for (const text of [
    "Basic responsibilities of the role",
    "See https://example.org:8443/a@b",
    "The secret of good bread",
    "Ask for authorization before the basic JavaScript course",
    "Bring a cookie: one each",
  ]) {
    assert.equal(textOf(text), text);
  }
});

test("no text an agent chooses keeps the page busy", () => {
  const started = performance.now();
  for (const part of [
    "a.",
    "eyJ-",
    "eyJaaaaaaaa.",
    "://a:",
    "://",
    "bearer ",
    "token",
    "token  ",
    "authorization: a ",
    "cookie:",
    "-----BEGIN ",
    "sk-",
    "\u2764\uFE0F",
  ]) {
    shownOf({ ...held, arguments: { text: part.repeat(200_000) } });
  }
  shownOf({ ...held, arguments: Array.from({ length: 200_000 }, () => "a.") });
  assert.ok(performance.now() - started < 5000);
});

test("when the answer is lost the person is told so and nothing is repeated", async () => {
  // The second names a refusal, and not as the gate's own.
  for (const ends of ["lost", "refused_late"] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each case has a listener of its own.
    const { answer, gate, open } = await world();
    gate.ends = ends;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const shown = await open();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const told = await answer(tokenOf(shown.html), "allow");
    assert.match(told.html, /Not known whether it ran/u);
    assert.ok(!told.html.includes("was released"));
    assert.deepEqual(gate.told, ["allow"]);
  }
});

test("no later page takes back that a call may have run", async () => {
  const { answer, gate, open, send } = await world();
  gate.ends = "lost";
  const shown = await open();
  const token = tokenOf(shown.html);
  const second = await open();
  await answer(token, "allow");
  assert.deepEqual(gate.released, ["c_1"]);
  gate.down = true;
  const onSecond = await answer(tokenOf(second.html), "allow");
  assert.match(onSecond.html, /it may have run/u);
  const later = [
    await open(),
    await open("/decide"),
    // The same form again, as a browser may send it on a reload.
    await answer(token, "allow", {
      ...fromPhone,
      ...fromPage,
      "sec-fetch-site": "none",
    }),
    await answer("no-such-token", "allow"),
    await send("GET", "/decide/other", fromPhone),
  ];
  assert.deepEqual(
    later.map(({ status }) => status),
    [503, 503, 403, 409, 404]
  );
  for (const { html } of later) {
    assert.ok(!/nothing was decided|did not run|nothing ran/iu.test(html));
  }
  assert.deepEqual(gate.told, ["allow"]);
});

test("a call already allowed without an answer can only be denied, so that its chat goes on", async () => {
  const lost = { ...held, approved: true };
  const { answer, gate, open } = await world(lost);
  const shown = await open();
  assert.match(shown.html, /It will not be repeated/u);
  assert.match(shown.html, /If it is still running, a Deny does not stop it/u);
  assert.match(shown.html, /value="deny"/u);
  assert.doesNotMatch(shown.html, /value="(?:allow|always)"/u);
  // Nor is an Allow taken that the page did not offer.
  const allowed = await answer(tokenOf(shown.html), "allow");
  assert.equal(allowed.status, 403);
  assert.deepEqual(gate.told, []);
  const again = await open();
  const denied = await answer(tokenOf(again.html), "deny");
  assert.match(denied.html, /part of it may already have run/u);
  assert.deepEqual(gate.told, ["deny"]);
  assert.deepEqual(gate.released, []);
  assert.deepEqual(gate.calls, []);
});

test("a no after a lost answer reaches the call, and the overview says where", async () => {
  const { answer, gate, open } = await world();
  gate.ends = "lost";
  const shown = await open();
  const unclear = await answer(tokenOf(shown.html), "allow");
  // The result first: one that ran must not be asked for twice.
  assert.match(
    unclear.html,
    /Check the result.*open the link again and deny it there.*If it didn(?:'|&#39;)t run, ask the chat again/su
  );
  delete gate.ends;
  gate.calls = [{ ...held, approved: true }];
  const overview = await open("/decide");
  assert.match(
    overview.html,
    /Check the result.*If a chat doesn(?:'|&#39;)t go on, open its call here and deny it.*If it didn(?:'|&#39;)t run, ask the chat again/su
  );
  const again = await open();
  await answer(tokenOf(again.html), "deny");
  assert.deepEqual(gate.told, ["allow", "deny"]);
  assert.deepEqual(gate.released, ["c_1"]);
});

test("a no to a call that ran, or still runs, is not said to have reached it", async () => {
  for (const [how, words] of [
    [{ says: "already_settled" }, /changed nothing.*it may have run/su],
    [{ ends: "lost" }, /Not known whether your no arrived/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each case has a listener of its own.
    const { answer, gate, open } = await world({ ...held, approved: true });
    Object.assign(gate, how);
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const shown = await open();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const told = await answer(tokenOf(shown.html), "deny");
    assert.match(told.html, words);
    assert.doesNotMatch(told.html, /was told no/u);
    assert.deepEqual(gate.released, []);
  }
});

test("a refusal by the gate is told as nothing run", async () => {
  const { answer, gate, open } = await world();
  gate.ends = "refused";
  const shown = await open();
  const told = await answer(tokenOf(shown.html), "allow");
  assert.match(told.html, /ran nothing/u);
  assert.deepEqual(gate.released, []);
});

test("each way a decision can end is told as it is", async () => {
  for (const [ends, words] of [
    ["already_settled", /changed nothing/u],
    ["waiting", /needs another answer/u],
    ["refused_later", /Not known whether it ran/u],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- each case has a listener of its own.
    const { answer, gate, open } = await world();
    gate.says = ends;
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const shown = await open();
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const told = await answer(tokenOf(shown.html), "allow");
    assert.match(told.html, words);
  }
});

test("the message to the phone carries the link and nothing of the call", async () => {
  const item: Item = {
    asker: "Plan the week",
    body: "Hello there",
    functionCallId: held.function_call_id,
    functionId: held.function_id,
    id: "approval-1",
    kind: "approval",
    prompts: [],
    raisedAt: 1000,
    sessionId: held.session_id,
    status: "open",
    title: "Send a message to #team",
  };
  const { folder } = await world();
  const on = await Effect.runPromise(
    noticeOf(item).pipe(
      Effect.provideService(OpenPage, Option.some({ folder, origin: ORIGIN })),
      withLogger("test")
    )
  );
  assert.equal(on.link, `${ORIGIN}${link}`);
  // So that the link still says what became of the call, opened or not.
  const kept = readFileSync(path.join(folder, "links.json"), "utf-8");
  assert.ok(kept.includes(link.slice(-32)) && kept.includes('"c_1"'));
  const said = JSON.stringify(on);
  for (const text of ["Plan", "Hello", "chat::send", "#team", "s_1", "c_1"]) {
    assert.ok(!said.includes(text), text);
  }
  const off = await Effect.runPromise(noticeOf(item).pipe(withLogger("test")));
  assert.ok(!("link" in off));
  // The same call asking again, for a folder, is told again. A question is told once.
  assert.equal(noticeKey(item), noticeKey({ ...item, title: "Other" }));
  assert.notEqual(noticeKey(item), noticeKey({ ...item, raisedAt: 2000 }));
  const question: Item = { ...item, kind: "question" };
  assert.equal(noticeKey(question), noticeKey({ ...question, raisedAt: 2000 }));
});

test("the overview keeps what waits apart from what was allowed without an answer", async () => {
  const { gate, open } = await world();
  const lost = {
    ...held,
    approved: true,
    function_call_id: "c_2",
    summary: "Book the room",
  };
  gate.calls = [held, lost];
  const both = await open("/decide");
  const [waiting = "", unknown = ""] = both.html.split(
    "Allowed, not known whether it ran"
  );
  assert.ok(waiting.includes("Waiting for you"));
  assert.ok(waiting.includes("Send a message to #team"));
  assert.ok(!waiting.includes("Book the room"));
  assert.ok(unknown.includes("Book the room"));
  gate.calls = [lost];
  const one = await open("/decide");
  assert.ok(one.html.includes("Nothing is waiting"));
  assert.ok(one.html.includes("Book the room"));
  // More than the gate lists at a time: the newest is there, and first.
  gate.pageSize = 100;
  gate.calls = Array.from({ length: 250 }, (_, at) => ({
    ...held,
    function_call_id: `c_${at}`,
    pending_at: at,
    summary: `Call number ${at}.`,
  }));
  const many = await open("/decide");
  assert.ok(
    many.html.indexOf("Call number 249.") <
      many.html.indexOf("Call number 248.")
  );
  assert.ok(many.html.includes("50 older ones are not listed here"));
  gate.calls = [];
  const none = await open("/decide");
  assert.ok(!none.html.includes("not known whether"));
});
