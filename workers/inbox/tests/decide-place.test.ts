import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer, request } from "node:http";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Effect, Exit, Predicate, Scope } from "effect";
import { onTestFinished, test } from "vitest";

import * as contracts from "../src/contracts.ts";
import { addressOf, pagePlace } from "../src/decide/place.ts";
import { publicLine } from "../src/decide/signature.ts";
import { isKept, knownIn, listen } from "../src/decide/socket.ts";
import { opens } from "./opens.ts";
import { inUserNamespace } from "./user-namespace.ts";

const keyFile = (type: "ed25519" | "x25519") => {
  const folder = mkdtempSync(path.join(tmpdir(), "inbox-key-"));
  onTestFinished(() => {
    rmSync(folder, { force: true, recursive: true });
  });
  const { privateKey } =
    type === "ed25519"
      ? generateKeyPairSync("ed25519")
      : generateKeyPairSync("x25519");
  const file = path.join(folder, "key");
  writeFileSync(file, privateKey.export({ format: "pem", type: "pkcs8" }));
  return file;
};

test("the page is off until the environment names a login, and a wrong value stops the start", async () => {
  const good = {
    INBOX_DECIDE_DEVICES: "192.0.2.7, 2001:DB8:0::7",
    INBOX_DECIDE_KEY_FILE: keyFile("ed25519"),
    INBOX_DECIDE_LOGIN: "Person@Example",
    INBOX_DECIDE_SOCKET: "folder/page.sock",
    INBOX_DECIDE_URL: "https://page.example.org:8765",
  };
  assert.equal(await Effect.runPromise(pagePlace({})), undefined);
  const place = await Effect.runPromise(pagePlace(good));
  assert.ok(place !== undefined);
  assert.equal(place.login, "person@example");
  assert.equal(place.socket, path.resolve("folder/page.sock"));
  assert.deepEqual([...place.devices], ["192.0.2.7", "2001:db8::7"]);
  assert.ok(publicLine(place.key).startsWith("ssh-ed25519 AAAA"));
  const wrong = [
    { INBOX_DECIDE_DEVICES: "" },
    { INBOX_DECIDE_DEVICES: "192.0.2.7, phone" },
    { INBOX_DECIDE_DEVICES: "192.0.2.0/24" },
    { INBOX_DECIDE_LOGIN: "one@example, two@example" },
    { INBOX_DECIDE_LOGIN: "*@example" },
    { INBOX_DECIDE_SOCKET: "" },
    { INBOX_DECIDE_SOCKET: "folder/" },
    { INBOX_DECIDE_URL: "http://page.example.org:8765" },
    { INBOX_DECIDE_URL: "https://page.example.org:8765/path" },
    { INBOX_DECIDE_KEY_FILE: "/no/such/file" },
    { INBOX_DECIDE_KEY_FILE: keyFile("x25519") },
  ];
  const failures = await Promise.all(
    wrong.map(
      async (change) =>
        await Effect.runPromise(Effect.flip(pagePlace({ ...good, ...change })))
    )
  );
  for (const failure of failures) {
    assert.equal(failure.reason, "misconfigured");
  }
});

