import assert from "node:assert/strict";

import { call, eventText } from "iii-effect";
import { stateList } from "iii-effect/state";
import { onTestFinished, test, vi } from "vitest";

import * as c from "../src/contracts.ts";
import { LOGIN } from "./bridge.ts";
import { ALICE, GROUP } from "./homeserver.ts";
import { world } from "./world.ts";
import type { World } from "./world.ts";

const OTHER = "41790000077";
const live = (id = LOGIN) => ({
  id,
  name: `+${id}`,
  state: { state_event: "CONNECTED" },
});
const sample = { body: "sample", msgtype: "m.text" };
const look = async (w: World) => {
  const read = await w.run(call(c.look, {}));
  assert.ok(read._tag === "Success");
  return read.success;
};
const first = async (receiver?: string) => {
  const settings = { raisesPerLook: 100, syncSeconds: 5 };
  const w = await world(
    receiver === undefined ? { settings } : { settings, receiver }
  );
  w.hs.longPoll.on = false;
  w.wa.logins.push(live());
  await w.keep("work");
  await look(w);
  return w;
};

test("every write refuses the other login after the hub checked the account", async () => {
  const w = await first();
  const original = await w.run(call(c.chat, { chat: GROUP }));
  assert.ok(original._tag === "Success");
  const target = { account: original.success.chat.account, chat: GROUP };
  const input = {
    ...target,
    message: w.hs.arrive(GROUP, ALICE, sample).event_id,
  };
  w.wa.logins.splice(0, 1, live(OTHER));
  await w.keep("work", OTHER);
  const results = await Promise.all([
    w.run(call(c.send, { ...target, text: "sample" })),
    w.run(call(c.edit, { ...input, text: "sample" })),
    w.run(call(c.remove, input)),
    w.run(call(c.react, { ...input, reaction: "👍" })),
    w.run(call(c.markRead, input)),
    w.run(call(c.react, { ...input, reaction: "👍", remove: true })),
    w.run(
      call(c.send, {
        ...target,
        attachment: {
          base64: "AQID",
          mime_type: "image/png",
          file_name: "sample.png",
        },
      })
    ),
  ]);
  assert.equal(w.hs.recorded.filter((each) => each.method !== "GET").length, 0);
  assert.deepEqual(
    results.map((each) => each._tag),
    Array.from({ length: 7 }, () => "Failure")
  );
});

test("an outage on one network leaves the other free to deliver all 101 events", async () => {
  const w = await first();
  const room = "!signal:example.org";
  await w.keep("signal", "s", "signal");
  w.hs.portal(room, "s", "elsewhere");
  w.hs.setPortal(room, "signal", "s");
  await w.acceptInvitations();
  w.wa.whoamiFails.now = true;
  const held = w.hs.arrive(GROUP, ALICE, sample);
  const oldest = w.hs.arrive(room, ALICE, sample);
  const one = await look(w);
  const more = Array.from({ length: 100 }, () =>
    w.hs.arrive(room, ALICE, sample)
  );
  const two = await look(w);
  assert.deepEqual([one.raised, two.raised], [1, 100]);
  assert.ok(one.codes.includes("logins_unread"));
  assert.deepEqual(
    w.handed.map((each) => each.message_id),
    [oldest, ...more].map((each) => each.event_id)
  );
  w.wa.whoamiFails.now = false;
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 15_000);
  const recovered = await look(w);
  assert.equal(recovered.raised, 1);
  assert.equal(w.handed.at(-1)?.message_id, held.event_id);
  const idle = await look(w);
  assert.equal(idle.raised, 0);
  assert.ok(!eventText(w.events).includes(LOGIN));
});

test("a limited timeline warns the operator about lost events", async () => {
  const w = await first();
  for (let i = 0; i < 101; i += 1) {
    w.hs.arrive(GROUP, ALICE, sample);
  }
  const limited = await look(w);
  assert.ok(limited.codes.includes("cut_short"));
  assert.match(eventText(w.events), /may have been lost/u);
});

test("the receiver can change without any keep changing", async () => {
  const w = await first(LOGIN);
  await w.keep("home", OTHER);
  w.wa.logins.push(live(OTHER));
  w.hs.arrive(GROUP, ALICE, sample);
  await look(w);
  w.hs.setPortal(GROUP, "whatsapp", OTHER);
  w.hs.arrive(GROUP, ALICE, sample);
  await look(w);
  assert.deepEqual(
    w.handed.map((each) => each.account),
    [`whatsapp:${LOGIN}`, `whatsapp:${OTHER}`]
  );
});

for (const ids of [[LOGIN, OTHER], [], [OTHER]]) {
  test(`an unresolved room waits through a list of ${ids.length} logins`, async () => {
    const w = await first();
    const pending = w.hs.arrive(GROUP, ALICE, sample);
    w.wa.logins.splice(0, 1, ...ids.map(live));
    const held = await look(w);
    assert.equal(held.raised, 0);
    assert.ok(held.codes.includes("logins_unread"));
    w.wa.logins.splice(0, ids.length, live());
    onTestFinished(() => {
      vi.useRealTimers();
    });
    vi.setSystemTime(Date.now() + 15_000);
    await look(w);
    assert.deepEqual(
      w.handed.map((each) => each.message_id),
      [pending.event_id]
    );
  });
}

