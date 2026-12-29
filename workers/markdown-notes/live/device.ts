// Proves device sync on a real engine with two throwaway devices, each a worker made with
// iii-browser-sdk, the SDK the Obsidian plugin uses (Node 24 has the WebSocket it needs).
//   pnpm live:device        with III_URL set and the markdown-notes worker running on a throwaway vault
// It makes notes under "Live proof/" and one conflict, and prints what each step returned.
// Never point it at a real vault.
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { registerWorker } from "iii-browser-sdk";

const url = process.env.III_URL ?? "ws://localhost:49134";
const run = randomUUID().slice(0, 8);

interface Landing {
  readonly status: "landed" | "conflict";
  readonly head: string;
  readonly conflict: {
    readonly conflict: string;
    readonly paths: string[];
  } | null;
}

const device = (id: string) => {
  const heads: string[] = [];
  const sdk = registerWorker(url, {
    workerName: `markdown-notes-device-${id}`,
  });
  sdk.registerFunction(
    `markdown-notes-device::${id}::on-head`,
    // oxlint-disable-next-line require-await -- the SDK takes a function returning a promise.
    async ({ head }: { head: string }) => {
      heads.push(head);
      return {};
    }
  );
  const call = async <T>(function_id: string, payload: unknown) =>
    (await sdk.call({ function_id, payload })) as T;
  return { call, heads, id, sdk };
};

const until = async (what: string, done: () => boolean) => {
  const deadline = Date.now() + 15_000;
  while (!done()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`);
    }
    // oxlint-disable-next-line no-await-in-loop -- polling: each check waits for the one before.
    await sleep(50);
  }
};

const laptop = device(`proof-laptop-${run}`);
const phone = device(`proof-phone-${run}`);
const report: Record<string, unknown> = { run };
try {
  const start = await laptop.call<{ head: string }>(
    "markdown-notes::sync::hello",
    {
      device: laptop.id,
      name: "Proof laptop",
    }
  );
  await phone.call("markdown-notes::sync::hello", {
    device: phone.id,
    name: "Proof phone",
  });
  report.start = start.head;

  const path = `Live proof/${run}.md`;
  const pushed = await laptop.call<Landing>("markdown-notes::sync::push", {
    base: start.head,
    device: laptop.id,
    edits: [{ content: "one\ntwo\nthree\n", path }],
    operation: `live-${run}-1`,
  });
  report.pushed = pushed;
  const retried = await laptop.call<Landing>("markdown-notes::sync::push", {
    base: start.head,
    device: laptop.id,
    edits: [{ content: "one\ntwo\nthree\n", path }],
    operation: `live-${run}-1`,
  });
  report.retrySameResult = JSON.stringify(retried) === JSON.stringify(pushed);

  await until("the phone's hint", () => phone.heads.includes(pushed.head));
  report.phoneHinted = phone.heads;
  report.laptopHinted = laptop.heads.length;

  const pulled = await phone.call<{
    changes: { path: string; blob: string | null }[];
    head: string;
  }>("markdown-notes::sync::changes", { device: phone.id, since: start.head });
  report.pulled = pulled.changes;
  const file = await phone.call<{ data: string; encoding: string }>(
    "markdown-notes::sync::read",
    {
      path,
      revision: pulled.head,
    }
  );
  report.readBack =
    file.data === "one\ntwo\nthree\n" && file.encoding === "utf-8";

  const merged = await phone.call<Landing>("markdown-notes::sync::push", {
    base: pulled.head,
    device: phone.id,
    edits: [{ content: "one\ntwo\nthree\nfour from the phone\n", path }],
    operation: `live-${run}-2`,
  });
  report.phonePush = merged.status;
  const clash = await laptop.call<Landing>("markdown-notes::sync::push", {
    base: pushed.head,
    device: laptop.id,
    edits: [{ content: "one\ntwo\nthree\nfour from the laptop\n", path }],
    operation: `live-${run}-3`,
  });
  report.laptopClash = clash;
  const status = await laptop.call<{ landing: Landing | null }>(
    "markdown-notes::sync::status",
    {
      operation: `live-${run}-3`,
    }
  );
  report.statusOfClash = status.landing?.status;
  console.log(JSON.stringify(report, null, 2));
} finally {
  await Promise.all([laptop.sdk.shutdown(), phone.sdk.shutdown()]);
}
