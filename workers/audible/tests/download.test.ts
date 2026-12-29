// A copy end to end on a test worker: connect standing in for Audible's API, a download server and
// iii's storage on loopback, connect's device facts. The book is a short chaptered M4B encrypted
// the way Audible serves it, with a voucher sealed for the stand-in device.
// The worker runs with payloads off (src/index.ts), which the kit requires before it asks for a
// licence: the tests do too.
import "iii-effect/private";
import assert from "node:assert/strict";
import {
  copyFile,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { AccountWithId } from "connect/contracts";
import { Effect, Schema } from "effect";
import { call } from "iii-effect";
import { afterAll, test } from "vitest";

import { encryptInPlace } from "../src/aaxc.ts";
import { DownloadFailed, downloadBook } from "../src/contracts.ts";
import { SAID } from "../src/copy-failures.ts";
import type { Said } from "../src/copy-failures.ts";
import { sealVoucher } from "../src/voucher.ts";
import type { Sent } from "./fixtures.ts";
import { product, standIn } from "./fixtures.ts";
import { loopback, storageAndDevice } from "./storage.ts";
import type { Objects } from "./storage.ts";

process.env.AUDIBLE_ALLOW_PRIVATE_CONTENT = "1";

const ASIN = "B0EXAMPLE3";
const KEY = Buffer.from("1f2e3d4c5b6a79881f2e3d4c5b6a7988", "hex");
const IV = Buffer.from("a0a1a2a3a4a5a6a7a8a9aaabacadaeaf", "hex");
const DEVICE = {
  customer_id: "amzn1.account.STANDIN",
  device_serial_number: "0123456789ABCDEF0123456789ABCDEF01234567",
  device_type: "A2CZJZGLK2JJVM",
};

const plain = await readFile(new URL("fixtures/book.m4b", import.meta.url));
const folder = await mkdtemp(nodePath.join(tmpdir(), "audible-download-"));
await copyFile(
  new URL("fixtures/book.m4b", import.meta.url),
  nodePath.join(folder, "book.aaxc")
);
await encryptInPlace(nodePath.join(folder, "book.aaxc"), KEY, IV);
const sealed = await readFile(nodePath.join(folder, "book.aaxc"));

const objects: Objects = new Map();
const server = await loopback(
  { "/cdn/book.aaxc": sealed, "/cover.jpg": Buffer.from("not really a jpeg") },
  objects
);

const licence = (extra: Record<string, unknown> = {}) => ({
  content_license: {
    content_metadata: {
      chapter_info: {
        chapters: [
          { length_ms: 5000, start_offset_ms: 0, title: "Opening" },
          {
            length_ms: 7000,
            start_offset_ms: 5000,
            title: "A Longer Second Chapter Title",
          },
        ],
        runtime_length_ms: 12_000,
      },
      content_url: { offline_url: `${server.url}/cdn/book.aaxc` },
    },
    drm_type: "Adrm",
    license_response: sealVoucher(DEVICE, ASIN, KEY, IV),
    status_code: "Granted",
    ...extra,
  },
});

const audible =
  (grant: () => unknown = () => licence()) =>
  (sent: Sent) => {
    if (sent.path.endsWith("/licenserequest")) {
      return { body: grant(), status: 200 };
    }
    return {
      body: {
        item: product(ASIN, {
          product_images: { "500": `${server.url}/cover.jpg` },
          title: "Lantern Keeper",
        }),
      },
      status: 200,
    };
  };

const worker = (
  answer: ReturnType<typeof audible>,
  device: typeof DEVICE | null | "not_owner" = DEVICE,
  options: {
    readonly storage?: string;
    readonly maxDownloadMb?: number;
    readonly connect?: Parameters<typeof standIn>[3];
  } = {}
) =>
  standIn(
    answer,
    storageAndDevice(options.storage ?? server.url, objects, device),
    options.maxDownloadMb === undefined
      ? {}
      : { maxDownloadMb: options.maxDownloadMb },
    options.connect
  );

/** Where a copy's file is in the bucket: under connect's id of its account, never its name. */
const keyOf = (
  copy: { readonly account_id: string },
  marketplace: string,
  file: string
) => `audible/id/${copy.account_id}/${marketplace}/${ASIN}/${file}`;

/** The one copy of the book in this marketplace that storage holds, by its file's ending. */
const storedKey = (marketplace: string, file: string) =>
  [...objects.keys()].find((key) =>
    key.endsWith(`/${marketplace}/${ASIN}/${file}`)
  );

/** The copy failed with exactly this case's fixed sentence and reason. */
const failedWith = (
  result: { readonly _tag: string; readonly failure?: unknown },
  said: Said
) => {
  assert.ok(
    result._tag === "Failure" && result.failure instanceof DownloadFailed,
    String(result.failure)
  );
  assert.equal(result.failure.message, SAID[said][1]);
  assert.equal(result.failure.reason, SAID[said][0]);
  return result.failure;
};

test("a book becomes a decrypted M4B in storage with its cover and chapters", async () => {
  objects.clear();
  const { readingPosts, run, sent } = worker(audible());
  const result = await run(
    call(downloadBook, { asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.equal(result.success.status, "done");
  assert.ok(result.success.status === "done");
  assert.equal(result.success.account, "work");
  assert.match(result.success.account_id, /^[0-9a-f-]{36}$/u);
  assert.deepEqual(result.success.file, {
    bucket: "media",
    key: keyOf(result.success, "us", "book.m4b"),
  });
  assert.deepEqual(result.success.cover, {
    bucket: "media",
    key: keyOf(result.success, "us", "cover.jpg"),
  });
  assert.equal(result.success.content_type, "audio/mp4");
  assert.equal(result.success.title, "Lantern Keeper");
  assert.equal(result.success.runtime_ms, 12_000);
  assert.deepEqual(
    result.success.chapters.map((chapter) => chapter.title),
    ["Opening", "A Longer Second Chapter Title"]
  );

  const stored = objects.get(
    `media/${keyOf(result.success, "us", "book.m4b")}`
  );
  assert.ok(stored);
  assert.equal(result.success.bytes, stored.length);
  assert.equal(stored.toString("latin1", 8, 12), "M4B ");
  assert.deepEqual(
    stored.subarray(12),
    plain.subarray(12),
    "the audio is the book's own, not encoded again"
  );
  assert.ok(objects.has(`media/${keyOf(result.success, "us", "copy.json")}`));

  const asked = sent.find((each) => each.path.endsWith("/licenserequest"));
  // The licence's answer holds the voucher: it went through the door no observer sees.
  assert.equal(asked?.secret, true);
  assert.equal(asked?.method, "POST");
  // It changes nothing at Audible, so without an answer nobody is told to look for a change.
  assert.deepEqual(readingPosts, [asked?.path]);
  const body = asked?.body;
  assert.ok(
    typeof body === "object" && body !== null && "consumption_type" in body
  );
  assert.equal(body.consumption_type, "Download");
});

test("a copy already in storage comes back without asking Audible again", async () => {
  const { run, sent } = worker(audible());
  const result = await run(call(downloadBook, { asin: ASIN }));
  assert.ok(result._tag === "Success" && result.success.status === "done");
  assert.equal(sent.length, 0);
});

test("a copy whose audio was deleted since is made again, not answered from its description", async () => {
  const audio = storedKey("us", "book.m4b");
  assert.ok(audio !== undefined);
  objects.delete(audio);
  const { run, sent } = worker(audible());
  const result = await run(
    call(downloadBook, { asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(result._tag === "Success" && result.success.status === "done");
  assert.ok(sent.some((each) => each.path.endsWith("/licenserequest")));
  assert.ok(objects.has(audio));
});

test("a licence Audible denies fails with not_licensed, its known reason codes and none of its words", async () => {
  objects.clear();
  const { run } = worker(
    audible(() =>
      licence({
        license_denial_reasons: [
          {
            message:
              "Your request was throttled, see https://help.example.com/throttle?id=42 for more.",
            rejectionReason: "CustomerThrottled",
          },
          { message: "Something new.", rejectionReason: "SomethingNew" },
        ],
        status_code: "Denied",
      })
    )
  );
  const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
  const failure = failedWith(result, "denied");
  assert.deepEqual(failure.denied, ["CustomerThrottled", "other"]);
  assert.doesNotMatch(
    JSON.stringify(failure),
    /throttled|https|help\.example|Something/u
  );
});

test("a failed copy is remembered: asking again answers the failure without asking Audible", async () => {
  const { run, sent } = worker(audible());
  const result = await run(call(downloadBook, { asin: ASIN }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof DownloadFailed
  );
  assert.equal(result.failure.reason, "not_licensed");
  assert.equal(sent.length, 0);
});

test("a Widevine-only title fails with not_licensed, saying why", async () => {
  objects.clear();
  const { run } = worker(audible(() => licence({ drm_type: "Widevine" })));
  const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof DownloadFailed
  );
  failedWith(result, "unopenableFormat");
});

test("without connect's device facts the copy fails with no_device and stores nothing", async () => {
  objects.clear();
  const { run } = worker(audible(), null);
  const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof DownloadFailed
  );
  failedWith(result, "deviceUnanswered");
  assert.equal(objects.size, 0);
});

test("connect refusing the device facts fails the copy with no_device and its reason", async () => {
  objects.clear();
  const { run } = worker(audible(), "not_owner");
  const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof DownloadFailed
  );
  failedWith(result, "deviceNotGiven");
  assert.doesNotMatch(result.failure.message, /Only the worker/u);
  assert.equal(objects.size, 0);
});

test("a book not in the library fails with not_owned", async () => {
  objects.clear();
  const { run } = worker((sent) =>
    sent.path.startsWith("/1.0/library/")
      ? { body: {}, status: 404 }
      : audible()(sent)
  );
  const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof DownloadFailed
  );
  failedWith(result, "notOwned");
});

/** A licence whose download address is given here. */
const at = (offline: string | null) =>
  audible(() =>
    licence({ content_metadata: { content_url: { offline_url: offline } } })
  );

const SIGNED = "sig=SIGNEDSECRET";

const cases: readonly {
  readonly name: string;
  readonly said: Said;
  readonly answer: ReturnType<typeof audible>;
  readonly options?: Parameters<typeof worker>[2];
  readonly publicOnly?: true;
}[] = [
  {
    answer: at(`::not an address?${SIGNED}`),
    name: "a malformed signed download address",
    said: "addressUnreadable",
  },
  {
    answer: at(`ftp://cdn.example.com/book.aaxc?${SIGNED}`),
    name: "a download address that is not HTTPS",
    said: "notHttps",
  },
  {
    answer: at(`https://127.0.0.1:1/book.aaxc?${SIGNED}`),
    name: "a download address on this machine",
    publicOnly: true,
    said: "notPublic",
  },
  {
    answer: at(`http://127.0.0.1:1/book.aaxc?${SIGNED}`),
    name: "a download server that does not answer",
    said: "noAnswer",
  },
  {
    answer: at(`${server.url}/cdn/missing.aaxc?${SIGNED}`),
    name: "a download server that refuses",
    said: "refused",
  },
  {
    answer: audible(),
    name: "a book over maxDownloadMb",
    options: { maxDownloadMb: 0 },
    said: "tooLarge",
  },
  { answer: at(null), name: "a licence without an address", said: "noAddress" },
  {
    answer: audible(() => licence({ license_response: "" })),
    name: "a licence without a voucher",
    said: "noVoucher",
  },
  {
    answer: audible(() => licence({ license_response: "AAAA" })),
    name: "a voucher that is not whole blocks",
    said: "voucherUnreadable",
  },
  {
    answer: audible(() =>
      licence({
        license_response: sealVoucher(
          { ...DEVICE, device_serial_number: "ANOTHER" },
          ASIN,
          KEY,
          IV
        ),
      })
    ),
    name: "a voucher sealed for another device",
    said: "wrongDevice",
  },
  {
    answer: at(`${server.url}/cover.jpg`),
    name: "a file that is not AAXC",
    said: "notAaxc",
  },
  {
    answer: audible(),
    name: "storage that cannot be reached",
    options: { storage: "http://127.0.0.1:1" },
    said: "notStored",
  },
];

for (const each of cases) {
  test(`${each.name} fails with its fixed sentence, naming no address`, async ({
    onTestFinished,
  }) => {
    objects.clear();
    if (each.publicOnly === true) {
      process.env.AUDIBLE_ALLOW_PRIVATE_CONTENT = "0";
      onTestFinished(() => {
        process.env.AUDIBLE_ALLOW_PRIVATE_CONTENT = "1";
      });
    }
    const { run } = worker(each.answer, DEVICE, each.options);
    const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
    const failure = failedWith(result, each.said);
    assert.doesNotMatch(
      JSON.stringify(failure),
      /SIGNEDSECRET|127\.0\.0\.1|example\.com/u
    );
  });
}

test("a copy that takes longer than the wait answers working, and the same call again joins it", async () => {
  objects.clear();
  const { run, sent } = worker(audible());
  // Both calls on one worker, as on an engine: the copy outlives the first call, not the worker.
  const both = await run(
    Effect.all([
      call(downloadBook, { asin: ASIN, fresh: true, wait_seconds: 0 }),
      call(downloadBook, { asin: ASIN, wait_seconds: 30 }),
    ])
  );
  assert.ok(
    both._tag === "Success",
    String(both._tag === "Failure" && both.failure)
  );
  const [first, second] = both.success;
  assert.equal(first.status, "working");
  assert.equal(second.status, "done");
  assert.equal(
    sent.filter((each) => each.path.endsWith("/licenserequest")).length,
    1,
    "one licence, one download"
  );
});

/** The licence requests a run sent, as `<account> <site>`. */
const licencesAsked = (sent: readonly Sent[]) =>
  sent.flatMap((each) =>
    each.path.endsWith("/licenserequest")
      ? [`${each.account ?? "unnamed"} ${each.site ?? "us-host"}`]
      : []
  );

test("the same book in two marketplaces makes two copies, and neither is served for the other", async () => {
  objects.clear();
  const { run, sent } = worker(audible());
  const de = await run(
    call(downloadBook, { asin: ASIN, marketplace: "de", wait_seconds: 30 })
  );
  assert.ok(de._tag === "Success" && de.success.status === "done");
  assert.equal(de.success.file.key, keyOf(de.success, "de", "book.m4b"));

  const us = await run(call(downloadBook, { asin: ASIN, wait_seconds: 30 }));
  assert.ok(us._tag === "Success" && us.success.status === "done");
  assert.equal(us.success.file.key, keyOf(us.success, "us", "book.m4b"));
  assert.equal(us.success.account_id, de.success.account_id);
  assert.deepEqual(
    licencesAsked(sent),
    ["work api.audible.de", "work api.audible.com"],
    "each marketplace asked for its own licence, as the default account by its name"
  );
  assert.ok(objects.has(`media/${keyOf(de.success, "de", "copy.json")}`));
  assert.ok(objects.has(`media/${keyOf(us.success, "us", "copy.json")}`));
});

test("the same book for two accounts makes two copies, and neither is served for the other", async () => {
  objects.clear();
  const { run, sent } = worker(audible());
  const home = await run(
    call(downloadBook, { account: "home", asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(home._tag === "Success" && home.success.status === "done");
  const office = await run(
    call(downloadBook, { account: "office", asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(office._tag === "Success" && office.success.status === "done");
  assert.notEqual(home.success.account_id, office.success.account_id);
  assert.equal(home.success.file.key, keyOf(home.success, "us", "book.m4b"));
  assert.equal(
    office.success.file.key,
    keyOf(office.success, "us", "book.m4b")
  );
  assert.deepEqual(licencesAsked(sent), [
    "home api.audible.com",
    "office api.audible.com",
  ]);

  // Each account asking again is served its own copy from storage.
  sent.length = 0;
  const again = await run(
    call(downloadBook, { account: "office", asin: ASIN })
  );
  assert.ok(again._tag === "Success" && again.success.status === "done");
  assert.equal(again.success.file.key, office.success.file.key);
  assert.equal(sent.length, 0);
});

test("a copy under way for one account is not joined by another", async () => {
  objects.clear();
  const { run, sent } = worker(audible());
  const both = await run(
    Effect.all(
      [
        call(downloadBook, {
          account: "home",
          asin: ASIN,
          fresh: true,
          wait_seconds: 0,
        }),
        call(downloadBook, { account: "office", asin: ASIN, wait_seconds: 30 }),
      ],
      { concurrency: "unbounded" }
    )
  );
  assert.ok(
    both._tag === "Success",
    String(both._tag === "Failure" && both.failure)
  );
  const [home, office] = both.success;
  assert.equal(home.status, "working");
  assert.ok(office.status === "done");
  assert.equal(office.file.key, keyOf(office, "us", "book.m4b"));
  assert.deepEqual(licencesAsked(sent).toSorted(), [
    "home api.audible.com",
    "office api.audible.com",
  ]);
});

test("a copy in the layout from before accounts and marketplaces were in the key is not reused", async () => {
  objects.clear();
  const old = {
    asin: ASIN,
    authors: [],
    bytes: 1,
    chapters: [],
    content_type: "audio/mp4",
    file: { bucket: "media", key: `audible/${ASIN}/book.m4b` },
    narrators: [],
    runtime_ms: 1,
    title: "Someone's copy",
  };
  objects.set(
    `media/audible/${ASIN}/copy.json`,
    Buffer.from(JSON.stringify(old))
  );
  objects.set(`media/audible/${ASIN}/book.m4b`, Buffer.from("old audio"));
  const { run, sent } = worker(audible());
  const result = await run(
    call(downloadBook, { asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(result._tag === "Success" && result.success.status === "done");
  assert.equal(
    result.success.file.key,
    keyOf(result.success, "us", "book.m4b")
  );
  assert.equal(licencesAsked(sent).length, 1, "copied again under its own key");
  assert.ok(
    objects.has(`media/audible/${ASIN}/book.m4b`),
    "the old file is left where it is"
  );
});

test("a copy in the layout keyed by the account's name is not reused", async () => {
  objects.clear();
  const old = {
    asin: ASIN,
    authors: [],
    bytes: 1,
    chapters: [],
    content_type: "audio/mp4",
    file: { bucket: "media", key: `audible/work/us/${ASIN}/book.m4b` },
    narrators: [],
    runtime_ms: 1,
    title: "Whoever was called work then",
  };
  objects.set(
    `media/audible/work/us/${ASIN}/copy.json`,
    Buffer.from(JSON.stringify(old))
  );
  objects.set(`media/audible/work/us/${ASIN}/book.m4b`, Buffer.from("old"));
  const { run, sent } = worker(audible());
  const result = await run(
    call(downloadBook, { asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(result._tag === "Success" && result.success.status === "done");
  assert.equal(
    result.success.file.key,
    keyOf(result.success, "us", "book.m4b")
  );
  assert.equal(licencesAsked(sent).length, 1, "copied again under the id");
  assert.equal(
    objects.get(`media/audible/work/us/${ASIN}/book.m4b`)?.toString(),
    "old",
    "the old file is left where it is"
  );
});

const ACCOUNT_ID = "6f1c2a7e-0b9d-4c3e-8a51-2d7f9e4b1c08";
const OTHER_ACCOUNT_ID = "c3e8b0d4-71a2-4f6e-9b05-8e2a1d7c4f93";

test("a renamed account is served the copy it made under its old name", async () => {
  objects.clear();
  const before = worker(audible(), DEVICE, {
    connect: { account: { account_id: ACCOUNT_ID } },
  });
  const made = await before.run(
    call(downloadBook, { account: "home", asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(made._tag === "Success" && made.success.status === "done");
  assert.equal(made.success.account_id, ACCOUNT_ID);

  const after = worker(audible(), DEVICE, {
    connect: { account: { account_id: ACCOUNT_ID } },
  });
  const again = await after.run(
    call(downloadBook, { account: "family", asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(again._tag === "Success" && again.success.status === "done");
  assert.equal(again.success.file.key, made.success.file.key);
  assert.equal(again.success.account, "family", "the name it has now");
  assert.equal(again.success.account_id, ACCOUNT_ID);
  assert.equal(after.sent.length, 0, "served from storage, Audible not asked");
});

test("a name given to another account is not served the copy of the account that had it", async () => {
  objects.clear();
  const first = worker(audible(), DEVICE, {
    connect: { account: { account_id: ACCOUNT_ID } },
  });
  const made = await first.run(
    call(downloadBook, { account: "home", asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(made._tag === "Success" && made.success.status === "done");

  const other = worker(audible(), DEVICE, {
    connect: { account: { account_id: OTHER_ACCOUNT_ID } },
  });
  const theirs = await other.run(
    call(downloadBook, { account: "home", asin: ASIN, wait_seconds: 30 })
  );
  assert.ok(theirs._tag === "Success" && theirs.success.status === "done");
  assert.notEqual(theirs.success.file.key, made.success.file.key);
  assert.equal(licencesAsked(other.sent).length, 1, "copied for its own id");
});

const decodeAccount = Schema.decodeUnknownSync(AccountWithId);

test("an account connect gives no id for is not copied", async () => {
  objects.clear();
  // A connect from before ids answers the account without one.
  const { run, sent } = worker(audible(), DEVICE, {
    connect: {
      intercept: (each, proceed) =>
        each.functionId === "connect::accounts::get"
          ? proceed.pipe(
              Effect.map(decodeAccount),
              Effect.map(({ account_id: _left, ...rest }) => rest)
            )
          : proceed,
    },
  });
  const result = await run(call(downloadBook, { asin: ASIN, fresh: true }));
  failedWith(result, "noAccountId");
  assert.equal(sent.length, 0);
});

/** A path's permission bits, in octal. */
const permissions = async (path: string) => {
  const { mode } = await stat(path);
  return mode.toString(8).slice(-3);
};

// Windows keeps no POSIX modes to assert.
test.skipIf(process.platform === "win32")(
  "the folder a copy passes through is the worker's alone (0700), and every file in it (0600)",
  async ({ onTestFinished }) => {
    objects.clear();
    const root = await mkdtemp(nodePath.join(tmpdir(), "audible-modes-"));
    const before = process.env.TMPDIR;
    process.env.TMPDIR = root;
    // What is on disk each time a file reaches storage, while the copy's folder still exists:
    // each entry's permission bits, in octal.
    const seen = new Map<string, string>();
    const look = async () => {
      const folders = await readdir(root);
      const files = await Promise.all(
        folders.map(async (folderName) => {
          const inside = nodePath.join(root, folderName);
          seen.set(folderName, await permissions(inside));
          const names = await readdir(inside);
          return names.map((file) => nodePath.join(inside, file));
        })
      );
      await Promise.all(
        files.flat().map(async (file) => {
          seen.set(nodePath.basename(file), await permissions(file));
        })
      );
    };
    const watched = await loopback({}, objects, look);
    onTestFinished(async () => {
      if (before === undefined) {
        delete process.env.TMPDIR;
      } else {
        process.env.TMPDIR = before;
      }
      await watched.close();
      await rm(root, { force: true, recursive: true });
    });

    const { run } = worker(audible(), DEVICE, { storage: watched.url });
    const result = await run(
      call(downloadBook, { asin: ASIN, fresh: true, wait_seconds: 30 })
    );
    assert.ok(
      result._tag === "Success" && result.success.status === "done",
      String(result._tag === "Failure" && result.failure)
    );
    const folders = [...seen].filter(([name]) => name.startsWith("audible-"));
    assert.equal(folders.length, 1, "one folder for the copy");
    assert.equal(folders[0]?.[1], "700");
    assert.equal(seen.get("book"), "600");
    assert.equal(seen.get("cover.jpg"), "600");
  }
);

// After every test: Vitest runs top-level code while it collects the tests, before any runs.
afterAll(async () => {
  await server.close();
  await rm(folder, { force: true, recursive: true });
});
