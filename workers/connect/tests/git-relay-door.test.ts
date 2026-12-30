// A relay's door: who may come in, with which requests, what the Git host gets to see of them, and
// what of its answer goes on. The host is a server of this machine, Git is the installed one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, test } from "vitest";

import { proofOf } from "../src/git-relay/door.ts";
import {
  ASK_KIND,
  asks,
  BASIC,
  doorTo,
  fixture,
  gitHost,
  HASH,
  hostOf,
  openTo,
  PACK_KIND,
  REFS_KIND,
  SECRET,
  TOKEN,
} from "./git-host.ts";
import type { Answering, Came } from "./git-host.ts";

const posted = { method: "POST", path: fixture.pack } as const;
const asked = [SECRET, ["content-type", ASK_KIND]] as const;

/** Whether an answer came to its end; none that broke off, or never began, did. */
const isWhole = async (asking: Promise<Came>) => {
  try {
    const { whole } = await asking;
    return whole;
  } catch {
    return false;
  }
};

/** Answers in these pieces, each on its way before the next. */
const pieces = (...texts: readonly string[]): Answering =>
  async function answering(_request, response) {
    response.writeHead(200, { "content-type": REFS_KIND });
    for (const text of texts) {
      response.write(text);
      // oxlint-disable-next-line no-await-in-loop, promise/avoid-new -- each piece on its own
      await new Promise((resolve) => {
        setTimeout(resolve, 20);
      });
    }
    response.end();
  };

test("it proves itself as iii's github worker does, to somebody without the secret", async () => {
  assert.equal(proofOf(HASH, fixture.host, fixture.number), fixture.proof);
  const { reach, seen } = await gitHost();
  const { port } = await doorTo({ reach });
  const proof = await asks(port, {
    headers: [],
    path: `${fixture.proof_path}${fixture.number}`,
  });
  assert.equal(
    proof.text,
    proofOf(HASH, `127.0.0.1:${port}`, fixture.number),
    "for its own address, which a relay elsewhere can't give"
  );
  const odd = await asks(port, {
    headers: [],
    path: `${fixture.proof_path}${"A".repeat(64)}`,
  });
  assert.equal(odd.status, 400);
  assert.equal(seen.length, 0);
});

test("nobody comes in without the secret, by another name, or from a web page", async () => {
  const { reach, seen } = await gitHost();
  let logins = 0;
  const { port, said } = await doorTo({
    login: async () => {
      logins += 1;
      await Promise.resolve(undefined);
    },
    reach,
  });
  const [name, secret] = SECRET;
  const strangers = [
    { headers: [] },
    { headers: [[name, `${secret}0`]] },
    { headers: [[name, ""]] },
    { headers: [SECRET, SECRET] },
    { headers: [SECRET], host: `localhost:${port}` },
    { headers: [SECRET], host: "127.0.0.1" },
    { headers: [SECRET, ["host", `127.0.0.1:${port}`]] },
    { headers: [SECRET, ["origin", "null"]] },
    {
      headers: [
        SECRET,
        ...Array.from({ length: 40 }, (_, at) => [`x-${at}`, "1"] as const),
      ],
    },
  ] as const;
  for (const stranger of strangers) {
    // One at a time: the door takes four connections at once.
    // oxlint-disable-next-line no-await-in-loop
    const came = await asks(port, stranger);
    assert.ok([400, 403].includes(came.status), JSON.stringify(stranger));
    assert.ok(!came.text.includes(TOKEN));
  }
  assert.equal(seen.length, 0, "the host saw none of them");
  assert.equal(logins, 0, "nobody asked for the login");
  assert.deepEqual(said, [{ _tag: "turned_away" }], "said once");
});