const forget = async (w: World) => {
  const removed = await w.run(
    call(c.forget, { account: "work", service: "messages-bridges-whatsapp" }),
    "connect"
  );
  assert.ok(removed._tag === "Success");
};

test("a look rereads kept accounts after a long poll", async () => {
  const w = await first(LOGIN);
  w.hs.longPoll.on = true;
  const pending = look(w);
  await vi.waitFor(() => {
    assert.equal(w.hs.held(), 1);
  });
  await forget(w);
  w.hs.arrive(GROUP, ALICE, sample);
  const response = await pending;
  assert.equal(response.raised, 0);
});

for (const forgotten of [false, true]) {
  test(`a new login cannot inherit unbound history after ${forgotten ? "forget" : "phone removal"}`, async () => {
    const w = await first();
    const input = {
      chat: GROUP,
      message: w.hs.arrive(GROUP, ALICE, sample).event_id,
    };
    const old = await w.run(call(c.get, input));
    assert.ok(old._tag === "Success");
    if (forgotten) {
      await forget(w);
    } else {
      w.wa.logins.length = 0;
    }
    w.wa.logins.push(live(OTHER));
    await w.keep("home", OTHER);
    const read = await w.run(call(c.get, input));
    assert.equal(read._tag, "Failure");
    const later = await look(w);
    assert.equal(later.raised, 0);
  });
}

test("a logged out receiver cannot send even while still listed", async () => {
  const w = await first(LOGIN);
  const [login] = w.wa.logins;
  assert.ok(login !== undefined);
  login.state.state_event = "LOGGED_OUT";
  const sent = await w.run(
    call(c.send, { account: `whatsapp:${LOGIN}`, chat: GROUP, text: "sample" })
  );
  assert.equal(sent._tag, "Failure");
  assert.ok(!w.hs.recorded.some((request) => request.method === "PUT"));
});

test("a full queue retries the rest without repeating the first event", async () => {
  const w = await world({ settings: { mostWaiting: 1 } });
  w.hs.longPoll.on = false;
  w.wa.logins.push(live());
  await w.keep("work");
  await look(w);
  const one = w.hs.arrive(GROUP, ALICE, sample);
  const two = w.hs.arrive(GROUP, ALICE, sample);
  const full = await look(w);
  assert.ok(full.codes.includes("full"));
  onTestFinished(() => {
    vi.useRealTimers();
  });
  vi.setSystemTime(Date.now() + 15_000);
  const rest = await look(w);
  assert.equal(rest.raised, 1);
  assert.deepEqual(
    w.handed.map((event) => event.message_id),
    [one.event_id, two.event_id]
  );
});

test("a changed receiver refuses the write while both accounts stay connected", async () => {
  const w = await first(LOGIN);
  w.wa.logins.push(live(OTHER));
  await w.keep("home", OTHER);
  w.hs.setPortal(GROUP, "whatsapp", OTHER);
  const sent = await w.run(
    call(c.send, { account: `whatsapp:${LOGIN}`, chat: GROUP, text: "sample" })
  );
  assert.equal(sent._tag, "Failure");
  assert.ok(!w.hs.recorded.some((request) => request.method === "PUT"));
});

test("a receiver change during an upload stops the message before dispatch", async () => {
  const w = await first(LOGIN);
  w.wa.logins.push(live(OTHER));
  await w.keep("home", OTHER);
  w.hs.afterUpload.run = () => {
    w.hs.setPortal(GROUP, "whatsapp", OTHER);
  };
  const sent = await w.run(
    call(c.send, {
      account: `whatsapp:${LOGIN}`,
      attachment: {
        base64: "AQID",
        file_name: "sample.png",
        mime_type: "image/png",
      },
      chat: GROUP,
    })
  );
  assert.equal(w.hs.media.size, 1);
  assert.equal(sent._tag, "Failure");
  assert.ok(!w.hs.recorded.some((request) => request.path.includes("/send/")));
});

test("an unreadable kept list after polling leaves the token in place", async () => {
  const w = await first(LOGIN);
  w.hs.longPoll.on = true;
  const reading = look(w);
  await vi.waitFor(() => {
    assert.equal(w.hs.held(), 1);
  });
  w.stateDown.add(stateList.id);
  const arrived = w.hs.arrive(GROUP, ALICE, sample);
  const failed = await reading;
  assert.deepEqual(failed.codes, ["accounts_unread"]);
  assert.equal(failed.raised, 0);
  w.stateDown.clear();
  w.hs.longPoll.on = false;
  const recovered = await look(w);
  assert.equal(recovered.raised, 1);
  assert.equal(w.handed.at(-1)?.message_id, arrived.event_id);
});
