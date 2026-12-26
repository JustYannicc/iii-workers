import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { Effect } from "effect";
import { onTestFinished, test } from "vitest";

import {
  counterOf,
  forget,
  invite,
  isInvited,
  keep,
  kindOf,
  nameOf,
  passkeysIn,
  saveCounter,
} from "../src/decide/passkeys.ts";
import { challengeOf } from "../src/decide/second-device.ts";
import {
  admit,
  codeOf,
  letWait,
  waitingIn,
  WAITS_MS,
} from "../src/decide/waiting-device.ts";
import { passkeyCommand } from "../src/passkey-command.ts";
import {
  decideWorld,
  fromBoth,
  held,
  ORIGIN,
  tokenOf,
} from "./decide-world.ts";
import { askedBy, phone } from "./phone.ts";
import type { Phone } from "./phone.ts";

const DEVICE = "/decide/device";
const codeIn = (html: string) =>
  /class="code">(?<code>\d{4} \d{4})</u.exec(html)?.groups?.code;

/** The person's phone decides already, and is signed in. */
const world = async () => {
  const made = await decideWorld(held);
  onTestFinished(made.close);
  const env = {
    INBOX_DECIDE_SOCKET: path.join(made.folder, "page.sock"),
    INBOX_DECIDE_URL: ORIGIN,
  };
  return {
    ...made,
    /** Answers a showing of the question as this device would. */
    say: async (html: string, answer: "add" | "no", signs: Phone) =>
      await made.post(DEVICE, {
        device: answer,
        token: tokenOf(html),
        ...(answer === "add" && {
          proof: signs.sign(askedBy(html, "add") ?? ""),
        }),
      }),
    run: async (...args: string[]) =>
      await Effect.runPromise(passkeyCommand(args, env)),
  };
};

test("a second device decides once the first said yes to the code both show, and the person is told", async () => {
  const { device, folder, gate, open, register, say, signIn } = await world();
  const mac = phone(ORIGIN);
  const asked = await register(invite(folder, Date.now()), mac);
  assert.match(asked.html, /Now say yes on your other device/u);
  assert.equal(passkeysIn(folder).length, 1);
  const list = await open("/decide");
  assert.match(list.html, /A second device asks to decide too/u);
  const question = await open(DEVICE);
  assert.equal(codeIn(question.html), codeIn(asked.html));
  assert.notEqual(codeIn(question.html), undefined);
  assert.deepEqual(gate.notices, []);
  const added = await say(question.html, "add", device);
  assert.match(added.html, /Both devices can decide now/u);
  assert.deepEqual(
    gate.notices.map(({ title }) => title),
    ["A second device can decide in Inbox"]
  );
  for (const each of [mac, device]) {
    // oxlint-disable-next-line no-await-in-loop -- one session after the other.
    const entered = await signIn("/decide", each);
    assert.equal(entered.status, 303);
  }
  const later = await open("/decide");
  assert.match(later.html, /2 devices can decide here/u);
  const again = await open(DEVICE);
  assert.match(again.html, /No device is asking any more/u);
});