test("only the two requests of a fetch go through, letter by letter", async () => {
  const { reach, seen } = await gitHost();
  const { port } = await doorTo({ reach });
  const others = [
    { path: "/repository/info/refs?service=git-receive-pack" },
    { path: "/repository/info/refs" },
    { path: `${fixture.refs}&x=1` },
    { path: "/repository/../repository/info/refs?service=git-upload-pack" },
    { path: "//repository/info/refs?service=git-upload-pack" },
    { path: "/repository/HEAD" },
    { path: "/repository/info/lfs/objects/batch", method: "POST" },
    { path: "/repository/git-receive-pack", method: "POST" },
    { path: fixture.pack },
    { path: fixture.refs, method: "POST" },
    { path: fixture.refs, method: "HEAD" },
    { path: fixture.pack, method: "PUT" },
  ];
  for (const other of others) {
    // oxlint-disable-next-line no-await-in-loop -- the door takes four connections at once
    const came = await asks(port, { ...other, headers: asked });
    assert.equal(came.status, 404, JSON.stringify(other));
  }
  const wrong = [
    { headers: [SECRET, ["git-protocol", "version=3"]] },
    { headers: [SECRET], body: "x" },
    { ...posted, headers: [SECRET], body: "x" },
    { ...posted, headers: [...asked, ["content-encoding", "br"]], body: "x" },
  ] as const;
  for (const other of wrong) {
    // oxlint-disable-next-line no-await-in-loop -- the door takes four connections at once
    const came = await asks(port, other);
    assert.equal(came.status, 400, JSON.stringify(other));
  }
  const much = await asks(port, {
    ...posted,
    headers: [...asked, ["content-length", String(33 * 1024 * 1024)]],
  }).catch(() => ({ status: 413 }));
  assert.equal(much.status, 413);
  assert.equal(seen.length, 0);
});

test("the host gets the account's login, and nothing else of what came in", async () => {
  const { asked: addresses, host, reach, seen } = await gitHost();
  const { port } = await doorTo({ reach });
  const refs = await asks(port, {
    headers: [
      SECRET,
      ["git-protocol", "version=2"],
      ["authorization", "Basic c29tZWJvZHk6ZWxzZQ=="],
      ["cookie", "a=b"],
      ["user-agent", "somebody"],
      ["x-forwarded-for", "elsewhere"],
    ],
  });
  assert.equal(refs.text, "refs");
  assert.equal(refs.headers["content-type"], REFS_KIND);
  host.answer = (_request, response) => {
    response.writeHead(200, {
      "content-type": PACK_KIND,
      "set-cookie": "session=1",
      "x-request-id": "r-1",
    });
    response.end("pack");
  };
  const pack = await asks(port, { ...posted, body: "want", headers: asked });
  assert.equal(pack.text, "pack");
  assert.deepEqual(
    Object.keys(pack.headers)
      .filter((name) => !["date", "transfer-encoding"].includes(name))
      .toSorted(),
    ["cache-control", "connection", "content-type"],
    "of the host's headers none goes on"
  );
  assert.deepEqual(addresses, [
    "https://gitlab.example.com/team/engine.git/info/refs?service=git-upload-pack",
    "https://gitlab.example.com/team/engine.git/git-upload-pack",
  ]);
  const [first, second] = seen;
  assert.ok(first !== undefined && second !== undefined);
  for (const { headers } of [first, second]) {
    const text = headers.join("\n");
    assert.ok(text.includes(`Basic ${BASIC}`));
    for (const none of [
      fixture.secret,
      "c29tZW",
      "a=b",
      "somebody",
      "elsewhere",
    ]) {
      assert.ok(!text.includes(none), none);
    }
  }
  assert.ok(first.headers.join("\n").includes("version=2"));
  assert.equal(second.body, "want");
});

test("what the host refuses is said without a way for Git to ask the person's own helpers", async () => {
  const { host, reach } = await gitHost();
  const { port } = await doorTo({ reach });
  const told = [
    [401, 403],
    [403, 403],
    [404, 404],
    [410, 404],
    [429, 429],
    [301, 502],
    [302, 502],
    [500, 502],
  ] as const;
  for (const [status, expected] of told) {
    host.answer = (_request, response) => {
      response.writeHead(status, {
        location: "https://elsewhere.example.com/x.git",
        "www-authenticate": 'Basic realm="GitLab"',
      });
      response.end("the host's own words");
    };
    // oxlint-disable-next-line no-await-in-loop -- each with an answer of its own
    const came = await asks(port);
    assert.equal(came.status, expected, String(status));
    assert.equal(came.headers["www-authenticate"], undefined);
    assert.equal(came.headers.location, undefined);
    assert.ok(!came.text.includes("own words"));
  }
  for (const headers of [
    { "content-type": "text/html" },
    { "content-type": REFS_KIND, "content-encoding": "gzip" },
  ]) {
    host.answer = (_request, response) => {
      response.writeHead(200, headers);
      response.end("a page to sign in at");
    };
    // oxlint-disable-next-line no-await-in-loop -- each with an answer of its own
    const came = await asks(port);
    assert.equal(came.status, 502);
  }
});