test("the page listens only where nobody else can reach its socket", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "inbox-"));
  onTestFinished(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const socket = path.join(root, "own", "page.sock");
  assert.equal(await opens(socket), 0o700);
  for (const mode of [0o710, 0o701, 0o755]) {
    chmodSync(path.join(root, "own"), mode);
    // oxlint-disable-next-line no-await-in-loop -- one folder, in one mode after the other.
    assert.equal(await opens(socket), "misconfigured", mode.toString(8));
  }
  chmodSync(path.join(root, "own"), 0o700);
  symlinkSync(path.join(root, "own"), path.join(root, "link"));
  assert.equal(
    await opens(path.join(root, "link", "page.sock")),
    "misconfigured"
  );
  // Whoever may write above it could swap the folder, unless each may only move their own.
  const shared = path.join(root, "shared");
  mkdirSync(shared);
  for (const [mode, seen] of [
    [0o777, "misconfigured"],
    [0o1777, 0o700],
  ] as const) {
    chmodSync(shared, mode);
    // oxlint-disable-next-line no-await-in-loop -- one folder, in one mode after the other.
    assert.equal(await opens(path.join(shared, "own", "page.sock")), seen);
  }
  // Nor may they turn a link on the way: every folder a link lies in counts, whatever it leads to.
  const kept = path.join(root, "kept");
  mkdirSync(kept);
  symlinkSync(kept, path.join(shared, "turned"));
  symlinkSync(path.join("shared", "turned"), path.join(root, "by-shared"));
  symlinkSync("shared/../kept", path.join(root, "direct"));
  symlinkSync("round", path.join(root, "round"));
  chmodSync(shared, 0o777);
  for (const [way, seen] of [
    ["by-shared", "misconfigured"],
    ["direct", "misconfigured"],
    ["round", "bind"],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one way after the other.
    assert.equal(await opens(path.join(root, way, "own", "page.sock")), seen);
  }
  chmodSync(shared, 0o755);
  assert.equal(
    await opens(path.join(root, "by-shared", "own", "page.sock")),
    0o700
  );
  assert.equal(
    await opens(path.join(root, "direct", "own", "page.sock")),
    0o700
  );
  const long = path.join(root, "x".repeat(90), "page.sock");
  assert.equal(await opens(long), "misconfigured");
  mkdirSync(path.join(root, "file"), { mode: 0o700 });
  writeFileSync(path.join(root, "file", "page.sock"), "kept");
  assert.equal(
    await opens(path.join(root, "file", "page.sock")),
    "misconfigured"
  );
  assert.ok(statSync(path.join(root, "file", "page.sock")).isFile());
});

const own = process.getuid?.() ?? 0;
/** What the kernel shows for a user the namespace has no number for. */
const NOBODY = 65_534;
const onlyOwn = knownIn(`${own} ${own} 1\n`);
const everyone = knownIn("0 0 4294967295\n");

/** Folders by path, each with its owner and mode. */
const folders =
  (found: Readonly<Record<string, readonly [uid: number, mode: number]>>) =>
  (at: string) => {
    const [uid, mode] = found[at] ?? assert.fail(at);
    return { isSymbolicLink: () => false, mode, uid };
  };

test.runIf(own !== 0)(
  "where root has no number, only the folders above this user's own may be somebody's without one",
  () => {
    const above = { "/": [NOBODY, 0o555], "/srv": [NOBODY, 0o755] } as const;
    const mine = { ...above, "/srv/me": [own, 0o700] } as const;
    assert.equal(isKept("/srv/me", onlyOwn, folders(mine)), true);
    // The same number where root has one of its own is another user's.
    assert.equal(isKept("/srv/me", everyone, folders(mine)), false);
    assert.equal(
      isKept(
        "/srv/me/theirs",
        onlyOwn,
        folders({ ...mine, "/srv/me/theirs": [NOBODY, 0o755] })
      ),
      false
    );
    assert.equal(
      isKept("/srv/me", onlyOwn, folders({ ...mine, "/srv": [NOBODY, 0o777] })),
      false
    );
    // In a folder anyone may put something in, root's cannot be told from theirs.
    const shared = { ...above, "/tmp": [NOBODY, 0o1777] } as const;
    assert.equal(
      isKept(
        "/tmp/me",
        onlyOwn,
        folders({ ...shared, "/tmp/me": [own, 0o700] })
      ),
      true
    );
    assert.equal(
      isKept(
        "/tmp/theirs",
        onlyOwn,
        folders({ ...shared, "/tmp/theirs": [NOBODY, 0o755] })
      ),
      false
    );
    // Somebody the namespace does know is not root.
    const stranger = own + 1;
    assert.equal(
      isKept(
        "/srv/me",
        knownIn(`${own} ${own} 2\n`),
        folders({ ...mine, "/srv": [stranger, 0o755] })
      ),
      false
    );
    // This user without a number is anybody.
    assert.equal(isKept("/srv", knownIn(""), folders(above)), false);
  }
);

test("a user is known by the first column of the map, on any of its lines", () => {
  const isKnown = knownIn(
    "         0     100000       1000\n      2000       5000          2\n"
  );
  assert.deepEqual(
    [0, 999, 1000, 1999, 2000, 2001, 2002, 5000, 100_000].map(isKnown),
    [true, true, false, false, true, true, false, false, false]
  );
});