test("until that yes the second device sees and decides nothing", async () => {
  const { device, folder, open, post, register, say, signIn } = await world();
  const mac = phone(ORIGIN);
  await register(invite(folder, Date.now()), mac);
  const refused = await signIn("/decide", mac);
  assert.equal(refused.status, 403);
  // The phone's session, but no fingerprint, the new device's own, or one for another showing.
  const bare = await open(DEVICE);
  const without = await post(DEVICE, {
    device: "add",
    token: tokenOf(bare.html),
  });
  const shown = await open(DEVICE);
  const own = await say(shown.html, "add", mac);
  const [first, second] = [await open(DEVICE), await open(DEVICE)];
  const other = await post(DEVICE, {
    device: "add",
    proof: device.sign(askedBy(first.html, "add") ?? ""),
    token: tokenOf(second.html),
  });
  for (const { html } of [without, own, other]) {
    assert.match(html, /The new device can&#39;t decide yet/u);
  }
  // Each showing takes one answer.
  const used = await say(second.html, "add", device);
  assert.match(used.html, /no longer valid/u);
  assert.equal(passkeysIn(folder).length, 1);
});

test("without a session nobody sees the code or answers", async () => {
  const { folder, open, post, register, send } = await world();
  await register(invite(folder, Date.now()), phone(ORIGIN));
  const { html } = await open(DEVICE);
  const nobody = { cookie: "", host: new URL(ORIGIN).host };
  const seen = await send("GET", DEVICE, {
    ...nobody,
    "x-forwarded-proto": "https",
  });
  assert.equal(seen.status, 401);
  assert.equal(codeIn(seen.html), undefined);
  const sent = await post(
    DEVICE,
    { device: "no", token: tokenOf(html) },
    {
      ...nobody,
      "content-type": "application/x-www-form-urlencoded",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      "x-forwarded-proto": "https",
    }
  );
  assert.equal(sent.status, 401);
  assert.notEqual(waitingIn(folder, Date.now()), undefined);
});

test("a no sends it away, and only one asks at a time", async () => {
  const { device, folder, open, register, say } = await world();
  const [mac, stranger] = [phone(ORIGIN), phone(ORIGIN)];
  await register(invite(folder, Date.now()), stranger);
  const beside = await register(invite(folder, Date.now()), mac);
  assert.match(beside.html, /Another device is asking already/u);
  const about = await open(DEVICE);
  const refused = await say(about.html, "no", device);
  assert.match(refused.html, /It can&#39;t decide/u);
  assert.equal(waitingIn(folder, Date.now()), undefined);
  const asked = await register(invite(folder, Date.now()), mac);
  const question = await open(DEVICE);
  const added = await say(question.html, "add", device);
  assert.match(added.html, /Both devices can decide now/u);
  assert.ok(
    passkeysIn(folder).some((each) => codeOf(each) === codeIn(asked.html))
  );
  // Two are the most.
  const third = await register(invite(folder, Date.now()), stranger);
  assert.match(third.html, /Two devices decide already/u);
  assert.equal(passkeysIn(folder).length, 2);
});

test("a yes counts for the device it was shown for, not for one that took its place", async () => {
  const { device, folder, open, register, run, say } = await world();
  await register(invite(folder, Date.now()), phone(ORIGIN));
  const { html } = await open(DEVICE);
  // A newer link, and another device through it, while the question is open.
  const [link = ""] = await run("add");
  assert.equal(waitingIn(folder, Date.now()), undefined);
  await register(link.split("#")[1], phone(ORIGIN));
  const added = await say(html, "add", device);
  assert.match(added.html, /No device is asking any more/u);
  assert.equal(passkeysIn(folder).length, 1);
  assert.notEqual(waitingIn(folder, Date.now()), undefined);
});

test("it waits ten minutes, and what waits is one exact key", async () => {
  const passkey = { added: 0, id: "a", publicKey: "k", synced: false };
  const { folder } = await world();
  const saidBy = nameOf(passkeysIn(folder)[0]?.id ?? "");
  letWait(folder, { counter: 0, passkey }, 1000);
  assert.notEqual(waitingIn(folder, 1000 + WAITS_MS - 1), undefined);
  assert.equal(waitingIn(folder, 1000 + WAITS_MS), undefined);
  // A clock set back does not give it more time.
  assert.equal(waitingIn(folder, 999), undefined);
  assert.ok(!admit(folder, passkey, { now: 1000 + WAITS_MS, saidBy }));
  assert.ok(
    !admit(folder, { ...passkey, publicKey: "other" }, { now: 2000, saidBy })
  );
  // The one that said yes was taken away meanwhile.
  assert.ok(!admit(folder, passkey, { now: 2000, saidBy: nameOf("gone") }));
  assert.ok(admit(folder, passkey, { now: 2000, saidBy }));
  assert.ok(!admit(folder, passkey, { now: 2000, saidBy }));
  // With two in, a third that waited all the same stays out.
  const third = { ...passkey, id: "b" };
  letWait(folder, { counter: 0, passkey: third }, 2000);
  assert.ok(!admit(folder, third, { now: 2000, saidBy }));
  assert.equal(passkeysIn(folder).length, 2);
});

test("a yes is signed over the new device's key and the showing", () => {
  const passkey = { added: 0, id: "a", publicKey: "k", synced: false };
  const signed = challengeOf("token", passkey);
  assert.equal(signed, challengeOf("token", { ...passkey, added: 9 }));
  for (const other of [
    challengeOf("other", passkey),
    challengeOf("token", { ...passkey, id: "b" }),
    challengeOf("token", { ...passkey, publicKey: "l" }),
  ]) {
    assert.notEqual(signed, other);
  }
});

test("the code follows from the key", () => {
  const passkey = { added: 0, id: "a", publicKey: "k", synced: false };
  assert.match(codeOf(passkey), /^\d{4} \d{4}$/u);
  assert.equal(codeOf(passkey), codeOf({ ...passkey, added: 5, synced: true }));
  assert.notEqual(codeOf(passkey), codeOf({ ...passkey, publicKey: "l" }));
  assert.notEqual(codeOf(passkey), codeOf({ ...passkey, id: "b" }));
});

test("a device that takes the first one's id is not taken", async () => {
  const { device, folder, register } = await world();
  const [first] = passkeysIn(folder);
  // The very device again, past the browser that would refuse it.
  const made = await register(invite(folder, Date.now()), device);
  assert.match(made.html, /No passkey was made/u);
  assert.equal(waitingIn(folder, Date.now()), undefined);
  assert.deepEqual(passkeysIn(folder), [first]);
});

test("the command says who waits and who decides alone after one is gone", async () => {
  const { device, folder, open, register, run, say } = await world();
  const mac = phone(ORIGIN);
  const asked = await register(invite(folder, Date.now()), mac);
  const listed = await run("list");
  assert.equal(listed.length, 2);
  assert.match(
    listed[1] ?? "",
    new RegExp(`waits for a yes .* code ${codeIn(asked.html)}$`, "u")
  );
  const question = await open(DEVICE);
  await say(question.html, "add", device);
  await assert.rejects(run("add"), /two devices decide already/u);
  const [first = "", second = ""] = await run("list");
  const [one = "", other = ""] = [first, second].map(
    (line) => line.split(" ")[0]
  );
  assert.deepEqual(await run("forget", one), [
    `${one} can no longer decide`,
    `a device decides alone now: ${second}`,
  ]);
  // Whoever waits is sent away with it: nobody expects a question about them any more.
  await register(invite(folder, Date.now()), phone(ORIGIN));
  assert.deepEqual(await run("forget", other), [
    `${other} can no longer decide`,
    "no device can decide now",
  ]);
  assert.equal(waitingIn(folder, Date.now()), undefined);
});

test("a link made beside a device lets nobody in once that device is gone", async () => {
  const { folder, open, post, register, run, signIn } = await world();
  const [stranger, late] = [phone(ORIGIN), phone(ORIGIN)];
  const [link = ""] = await run("add");
  const token = link.split("#")[1] ?? "";
  // One has only the link, the other has opened it already.
  const started = await post("/decide/register", {
    link: token,
    step: "start",
  });
  const [kept] = passkeysIn(folder);
  await run("forget", nameOf(kept?.id ?? ""));
  const finished = await post("/decide/register", {
    proof: stranger.make(askedBy(started.html, "make") ?? ""),
    step: "make",
    token: tokenOf(started.html),
  });
  const opened = await register(token, late);
  for (const { html } of [finished, opened]) {
    assert.match(html, /This link no longer works/u);
  }
  assert.deepEqual(passkeysIn(folder), []);
  await signIn("/decide", stranger);
  const seen = await open("/decide");
  assert.equal(seen.status, 401);
});

test("such a link counts for nothing even where it was left lying", async () => {
  const { folder } = await world();
  const token = invite(folder, 1000);
  assert.ok(isInvited(folder, token, 1000));
  const [kept] = passkeysIn(folder);
  assert.ok(forget(folder, nameOf(kept?.id ?? "")));
  assert.ok(!isInvited(folder, token, 1000));
  // One made for the first device does count.
  assert.ok(isInvited(folder, invite(folder, 1000), 1000));
});

test("a device is told apart by what its browser says, on the page and in the command", async () => {
  const { folder, open, post, run } = await world();
  const mac = phone(ORIGIN, { syncs: true });
  const from = {
    ...fromBoth,
    "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
  };
  const started = await post(
    "/decide/register",
    { link: invite(folder, Date.now()), step: "start" },
    from
  );
  const asked = await post(
    "/decide/register",
    {
      proof: mac.make(askedBy(started.html, "make") ?? ""),
      step: "make",
      token: tokenOf(started.html),
    },
    from
  );
  const question = await open(DEVICE);
  assert.match(question.html, /says it is a Mac/u);
  // Its passkey is not on it alone.
  for (const { html } of [asked, question]) {
    assert.match(html, /may be copied to other devices/u);
  }
  const [, waits = ""] = await run("list");
  const [name = ""] = waits.split(" ");
  assert.match(waits, /a Mac {2}waits for a yes/u);
  assert.deepEqual(await run("forget", name), [`${name} no longer waits`]);
  assert.equal(waitingIn(folder, Date.now()), undefined);
  assert.equal(passkeysIn(folder).length, 1);
});

test.each([
  ["Mozilla/5.0 (Linux; Android 16; Pixel 10)", "Android"],
  ["Mozilla/5.0 (iPhone; CPU iPhone OS 20_0 like Mac OS X)", "iPhone"],
  ["Mozilla/5.0 (X11; Linux x86_64)", "Linux"],
  ["curl/8", undefined],
  [undefined, undefined],
])("%s is %s", (userAgent, kind) => {
  assert.equal(kindOf(userAgent), kind);
});

test("a kind of device this version does not know keeps nobody out", async () => {
  const { folder, open, run } = await world();
  const [kept] = passkeysIn(folder);
  const name = nameOf(kept?.id ?? "");
  writeFileSync(
    path.join(folder, "passkeys", `${name}.json`),
    JSON.stringify({ ...kept, kind: "Fridge" })
  );
  const seen = await open("/decide");
  assert.equal(seen.status, 200);
  const [line = ""] = await run("list");
  assert.ok(line.startsWith(`${name}  a device  made`));
});

test("a name that is none removes nothing and says so", async () => {
  const { folder, run } = await world();
  const [kept] = passkeysIn(folder);
  invite(folder, Date.now());
  for (const wrong of ["../invite", nameOf(kept?.id ?? "").toUpperCase()]) {
    // oxlint-disable-next-line no-await-in-loop -- one folder, asked in order.
    await assert.rejects(run("forget", wrong), /no passkey of that name/u);
  }
  assert.deepEqual(passkeysIn(folder), [kept]);
});

test("a passkey whose count can't be kept does not count", async () => {
  const { folder } = await world();
  const next = { added: 0, id: "b", publicKey: "k", synced: false };
  // A folder in the counter's place, so that writing it fails.
  mkdirSync(path.join(folder, "passkeys", `${nameOf(next.id)}.counter`));
  assert.throws(() => {
    keep(folder, next, 0);
  });
  assert.equal(passkeysIn(folder).length, 1);
});

test("whoever has no link that works learns nothing of the devices", async () => {
  const { folder, register } = await world();
  await register(invite(folder, Date.now()), phone(ORIGIN));
  const seen = await register("guess", phone(ORIGIN));
  assert.match(seen.html, /This link no longer works/u);
});

test("a passkey is there whole or not at all, and never in another's place", async () => {
  const { folder } = await world();
  const [first] = passkeysIn(folder);
  assert.ok(first !== undefined);
  saveCounter(folder, nameOf(first.id), 7);
  assert.throws(() => {
    keep(folder, { ...first, publicKey: "other" }, 0);
  }, /EEXIST/u);
  assert.equal(counterOf(folder, nameOf(first.id)), 7);
  assert.deepEqual(passkeysIn(folder), [first]);
  const name = nameOf(first.id);
  assert.deepEqual(readdirSync(path.join(folder, "passkeys")).toSorted(), [
    `${name}.counter`,
    `${name}.json`,
  ]);
});