test("a redirect is never followed: the login goes to the one repository, or nowhere", async () => {
  const elsewhere = await gitHost();
  const { asked: addresses, host, reach, seen } = await gitHost();
  // Whatever address a relay would go to is told apart by its name.
  const { port } = await doorTo({
    reach: (address, options) =>
      address.host === "gitlab.example.com"
        ? reach(address, options)
        : elsewhere.reach(address, options),
  });
  const asking = [
    { headers: [SECRET] },
    { ...posted, body: "want", headers: asked },
  ] as const;
  const leading = [
    "https://elsewhere.example.com/team/engine.git/info/refs",
    "//elsewhere.example.com/team/engine.git",
    // On the same host too: the repository is the one that was opened.
    "/team/other.git/info/refs?service=git-upload-pack",
  ];
  let expected = 0;
  for (const status of [301, 302, 303, 307, 308]) {
    for (const location of leading) {
      host.answer = (_request, response) => {
        response.writeHead(status, { location });
        response.end();
      };
      for (const ask of asking) {
        // oxlint-disable-next-line no-await-in-loop -- each with an answer of its own
        const came = await asks(port, ask);
        expected += 1;
        const what = `${status} ${location}`;
        assert.equal(came.status, 502, what);
        assert.equal(came.headers.location, undefined, what);
        assert.ok(!came.text.includes("elsewhere"), what);
        assert.equal(seen.length, expected, `${what}: asked once`);
      }
    }
  }
  assert.deepEqual(elsewhere.seen, []);
  assert.deepEqual(
    [...new Set(addresses)],
    [
      "https://gitlab.example.com/team/engine.git/info/refs?service=git-upload-pack",
      "https://gitlab.example.com/team/engine.git/git-upload-pack",
    ]
  );
});

test("an answer with the login in it ends there, wherever its pieces are cut", async () => {
  const { host, reach } = await gitHost();
  const { port, said } = await doorTo({ reach });
  for (const [at, form] of [TOKEN, BASIC].entries()) {
    host.answer = pieces("before ", form.slice(0, 9), form.slice(9), " after");
    // oxlint-disable-next-line no-await-in-loop -- each with an answer of its own
    const came = await asks(port);
    assert.equal(came.text, "before ", form);
    assert.ok(!came.whole, "Git takes it for broken off");
    assert.equal(
      said.filter(({ _tag }) => _tag === "login_in_answer").length,
      at + 1
    );
  }
  // The start of one that goes on otherwise is only held back.
  host.answer = pieces("a ", TOKEN.slice(0, 9), "-another ", "glpat");
  const other = await asks(port);
  assert.equal(other.text, `a ${TOKEN.slice(0, 9)}-another glpat`);
  assert.ok(other.whole);
  host.answer = (_request, response) => {
    response.writeHead(200, { "content-type": REFS_KIND, "x-echo": TOKEN });
    response.end("refs");
  };
  const echoed = await asks(port);
  assert.equal(echoed.status, 502);
});

test("a host that breaks off in the middle, or isn't there, ends one answer and no more", async () => {
  const { host, reach } = await gitHost((_request, response) => {
    response.writeHead(200, { "content-type": REFS_KIND });
    response.write("half", () => {
      response.destroy();
    });
  });
  const { port, said } = await doorTo({ reach });
  const half = await asks(port);
  assert.equal(half.text, "half");
  assert.ok(!half.whole);
  host.answer = (request) => {
    request.socket.destroy();
  };
  const gone = await asks(port);
  assert.equal(gone.status, 502);
  assert.ok(said.some(({ _tag }) => _tag === "not_reached"));
  host.answer = (_request, response) => {
    response.writeHead(200, { "content-type": REFS_KIND });
    response.end("refs");
  };
  const next = await asks(port);
  assert.equal(next.text, "refs", "the next one is as before");
});

test("a host that never answers, or never goes on, is left after the silence", async () => {
  for (const begins of [false, true]) {
    // oxlint-disable-next-line no-await-in-loop -- a host and a door of its own each
    const { reach } = await gitHost((_request, response) => {
      if (begins) {
        response.writeHead(200, { "content-type": REFS_KIND });
        response.write("begun");
      }
    });
    // oxlint-disable-next-line no-await-in-loop
    const { ended, port } = await doorTo({ reach, silenceMs: 300 });
    const waiting = isWhole(asks(port));
    // oxlint-disable-next-line no-await-in-loop
    assert.equal(await ended, "silence");
    // oxlint-disable-next-line no-await-in-loop
    assert.equal(await waiting, false);
    // oxlint-disable-next-line no-await-in-loop
    await assert.rejects(asks(port), "nothing listens any more");
  }
});

