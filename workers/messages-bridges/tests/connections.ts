// The page, the worker reporting its health, and the hub use the same in-memory state.
// Only the homeserver and WhatsApp bridge stand in for the network, both on loopback.
import assert from "node:assert/strict";

import { stepsList, stepsStep } from "connect/contracts";
import { phaseOf, stepPage, stepWorker } from "connect/testing/steps";
import { Layer, ManagedRuntime, Schema } from "effect";
import { call, serve } from "iii-effect";
import { hubWith } from "messages/testing";
import { onTestFinished, vi } from "vitest";

import { functions } from "../src/functions.ts";
import { Machine } from "../src/machine.ts";
import { registerOnce } from "../src/registration.ts";
import { settings } from "../src/settings.ts";
import { secrets, world } from "./world.ts";

export const personal = {
  account: "personal",
  login: "12025550101",
  phone: "+1 202 555 0101",
};
export const work = {
  account: "work",
  login: "12025550102",
  phone: "+1 202 555 0102",
};
export const club = {
  account: "club",
  login: "12025550103",
  phone: "+1 202 555 0103",
};
const worker = "messages-bridges";
export const service = "messages-bridges-whatsapp";
const page = { page: "page-aaaaaaaaaaaaaaaa", service };
export const byAccount = (a: { account: string }, b: { account: string }) =>
  a.account.localeCompare(b.account);

export const connections = async (split = true) => {
  const w = await world(split ? { receiver: work.login } : {});
  const backend = serve(...functions, secrets).pipe(
    Layer.provideMerge(Layer.succeed(Machine, w.machine)),
    Layer.provideMerge(
      settings.of(Schema.decodeUnknownSync(settings.schema)({ events: false }))
    )
  );
  const hub = hubWith(w.state, "bridges");
  const messages = ManagedRuntime.make(
    backend.pipe(Layer.provideMerge(hub.layer))
  );
  const browser = ManagedRuntime.make(
    backend.pipe(Layer.provideMerge(stepPage(w.state, worker)))
  );
  const bridge = ManagedRuntime.make(
    backend.pipe(Layer.provideMerge(stepWorker(w.state, worker)))
  );
  onTestFinished(async () => {
    await Promise.all([
      browser.dispose(),
      bridge.dispose(),
      messages.dispose(),
    ]);
  });
  assert.deepEqual(
    await bridge.runPromise(registerOnce({ id: service, name: "WhatsApp" })),
    { outcome: "registered" }
  );

  const start = async (account: string) =>
    await browser.runPromise(call(stepsStep, { ...page, account }));
  const qr = async (account: string) => {
    const first = await start(account);
    assert.ok("show" in first && first.show === "qr", JSON.stringify(first));
    assert.equal(first.account, account);
    return {
      next: { ...page, sign_in_id: first.sign_in_id },
      phase: phaseOf(first).phase,
    };
  };
  const scan = async ({ account, login, phone }: typeof work) => {
    const { next } = await qr(account);
    const answer = browser.runPromise(call(stepsStep, next));
    await vi.waitFor(
      () => {
        assert.equal(w.wa.held().length, 1);
      },
      { timeout: 10_000 }
    );
    const [held] = w.wa.held();
    assert.ok(held !== undefined);
    w.wa.scan(held, login, phone);
    return await answer;
  };
  const add = async (number: typeof work) => {
    assert.deepEqual(await scan(number), {
      account: number.account,
      done: { name: number.phone },
    });
  };
  const serviceRow = async () => {
    const listed = await browser.runPromise(call(stepsList, {}));
    const row = listed.services.find((each) => each.id === service);
    assert.ok(row);
    assert.equal(row.accounts_kept, "several");
    assert.equal(row.reach, "running");
    return row;
  };
  const rows = async () => {
    const row = await serviceRow();
    return row.accounts
      .toSorted(byAccount)
      .map(({ account, name, reason, status, title }) => ({
        account,
        name,
        reason,
        status,
        title,
      }));
  };
  // A service holds one sign-in at a time.
  const addThree = async () => {
    await add(personal);
    await add(work);
    await add(club);
  };
  return {
    add,
    addThree,
    bridge,
    browser,
    hub,
    messages,
    qr,
    rows,
    scan,
    serviceRow,
    start,
    w,
  };
};