test.runIf(own !== 0)("a link on the way is held as a folder is", () => {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "inbox-")));
  onTestFinished(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const kept = path.join(root, "kept");
  mkdirSync(kept);
  symlinkSync("kept", path.join(root, "near"));
  symlinkSync("kept", path.join(root, "planted"));
  symlinkSync(kept, path.join(root, "back"));
  /** The real tree, its owners as told: `above` for what is above this test's folder. */
  const owned = (above: number, planted: number) => (at: string) => {
    const found = lstatSync(at);
    if (at === path.join(root, "planted")) {
      found.uid = planted;
    } else {
      found.uid = at.startsWith(root) ? own : above;
    }
    return found;
  };
  const ways = ["kept", "near", "planted", "back"].map((way) =>
    path.join(root, way)
  );
  assert.deepEqual(
    ways.map((way) => isKept(way, everyone, owned(0, own + 1))),
    [true, true, false, true]
  );
  // From "/" again there is nobody outside who looks where it leads.
  assert.deepEqual(
    ways.map((way) => isKept(way, onlyOwn, owned(NOBODY, NOBODY))),
    [true, true, false, false]
  );
});

test.runIf(process.platform === "linux" && own !== 0)(
  "the page opens in a user namespace that knows only its own user",
  () => {
    const root = mkdtempSync(path.join(tmpdir(), "inbox-"));
    onTestFinished(() => {
      rmSync(root, { force: true, recursive: true });
    });
    mkdirSync(path.join(root, "kept"));
    symlinkSync("kept", path.join(root, "way"));
    symlinkSync(path.join(root, "kept"), path.join(root, "back"));
    mkdirSync(path.join(root, "open"));
    chmodSync(path.join(root, "open"), 0o777);
    const sockets = ["own", "way/own", "open/own", "back/own"].map((folder) =>
      path.join(root, folder, "page.sock")
    );
    assert.deepEqual(inUserNamespace(own, sockets), [
      0o700,
      0o700,
      "misconfigured",
      "misconfigured",
    ]);
    // Its user is number 0 here, so the owner of "/" is not.
    assert.deepEqual(inUserNamespace(0, sockets.slice(0, 1)), [
      "misconfigured",
    ]);
  }
);

test("a page takes over the socket of one that crashed or still runs, and keeps it when that one stops", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "inbox-"));
  onTestFinished(() => {
    rmSync(root, { force: true, recursive: true });
  });
  const socket = path.join(root, "page.sock");
  // What a crash leaves: a socket nobody listens on.
  const crashed = createServer();
  crashed.listen(path.join(root, "bound"));
  await once(crashed, "listening");
  renameSync(path.join(root, "bound"), socket);
  crashed.close();
  const start = async (answer: string) => {
    const scope = Effect.runSync(Scope.make());
    const server = createServer((_request, response) => {
      response.end(answer);
    });
    await Effect.runPromise(listen(server, socket).pipe(Scope.provide(scope)));
    return async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
    };
  };
  const ask = async () => {
    const answered = Promise.withResolvers<IncomingMessage>();
    request({ agent: false, socketPath: socket }, answered.resolve).end();
    return await text(await answered.promise);
  };
  const stopOld = await start("old");
  assert.equal(await ask(), "old");
  const stopNew = await start("new");
  await stopOld();
  assert.equal(await ask(), "new");
  await stopNew();
  assert.deepEqual(readdirSync(root), []);
});

test("an address is compared in one spelling", () => {
  assert.equal(addressOf("2001:0DB8::0007"), "2001:db8::7");
  assert.equal(addressOf("192.0.2.7"), "192.0.2.7");
  for (const other of ["", "192.0.2.7, 192.0.2.8", "fe80::1%en0", "phone"]) {
    assert.equal(addressOf(other), undefined, other);
  }
});

test("no function of this worker decides a held call", () => {
  const ids = Object.values(contracts).flatMap((each) =>
    Predicate.hasProperty(each, "id") ? [each.id] : []
  );
  assert.deepEqual(ids.toSorted(), [
    "inbox::answer",
    "inbox::get",
    "inbox::list",
    "inbox::on-raised",
    "inbox::on-settled",
    "inbox::raise",
    "inbox::refresh",
    "inbox::take",
  ]);
});
