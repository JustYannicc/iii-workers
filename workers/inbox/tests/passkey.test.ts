import assert from "node:assert/strict";
import {
  chmodSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { onTestFinished, test } from "vitest";

import { Passes } from "../src/decide/passes.ts";
import { NotProven, provenBy } from "../src/decide/passkey-check.ts";
import {
  forget,
  invite,
  INVITED_MS,
  isInvited,
  keep,
  nameOf,
  namesIn,
  passkeysIn,
} from "../src/decide/passkeys.ts";
import { SESSION_MS, Sessions } from "../src/decide/sessions.ts";
import { SignIn } from "../src/decide/sign-in.ts";
import { MOST_FAILED, Tries } from "../src/decide/tries.ts";
import { passkeyCommand } from "../src/passkey-command.ts";
import {
  decideWorld,
  fromBoth,
  fromPhone,
  held,
  link,
  ORIGIN,
  tokenOf,
} from "./decide-world.ts";
import { askedBy, phone } from "./phone.ts";
import type { Lies } from "./phone.ts";

const world = async (...given: Parameters<typeof decideWorld>) => {
  const made = await decideWorld(...given);
  onTestFinished(made.close);
  return made;
};
const outside = { signedIn: false } as const;

/** What the device may say that must never count. */
const LIES: readonly Lies[] = [
  { unverified: true },
  { origin: "https://page.example.org" },
  { origin: "https://elsewhere.example.org:8765" },
  { rpId: "example.org" },
  { type: "webauthn.other" },
];

test("without a session nothing of a held call is shown and nothing is decided", async () => {
  const { gate, open, post } = await world(held, outside);
  gate.mayAlways = true;
  for (const to of [link, "/decide"]) {
    // oxlint-disable-next-line no-await-in-loop -- one listener, asked in order.
    const seen = await open(to);
    assert.equal(seen.status, 401);
    assert.ok(!seen.html.includes("chat::send"));
    assert.ok(!seen.html.includes("#team"));
  }
  for (const decision of ["allow", "always", "deny"]) {
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const seen = await post("/decide", { decision, token: "x" });
    assert.equal(seen.status, 401);
  }
  const back = await post("/decide/always", { always: "x" });
  assert.equal(back.status, 401);
  assert.deepEqual(gate.told, []);
});

test("a link makes one passkey, once, and that device then sees and decides", async () => {
  const { answer, folder, gate, open, register, signIn } = await world(
    held,
    outside
  );
  const token = invite(folder, Date.now());
  const made = await register(token);
  assert.match(made.html, /This device can decide now/u);
  assert.match(made.html, /stays on this device/u);
  const again = await register(token, phone(ORIGIN));
  assert.match(again.html, /Another device decides already/u);
  assert.equal(passkeysIn(folder).length, 1);
  const entered = await signIn(link);
  assert.equal(entered.status, 303);
  assert.equal(entered.headers.location, link);
  const [cookie = ""] = entered.headers["set-cookie"] ?? [];
  assert.match(
    cookie,
    /^__Host-inbox=[\w-]{43}; Path=\/; Max-Age=900; Secure; HttpOnly; SameSite=Strict$/u
  );
  const shown = await open();
  const done = await answer(tokenOf(shown.html), "allow");
  assert.match(done.html, /This one call was released/u);
  assert.deepEqual(gate.released, ["c_1"]);
});

test("no link, an old one, a replaced one or a guess makes no passkey", async () => {
  const { folder, post, register } = await world(held, outside);
  const now = Date.now();
  const none = await register("");
  const guess = await register("guess");
  const replaced = invite(folder, now);
  const newest = invite(folder, now);
  const old = await register(replaced);
  for (const { html } of [none, guess, old]) {
    assert.match(html, /This link no longer works/u);
  }
  assert.ok(isInvited(folder, newest, now + INVITED_MS - 1));
  assert.ok(!isInvited(folder, newest, now + INVITED_MS));
  // A clock set back does not give a link more time than it had.
  assert.ok(!isInvited(folder, newest, now - 1));
  // The second step alone, without the first having seen a link.
  const skipped = await post("/decide/register", {
    proof: phone(ORIGIN).make("AAAA"),
    step: "make",
    token: "x",
  });
  assert.match(skipped.html, /No passkey was made/u);
  assert.deepEqual(passkeysIn(folder), []);
});

test("while one device decides, no link makes another", async () => {
  const { folder, open, post, register } = await world(held, outside);
  const other = phone(ORIGIN);
  // Started before the first device was done, and finished after it.
  const early = invite(folder, Date.now());
  const started = await post("/decide/register", {
    link: early,
    step: "start",
  });
  await register(early);
  const finished = await post("/decide/register", {
    proof: other.make(askedBy(started.html, "make") ?? ""),
    step: "make",
    token: tokenOf(started.html),
  });
  const later = await register(invite(folder, Date.now()), other);
  for (const { html } of [finished, later]) {
    assert.match(html, /Another device decides already/u);
  }
  const [kept] = passkeysIn(folder);
  assert.equal(passkeysIn(folder).length, 1);
  // Removing the first makes room.
  assert.ok(forget(folder, nameOf(kept?.id ?? "")));
  const made = await register(invite(folder, Date.now()), other);
  assert.match(made.html, /This device can decide now/u);
  const seen = await open();
  assert.equal(seen.status, 401);
});

test("ten failed tries within a minute stop the eleventh, right or wrong", async () => {
  const { device, register, signIn } = await world(held, outside);
  await register();
  const stranger = phone(ORIGIN);
  for (let tried = 0; tried < MOST_FAILED; tried += 1) {
    // oxlint-disable-next-line no-await-in-loop -- counted one after the other.
    const seen = await signIn("/decide", stranger);
    assert.equal(seen.status, 403);
  }
  const right = await signIn("/decide", device);
  assert.equal(right.status, 429);
  assert.equal(right.headers["set-cookie"], undefined);
  const tries = new Tries();
  for (let tried = 0; tried < MOST_FAILED; tried += 1) {
    assert.ok(tries.begin(1000) !== undefined);
  }
  assert.equal(tries.begin(60_999), undefined);
  assert.ok(tries.begin(61_000) !== undefined);
});

test("two devices racing with one link: one gets in", async () => {
  const { folder, post } = await world(held, outside);
  const token = invite(folder, Date.now());
  const devices = [phone(ORIGIN), phone(ORIGIN)];
  const started = await Promise.all(
    devices.map(
      async () => await post("/decide/register", { link: token, step: "start" })
    )
  );
  await Promise.all(
    devices.map(
      async (device, at) =>
        await post("/decide/register", {
          proof: device.make(askedBy(started[at]?.html ?? "", "make") ?? ""),
          step: "make",
          token: tokenOf(started[at]?.html ?? ""),
        })
    )
  );
  assert.equal(passkeysIn(folder).length, 1);
});

test("a passkey made elsewhere, unverified or with an attestation is not taken, and the link still works", async () => {
  const { folder, register } = await world(held, outside);
  const token = invite(folder, Date.now());
  for (const lies of [...LIES, { format: "packed" }, { format: "tpm" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one link, tried in order.
    const seen = await register(token, phone(ORIGIN), lies);
    assert.match(seen.html, /No passkey was made/u, JSON.stringify(lies));
  }
  assert.deepEqual(passkeysIn(folder), []);
  const made = await register(token);
  assert.match(made.html, /This device can decide now/u);
});

test("only a passkey made here, asked now and with its person verified opens a session", async () => {
  const { device, open, post, register, signIn } = await world(held, outside);
  await register();
  for (const lies of LIES) {
    // oxlint-disable-next-line no-await-in-loop -- one device, tried in order.
    const seen = await signIn("/decide", device, lies);
    assert.equal(seen.status, 403, JSON.stringify(lies));
    assert.equal(seen.headers["set-cookie"], undefined);
  }
  const stranger = await signIn("/decide", phone(ORIGIN));
  assert.equal(stranger.status, 403);
  const posted = await signIn("/decide", device, {}, { ...fromPhone });
  assert.equal(posted.status, 403);
  // What was signed once, sent again.
  const shown = await open("/decide");
  const fields = {
    proof: device.sign(askedBy(shown.html, "sign-in") ?? ""),
    to: "/decide",
    token: tokenOf(shown.html),
  };
  const first = await post("/decide/sign-in", fields);
  const second = await post("/decide/sign-in", fields);
  assert.equal(first.status, 303);
  assert.equal(second.status, 403);
});

test("a sign-in leads nowhere but to this page", async () => {
  const { device, open, post, register } = await world(held, outside);
  await register();
  for (const to of [
    "https://elsewhere.example.org",
    "//elsewhere.example.org",
    "/decide/../other",
    "/decide\r\nx: y",
    "",
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one device, asked in order.
    const shown = await open("/decide");
    // oxlint-disable-next-line no-await-in-loop -- as above.
    const entered = await post("/decide/sign-in", {
      proof: device.sign(askedBy(shown.html, "sign-in") ?? ""),
      to,
      token: tokenOf(shown.html),
    });
    assert.equal(entered.status, 303, to);
    assert.equal(entered.headers.location, "/decide", to);
  }
});

test("an Allow needs the passkey again, over exactly this call and this answer", async () => {
  const other = { ...held, function_call_id: "c_2", pending_at: 2000 };
  const { answer, challengeFor, device, gate, open } = await world();
  gate.calls = [held, other];
  gate.mayAlways = true;
  /** A showing of its own for each try, since a wrong one uses it up. */
  const refused = async (
    proofFor: (token: string) => string,
    decision = "allow"
  ) => {
    const shown = await open();
    const token = tokenOf(shown.html);
    const seen = await answer(token, decision, undefined, proofFor(token));
    assert.equal(seen.status, 403);
    assert.match(seen.html, /not confirmed for this call/u);
  };
  await refused(() => "");
  await refused(() => "{}");
  for (const lies of LIES) {
    // oxlint-disable-next-line no-await-in-loop -- one device, tried in order.
    await refused((token) => device.sign(challengeFor(token, "allow"), lies));
  }
  await refused((token) => phone(ORIGIN).sign(challengeFor(token, "allow")));
  // Signed for this one call, sent as "from now on", and the other way round.
  await refused((token) => device.sign(challengeFor(token, "allow")), "always");
  await refused((token) => device.sign(challengeFor(token, "always")));
  // Signed for another showing of the same call, and for another call.
  const earlier = await open();
  const forEarlier = device.sign(challengeFor(tokenOf(earlier.html), "allow"));
  await refused(() => forEarlier);
  gate.calls = [{ ...held, pending_at: 3000 }];
  const changed = await open();
  const forChanged = device.sign(challengeFor(tokenOf(changed.html), "allow"));
  gate.calls = [held, other];
  await refused(() => forChanged);
  assert.deepEqual(gate.told, []);
  const shown = await open();
  const done = await answer(tokenOf(shown.html), "allow");
  assert.match(done.html, /This one call was released/u);
});

test("a refused Allow uses its page up, so a second try starts from what waits now", async () => {
  const { answer, gate, open } = await world();
  const shown = await open();
  const token = tokenOf(shown.html);
  await answer(token, "allow", undefined, "");
  const again = await answer(token, "allow");
  assert.match(again.html, /not confirmed for this call/u);
  assert.deepEqual(gate.told, []);
});

test("a Deny needs the session alone", async () => {
  const { answer, gate, open } = await world();
  const shown = await open();
  const done = await answer(tokenOf(shown.html), "deny");
  assert.match(done.html, /The agent was told no/u);
  assert.deepEqual(gate.told, ["deny"]);
});

test("a device that counts its uses is refused once its count does not grow", async () => {
  const { answer, challengeFor, device, gate, open, signIn } = await world(
    held,
    { counts: true }
  );
  const shown = await open();
  const token = tokenOf(shown.html);
  // Signed first and sent last, as a second copy of the key would.
  const earlier = device.sign(challengeFor(token, "allow"));
  const entered = await signIn();
  assert.equal(entered.status, 303);
  const seen = await answer(token, "allow", undefined, earlier);
  assert.match(seen.html, /not confirmed for this call/u);
  assert.deepEqual(gate.told, []);
  const fresh = await open();
  const done = await answer(tokenOf(fresh.html), "allow");
  assert.match(done.html, /This one call was released/u);
});

test("a forgotten passkey ends its session at once and signs in no more", async () => {
  const { answer, folder, gate, open, signIn } = await world();
  const shown = await open();
  const [kept] = passkeysIn(folder);
  assert.ok(forget(folder, nameOf(kept?.id ?? "")));
  const seen = await open();
  assert.equal(seen.status, 401);
  const decided = await answer(tokenOf(shown.html), "allow");
  assert.equal(decided.status, 401);
  const entered = await signIn();
  assert.equal(entered.status, 403);
  assert.deepEqual(gate.told, []);
});

test("a session ends after its time, and two cookies of its name count as none", async () => {
  const { folder } = await world();
  const [kept] = passkeysIn(folder);
  const sessions = new Sessions();
  const [cookie = ""] = sessions.start(nameOf(kept?.id ?? ""), 1000).split(";");
  const isOpen = (given: string, now: number) =>
    sessions.isOpen({ headers: { cookie: given } }, folder, now);
  assert.ok(isOpen(cookie, 1000 + SESSION_MS - 1));
  assert.ok(!isOpen(cookie, 1000 + SESSION_MS));
  assert.ok(!isOpen(`${cookie}; __Host-inbox=x`, 1001));
  assert.ok(!isOpen("__Host-inbox=x", 1001));
  assert.ok(!isOpen("", 1001));
});

test("a page runs its own script and nothing else, and says when a key may be copied", async () => {
  const { open, register } = await world(held, { ...outside, syncs: true });
  const made = await register();
  assert.match(made.html, /may be copied to your other devices/u);
  const seen = await open();
  assert.match(
    String(seen.headers["content-security-policy"]),
    /default-src 'none'; script-src 'sha256-[\w+/=]{44}'; style-src/u
  );
  assert.equal(seen.html.split("<script").length, 2);
});

test("the command makes the link, lists and forgets, and keeps no secret", async () => {
  const { folder, register } = await world(held, outside);
  const env = {
    INBOX_DECIDE_SOCKET: path.join(folder, "page.sock"),
    INBOX_DECIDE_URL: ORIGIN,
  };
  const run = async (...args: string[]) =>
    await Effect.runPromise(passkeyCommand(args, env));
  const [made = ""] = await run("add");
  const [address, token = ""] = made.split("#");
  assert.equal(address, `${ORIGIN}/decide/register`);
  assert.ok(
    !readFileSync(path.join(folder, "invite.json"), "utf-8").includes(token)
  );
  await register(token);
  const [line = ""] = await run("list");
  const [name = ""] = line.split(" ");
  const second = await Effect.runPromise(
    Effect.flip(passkeyCommand(["add"], env))
  );
  assert.match(
    second.message,
    new RegExp(`passkey forget ${name} removes`, "u")
  );
  assert.match(line, /on one device$/u);
  for (const file of readdirSync(path.join(folder, "passkeys"))) {
    const { mode } = statSync(path.join(folder, "passkeys", file));
    assert.equal(mode % 0o1000, 0o600);
  }
  assert.deepEqual(await run("forget", name), [`${name} can no longer decide`]);
  assert.deepEqual(await run("list"), []);
  for (const wrong of [
    ["forget", name],
    ["forget", "../x"],
    [],
    ["add", "x"],
  ]) {
    // oxlint-disable-next-line no-await-in-loop -- one folder, asked in order.
    const failure = await Effect.runPromise(
      Effect.flip(passkeyCommand(wrong, env))
    );
    assert.match(failure.message, /usage|no passkey/u);
  }
});

test("many wrong tries at once are no way around the limit, and right ones do not count", async () => {
  const { device, post, open, register, signIn } = await world(held, outside);
  await register();
  for (let tried = 0; tried <= MOST_FAILED; tried += 1) {
    // oxlint-disable-next-line no-await-in-loop -- counted one after the other.
    const entered = await signIn("/decide", device);
    assert.equal(entered.status, 303);
  }
  const shown = await open("/decide");
  const stranger = phone(ORIGIN);
  const seen = await Promise.all(
    Array.from(
      { length: 4 * MOST_FAILED },
      async () =>
        await post("/decide/sign-in", {
          proof: stranger.sign("AAAA"),
          to: "/decide",
          token: tokenOf(shown.html),
        })
    )
  );
  assert.equal(seen.filter(({ status }) => status === 403).length, MOST_FAILED);
});

test("a sign-in page stays good however often others load it, ends, and is not made up", async () => {
  const { device, open, post, register } = await world(held, outside);
  await register();
  const mine = await open(link);
  for (let loaded = 0; loaded < 300; loaded += 20) {
    // oxlint-disable-next-line no-await-in-loop -- as many at once as a socket takes.
    await Promise.all(
      Array.from({ length: 20 }, async () => await open("/decide"))
    );
  }
  const entered = await post("/decide/sign-in", {
    proof: device.sign(askedBy(mine.html, "sign-in") ?? ""),
    to: link,
    token: tokenOf(mine.html),
  });
  assert.equal(entered.status, 303);
  const passes = new Passes();
  const pass = passes.issue(1000);
  assert.ok(passes.challengeFor(pass, 300_999) !== undefined);
  assert.equal(passes.challengeFor(pass, 301_000), undefined);
  // Its end can't be moved, nor can another process's pass be used.
  const [, ...rest] = pass.split(".");
  assert.equal(
    passes.challengeFor(["999999", ...rest].join("."), 2000),
    undefined
  );
  assert.equal(new Passes().challengeFor(pass, 2000), undefined);
  assert.ok(passes.spend(pass, 2000));
  assert.ok(!passes.spend(pass, 2000));
  assert.equal(passes.challengeFor(pass, 2000), undefined);
});

test("a link works once, also after its passkey was forgotten", async () => {
  const { folder, register } = await world(held, outside);
  const token = invite(folder, Date.now());
  await register(token);
  const [name = ""] = namesIn(folder);
  assert.ok(forget(folder, name));
  const again = await register(token, phone(ORIGIN));
  assert.match(again.html, /This link no longer works/u);
  assert.deepEqual(namesIn(folder), []);
});

test("a check that breaks decides nothing, and a second tap is answered too", async () => {
  const { answer, folder, gate, open } = await world();
  const shown = await open();
  const token = tokenOf(shown.html);
  // As on a full disk: the use can't be written down.
  chmodSync(path.join(folder, "passkeys"), 0o500);
  onTestFinished(() => {
    chmodSync(path.join(folder, "passkeys"), 0o700);
  });
  const [first, second] = await Promise.all([
    answer(token, "allow"),
    answer(token, "allow"),
  ]);
  const third = await answer(token, "allow");
  for (const { html, status } of [first, second, third]) {
    assert.equal(status, 403);
    assert.match(html, /not confirmed for this call/u);
  }
  assert.deepEqual(gate.told, []);
  chmodSync(path.join(folder, "passkeys"), 0o700);
});

test("a passkey forgotten while an answer is on its way stops that answer", async () => {
  const { answerSlowly, folder, gate, open } = await world();
  const shown = await open();
  const [name = ""] = namesIn(folder);
  const seen = await answerSlowly(tokenOf(shown.html), "deny", () => {
    forget(folder, name);
  });
  assert.equal(seen.status, 401);
  assert.deepEqual(gate.told, []);
});

test("the device is asked to verify its person, for making and for signing", async () => {
  const { folder, open, post, register } = await world(held, outside);
  const started = await post("/decide/register", {
    link: invite(folder, Date.now()),
    step: "start",
  });
  assert.match(
    started.html,
    /&quot;userVerification&quot;:&quot;required&quot;/u
  );
  assert.match(
    started.html,
    /&quot;authenticatorAttachment&quot;:&quot;platform&quot;/u
  );
  await register();
  const shown = await open();
  assert.match(
    shown.html,
    /&quot;userVerification&quot;:&quot;required&quot;/u
  );
  assert.match(
    String(shown.headers["content-security-policy"]),
    /form-action 'self'; base-uri 'none'; frame-ancestors 'none'$/u
  );
});

test("the command names a damaged passkey so it can be forgotten, and refuses an open folder", async () => {
  const { folder, open, register } = await world(held, outside);
  await register();
  const env = {
    INBOX_DECIDE_SOCKET: path.join(folder, "page.sock"),
    INBOX_DECIDE_URL: ORIGIN,
  };
  const run = async (...args: string[]) =>
    await Effect.runPromise(passkeyCommand(args, env));
  const [name = ""] = namesIn(folder);
  writeFileSync(path.join(folder, "passkeys", `${name}.json`), "{");
  const shut = await open();
  assert.equal(shut.status, 503);
  const [line = ""] = await run("list");
  assert.ok(line.startsWith(`${name}  can't be read`));
  await assert.rejects(run("add"), new RegExp(`forget ${name} removes`, "u"));
  await run("forget", name);
  const [made = ""] = await run("add");
  assert.match(made, /\/decide\/register#/u);
  chmodSync(folder, 0o755);
  await assert.rejects(run("add"), /closed to everyone else/u);
  chmodSync(folder, 0o700);
});

test("a passkey forgotten while its signature is checked proves nothing", async () => {
  const { device, folder, place, runInside } = await world();
  const [name = ""] = namesIn(folder);
  const checked = runInside(() =>
    Effect.flip(provenBy(place, "AAAA", device.sign("AAAA")))
  );
  // The check has read the passkey and waits for the signature.
  assert.ok(forget(folder, name));
  const failure = await checked;
  assert.ok(failure instanceof NotProven);
});

test("a device that is done first keeps another out that was already being checked", async () => {
  const { folder, place, runInside } = await world(held, outside);
  const desk = new SignIn(place, new Sessions());
  const token = invite(folder, Date.now());
  const started = await runInside(() =>
    desk.register(new URLSearchParams({ link: token, step: "start" }))
  );
  const finished = runInside(() =>
    desk.register(
      new URLSearchParams({
        proof: phone(ORIGIN).make(askedBy(started.html, "make") ?? ""),
        step: "make",
        token: tokenOf(started.html),
      })
    )
  );
  const first = { added: 1, id: "first", publicKey: "AAAA", synced: false };
  keep(folder, first, 0);
  const seen = await finished;
  assert.match(seen.html, /Another device decides already/u);
  assert.deepEqual(namesIn(folder), [nameOf("first")]);
});

test("two answers that say the same count are not both taken", async () => {
  const { device, post } = await world(held, { counts: true });
  // Each from a page of its own, as from the device and from a copy of its key.
  const pages = [
    await post("/decide", {}, { ...fromBoth, cookie: "" }),
    await post("/decide", {}, { ...fromBoth, cookie: "" }),
  ];
  const entered = await Promise.all(
    pages.map(
      async ({ html }) =>
        await post("/decide/sign-in", {
          proof: device.sign(askedBy(html, "sign-in") ?? "", { used: 100 }),
          to: "/decide",
          token: tokenOf(html),
        })
    )
  );
  assert.deepEqual(
    entered.map(({ status }) => status).toSorted((a = 0, b = 0) => a - b),
    [303, 403]
  );
});