test("closing it ends what is under way, though the host goes on for ever", async () => {
  const { host, reach } = await gitHost();
  const { promise: begun, resolve: begins } = Promise.withResolvers<boolean>();
  const { promise: left, resolve: leaves } = Promise.withResolvers<boolean>();
  host.answer = (_request, response) => {
    response.writeHead(200, { "content-type": REFS_KIND });
    const more = setInterval(() => {
      response.write("more", () => {
        begins(true);
      });
    }, 5);
    response.on("close", () => {
      clearInterval(more);
      leaves(true);
    });
  };
  const { close, port } = await doorTo({ reach });
  const waiting = isWhole(asks(port));
  await begun;
  await close("closed");
  assert.equal(await waiting, false);
  await assert.rejects(asks(port));
  await close("closed");
  assert.ok(await left, "the host is not asked any longer");
});

test("without a login nothing is sent", async () => {
  const { reach, seen } = await gitHost();
  const gone = await doorTo({
    login: async () => {
      await Promise.resolve(undefined);
    },
    reach,
  });
  const refused = await asks(gone.port);
  assert.equal(refused.status, 403);
  const failing = await doorTo({
    login: async () => await Promise.reject(new Error("the store is away")),
    reach,
  });
  await assert.rejects(asks(failing.port));
  await assert.rejects(asks(failing.port), "and the door still stands");
  assert.equal(seen.length, 0);
});

/** What a Git host does with the two requests, done by Git itself. */
const serving =
  (folder: string): Answering =>
  (request, response) => {
    const isRefs = request.method === "GET";
    response.writeHead(200, {
      "content-type": isRefs ? REFS_KIND : PACK_KIND,
    });
    if (isRefs) {
      response.write("001e# service=git-upload-pack\n0000");
    }
    const git = spawn(
      "git",
      [
        "upload-pack",
        "--stateless-rpc",
        ...(isRefs ? ["--advertise-refs"] : []),
        folder,
      ],
      {
        env: {
          ...process.env,
          GIT_PROTOCOL: String(request.headers["git-protocol"] ?? ""),
        },
        stdio: ["pipe", "pipe", "ignore"],
      }
    );
    request.pipe(git.stdin);
    git.stdout.pipe(response);
  };

/** What a clone through a relay left behind, made once: Git starts slowly on a busy machine. */
const made = { config: "", head: "", origin: "" };

beforeAll(async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "git-relay-"));
  const at = (name: string) => path.join(folder, name);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_SYSTEM: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
  const git = async (...rest: readonly string[]) => {
    const child = spawn("git", rest, {
      env,
      stdio: ["ignore", "pipe", "inherit"],
    });
    const said: string[] = [];
    child.stdout.setEncoding("utf-8").on("data", (text: string) => {
      said.push(text);
    });
    await once(child, "close");
    assert.equal(child.exitCode, 0, rest[0]);
    return said.join("");
  };
  try {
    await git("init", "--quiet", "--initial-branch=main", at("origin"));
    // Larger than one piece, and nothing Git could make small.
    const text = randomBytes(300_000).toString("base64");
    writeFileSync(at("origin/readme.md"), text);
    await git("-C", at("origin"), "add", ".");
    await git(
      "-C",
      at("origin"),
      "-c",
      "user.name=Ada",
      "-c",
      "user.email=ada@example.com",
      "commit",
      "--quiet",
      "--message=first"
    );
    const { reach, stop } = await hostOf(serving(at("origin")));
    const door = await openTo({ reach });
    await git(
      "-c",
      `http.extraHeader=${SECRET.join(": ")}`,
      "clone",
      "--quiet",
      `http://127.0.0.1:${door.port}${fixture.repository}`,
      at("clone")
    );
    await door.close("closed");
    stop();
    made.head = await git("-C", at("clone"), "rev-parse", "HEAD");
    made.origin = await git("-C", at("origin"), "rev-parse", "HEAD");
    made.config = await git("-C", at("clone"), "config", "--list", "--local");
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}, 30_000);

test("Git clones through it, and nothing of the login or the relay stays in the clone", () => {
  assert.match(made.head, /^[0-9a-f]{40}\n$/u);
  assert.equal(made.head, made.origin);
  assert.ok(made.config.includes("remote.origin.url"));
  assert.ok(!made.config.includes(fixture.secret));
  assert.ok(!made.config.includes(TOKEN));
});
