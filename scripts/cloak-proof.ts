// The way of a licence key somebody kept, with a made-up one: iii's secrets worker holds it, connect
// takes it over, cloakbrowser hands it to iii's browser, and the browser starts a program that writes
// down which key and device it was given. Then: where does the key show up? On this checkout's scratch
// engine alone. Without BROWSER_BIN (iii's browser) and REAL_CHROME it ends before the browser.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import {
  createHash,
  generateKeyPairSync,
  randomBytes,
  sign,
} from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import * as Schema from "effect/Schema";
import { registerWorker } from "iii-sdk";

import { drawnFrom } from "./cloak-proof-page.ts";
import { exitUnlessScratch } from "./scratch-engine.ts";

const root = path.resolve(import.meta.dirname, "..");
process.loadEnvFile(path.join(root, ".env"));
exitUnlessScratch();
const url = process.env.III_URL ?? "";
const out = path.join(root, ".iii/cloak-proof");
rmSync(out, { force: true, recursive: true });
mkdirSync(path.join(out, "build"), { recursive: true });
const browserBin = process.env.BROWSER_BIN ?? "";
const chrome = process.env.REAL_CHROME ?? "/bin/false";

const KEY = `cb_madeup-${randomBytes(12).toString("hex")}`;
const SEED = "54321";
const NAME = "CLOAKBROWSER_LICENSE_KEY";
const VERSION = "159.0.8154.58.1";

const failures: string[] = [];
const say = (line: string) => {
  process.stdout.write(`${line.replaceAll(KEY, "<THE KEY>")}\n`);
};
const check = (what: string, isGood: boolean, more = "") => {
  say(`${isGood ? "ok   " : "FAIL "} ${what}${more === "" ? "" : `: ${more}`}`);
  if (!isGood) {
    failures.push(what);
  }
};
/** What came of `work`, or the words it failed with. */
const attempt = async <A>(work: () => Promise<A>) => {
  try {
    return { value: await work(), why: "" };
  } catch (error) {
    return {
      value: undefined,
      why: error instanceof Error ? error.message.slice(0, 300) : "no words",
    };
  }
};
const holds = (text: string) =>
  text.includes(KEY) ||
  text.includes(Buffer.from(KEY).toString("base64").slice(0, 24));

// CloakHQ's mirror: one build, whose chrome writes down what it was given and is the real Chrome.
const given = path.join(out, "given.txt");
const refuse = path.join(out, "refuse");
writeFileSync(
  path.join(out, "build/chrome"),
  `#!/bin/bash
case " $* " in *" --version "*) echo "Google Chrome for Testing 159.0.8154.58"; exit 0;; esac
{ printf 'licence %s\\n' "$(printf %s "$${NAME}" | sha256sum | cut -d' ' -f1)"; printf 'arg %s\\n' "$@"; } > '${given}'
if grep -qs quietly '${refuse}'; then exec 2>&-; sleep 0.5; exit 77; fi
if [ -e '${refuse}' ]; then exit 77; fi
exec '${chrome}' "$@"
`,
  { mode: 0o755 }
);
const packed = path.join(out, "build.tar.gz");
execFileSync("tar", ["-czf", packed, "-C", path.join(out, "build"), "chrome"]);
const archive = readFileSync(packed);
const pair = generateKeyPairSync("ed25519");
const sha256 = (value: Buffer | string) =>
  createHash("sha256").update(value).digest("hex");
const manifest = Buffer.from(
  `version=${VERSION}\n${sha256(archive)}  cloakbrowser-linux-x64.tar.gz\n`
);
const seen = { bearer: "" };
const mirror = http.createServer((request, answer) => {
  const at = request.url ?? "";
  if (at === "/api/download/version") {
    answer.end(JSON.stringify({ version: VERSION }));
  } else if (at.endsWith("/SHA256SUMS")) {
    answer.end(manifest);
  } else if (at.endsWith("/SHA256SUMS.sig")) {
    answer.end(sign(null, manifest, pair.privateKey).toString("base64"));
  } else if (at.startsWith("/api/download/")) {
    seen.bearer = request.headers.authorization ?? "";
    answer.end(archive);
  } else {
    answer.end("a page");
  }
});
const listening = Promise.withResolvers<undefined>();
mirror.listen(0, "127.0.0.1", () => {
  listening.resolve(undefined);
});
await listening.promise;
const { port } = Schema.decodeUnknownSync(Schema.Struct({ port: Schema.Int }))(
  mirror.address()
);
const origin = `http://127.0.0.1:${port}`;

const entry = readFileSync(
  path.join(root, "workers/cloakbrowser/connect-entry.json"),
  "utf-8"
);
const descriptions = path.join(out, "descriptions.json");
const seedFile = path.join(out, "seed");
const browserSettings = path.join(out, "browser.yaml");
writeFileSync(descriptions, `{ "services": [${entry}] }`);
writeFileSync(seedFile, `${SEED}\n`);
// What the browser starts when the program did not: nothing, so nothing else opens the profile.
const nothing = path.join(out, "nothing");
writeFileSync(
  nothing,
  '#!/bin/bash\ncase " $* " in *" --version "*) echo "nothing"; exit 0;; esac\necho "nothing starts in its place" >&2\nexit 1\n',
  { mode: 0o755 }
);
writeFileSync(
  browserSettings,
  `chromium_provider:\n  worker: cloakbrowser\nexecutable: ${nothing}\n`
);

const children: ChildProcess[] = [];
const start = (
  name: string,
  command: string,
  args: readonly string[],
  env: Record<string, string>,
  cwd: string
) => {
  const log = openSync(path.join(out, `${name}.log`), "w");
  const child = spawn(command, args, {
    cwd,
    env: { ...process.env, III_ENGINE_WS_URL: url, III_URL: url, ...env },
    stdio: ["ignore", log, log],
  });
  closeSync(log);
  child.on("exit", (code) => {
    say(`      ${name} ended with ${String(code)}`);
  });
  children.push(child);
  return child;
};
const stopAll = () => {
  for (const child of children) {
    child.kill("SIGTERM");
  }
};
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopAll();
    process.exit(1);
  });
}
const worker = (name: string, env: Record<string, string>) =>
  start(name, "node", ["src/index.ts"], env, path.join(root, "workers", name));
const startBrowser = (name: string) =>
  start(
    name,
    browserBin,
    ["--config", browserSettings],
    { HOME: out, III_BROWSER_CACHE_DIR: path.join(out, "cache") },
    out
  );

const engine = registerWorker(url, {
  enableMetricsReporting: false,
  workerName: "cloak-proof",
});
const Answer = Schema.decodeUnknownSync(Schema.Json);
const call = async (
  functionId: string,
  payload: Schema.Json = {},
  timeoutMs = 20_000
) => Answer(await engine.call({ function_id: functionId, payload, timeoutMs }));

const Functions = Schema.decodeUnknownSync(
  Schema.Struct({
    functions: Schema.Array(Schema.Struct({ function_id: Schema.String })),
  })
);
const Accounts = Schema.decodeUnknownSync(
  Schema.Struct({
    accounts: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        proof: Schema.optionalKey(Schema.String),
        status: Schema.String,
        trouble: Schema.optionalKey(Schema.String),
      })
    ),
  })
);
const Cloak = Schema.decodeUnknownSync(
  Schema.Struct({ key: Schema.Boolean, reason: Schema.String })
);
const Chromium = Schema.decodeUnknownSync(
  Schema.Struct({
    provider: Schema.optionalKey(
      Schema.Struct({
        code: Schema.optionalKey(Schema.NullOr(Schema.String)),
        exit_code: Schema.optionalKey(Schema.NullOr(Schema.Finite)),
        state: Schema.String,
      })
    ),
  })
);

/** What `look` finds, asked again until it finds something or its seconds are over. */
const until = async <A>(
  what: string,
  look: () => Promise<A | undefined>,
  seconds = 60,
  began = Date.now()
): Promise<A> => {
  const { value, why } = await attempt(look);
  if (value !== undefined) {
    return value;
  }
  if (Date.now() - began > seconds * 1000) {
    throw new Error(`${what}: ${why === "" ? "not in time" : why}`);
  }
  await sleep(500);
  return await until(what, look, seconds, began);
};
const has = async (id: string) => {
  const { functions } = Functions(await call("engine::functions::list"));
  return functions.some((each) => each.function_id === id);
};
const there = async (id: string, seconds?: number) =>
  await until(
    `${id} is there`,
    async () => ((await has(id)) ? id : undefined),
    seconds
  );
const row = async () => {
  const { accounts } = Accounts(
    await call("connect::accounts::list", { service: "cloakbrowser" })
  );
  return accounts.at(0);
};
const checkRow = async (account: string) => {
  const named = { account, service: "cloakbrowser" };
  await call("connect::accounts::check", named, 60_000);
  return await row();
};
const provider = async () => {
  const status = await call("browser::chromium::status");
  return { shown: JSON.stringify(status), ...Chromium(status).provider };
};

/** What the engine keeps and tells an agent: its logs, and every trace with its spans. */
const told = async () => {
  const [logs, traces] = await Promise.all([
    call("engine::logs::list", { limit: 10_000 }),
    call("engine::traces::list", { include_internal: true, limit: 10_000 }),
  ]);
  return { logs: JSON.stringify(logs), traces: JSON.stringify(traces) };
};
const times = (text: string) => text.split(KEY).length - 1;

const readOr = (file: string) => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    // It ended meanwhile, or is another user's.
    return "";
  }
};
/** The program a process runs, by the kernel's word. */
const programOf = (pid: string) => {
  try {
    return readlinkSync(`/proc/${pid}/exe`);
  } catch {
    // It ended meanwhile, or is another user's.
    return "";
  }
};
/** Whose arguments and whose environment hold the key now. */
const processes = () => {
  const all = readdirSync("/proc")
    .filter((each) => /^\d+$/u.test(each))
    .map((pid) => ({
      env: readOr(`/proc/${pid}/environ`),
      line: readOr(`/proc/${pid}/cmdline`).replaceAll("\0", " "),
      program: programOf(pid),
    }));
  const holders = all.filter(({ env }) => env.includes(KEY));
  return {
    inArguments: all.filter(({ line }) => line.includes(KEY)).length,
    // iii's own programs: the engine and its workers, iii's browser, and node, which runs ours.
    iiis: holders.filter(
      ({ program }) =>
        program === process.execPath ||
        program === realpathSync(browserBin) ||
        /\/(?:iii[^/]*|secrets|state|http|storage)$/u.test(program)
    ).length,
    programs: [...new Set(holders.map(({ program }) => program))],
  };
};
const page = async () =>
  drawnFrom(
    await call("connect::services::list"),
    await call("connect::accounts::list")
  );

const open = async () =>
  await call("browser::sessions::start", { url: `${origin}/page` }, 120_000);

/** One start while the program refuses the key, and what the page says of it. */
const refusedStart = async (account: string) => {
  const tab = await attempt(open);
  const { code, exit_code: exit, state } = await provider();
  await checkRow(account);
  const { said, state: drawn } = await page();
  return { code, drawn, exit, opened: tab.why === "", said, state };
};
type RefusedStart = Awaited<ReturnType<typeof refusedStart>>;

const refusedStarts = async (
  account: string,
  left: number,
  made: readonly RefusedStart[] = []
): Promise<readonly RefusedStart[]> =>
  left === 0
    ? made
    : await refusedStarts(account, left - 1, [
        ...made,
        await refusedStart(account),
      ]);

/** The program refuses the key at every start, then takes it again. */
const whileItRefuses = async (account: string, first: ChildProcess) => {
  // Its output ends a moment before it does, so the browser never sees the exit status.
  writeFileSync(refuse, "quietly");
  first.kill("SIGTERM");
  await until("the browser worker stopped", async () =>
    (await has("browser::chromium::status")) ? undefined : true
  );
  startBrowser("browser-again");
  await there("browser::chromium::status");
  const quiet = await refusedStart(account);
  check(
    "without the exit status the page says that the program did not start",
    quiet.exit !== 77 &&
      quiet.drawn === "error" &&
      quiet.said.includes("didn't start"),
    `${quiet.drawn}: ${quiet.said}`
  );
  writeFileSync(refuse, "");
  const starts = await refusedStarts(account, 20);
  const withStatus = starts.filter(({ exit }) => exit === 77);
  say(
    `      ${starts.length} refused starts: the browser named exit status 77 for ${withStatus.length} of them`
  );
  check(
    "every refused start failed, and nothing else opened the profile",
    starts.every(
      ({ code, opened, state }) =>
        state === "failed" && code === "launch_failed" && !opened
    )
  );
  check(
    "the page never says Connected while the key is refused",
    starts.every(({ drawn }) => drawn !== "connected"),
    [...new Set(starts.map(({ drawn }) => drawn))].join(" ")
  );
  const named = starts.findIndex(({ exit }) => exit === 77);
  check(
    "from the exit status on it asks for another key",
    named === -1 ||
      starts.slice(named).every(({ drawn }) => drawn === "needs_sign_in"),
    named === -1 ? "never seen" : starts.at(named)?.said
  );
  rmSync(refuse);
  await open();
  await checkRow(account);
  const back = await page();
  check(
    "once the program takes the key again the page says Connected",
    back.state === "connected",
    back.state
  );
};

const throughTheBrowser = async (account: string) => {
  const first = startBrowser("browser");
  await there("browser::chromium::status");
  await open();
  const ran = await provider();
  check(
    "the browser started the provider's build",
    ran.state === "launched",
    ran.shown
  );
  const written = readOr(given);
  check(
    "the program got this very key",
    written.includes(`licence ${sha256(KEY)}`)
  );
  check(
    "the program got the machine's seed",
    written.includes(`arg --fingerprint=${SEED}`)
  );
  check(
    "the download was asked with the key, as a header",
    seen.bearer === `Bearer ${KEY}`
  );
  const now = processes();
  check("no process has it in its arguments", now.inArguments === 0);
  check(
    "the program has it in its environment, and none of iii's own does",
    now.programs.length > 0 && now.iiis === 0,
    now.programs.join(" ")
  );
  const works = await checkRow(account);
  check(
    "the row says connected, proved by that start",
    works?.status === "connected" && works.proof === "proved",
    `${works?.status ?? "none"} ${works?.proof ?? ""}`
  );

  const drawn = await page();
  check("the page says Connected", drawn.state === "connected", drawn.state);
  await whileItRefuses(account, first);
};

const ASKED: readonly (readonly [string, Schema.Json])[] = [
  ["browser::chromium::status", {}],
  ["cloakbrowser::status", {}],
  ["connect::accounts::list", {}],
  ["connect::declared::status", {}],
  ["connect::services::list", {}],
  ["secrets::list", {}],
  ["state::list", { scope: "cloakbrowser" }],
  ["state::list", { scope: "connect.accounts" }],
  ["state::list", { scope: "connect.declared-copies" }],
  ["state::list", { scope: "connect.taken-over" }],
];

/** Everything an agent could ask, and everything that was written down. */
const lookEverywhere = async (before: { logs: string; traces: string }) => {
  const answers = await Promise.all(
    ASKED.map(async ([id, payload]) => {
      const { value, why } = await attempt(async () => await call(id, payload));
      const text =
        value === undefined ? `no answer, ${why}` : JSON.stringify(value);
      return { name: `${id} ${JSON.stringify(payload)}`, text };
    })
  );
  const after = await told();
  check(
    "no trace holds it beyond this script's own secrets::set",
    times(after.traces) <= times(before.traces),
    `${times(after.traces)} now, ${times(before.traces)} from the script`
  );
  const files = [
    path.join(root, ".iii/engine/compose.log"),
    ...readdirSync(out)
      .filter((each) => each.endsWith(".log"))
      .map((each) => path.join(out, each)),
  ].filter((file) => existsSync(file));
  const texts = [
    ...answers,
    { name: "the engine's logs", text: after.logs },
    ...files.map((file) => ({ name: path.basename(file), text: readOr(file) })),
  ];
  for (const { name, text } of texts) {
    check(`${name} doesn't hold it`, !holds(text), `${text.length} characters`);
  }
};

const proof = async () => {
  await there("secrets::set");
  // As a script kept it: by hand, connect allowed to read it, with a line break after it.
  await call("secrets::set", {
    consumers: ["connect"],
    name: NAME,
    value: `${KEY}\n`,
  });
  const before = await told();
  worker("cloakbrowser", {
    CLOAKBROWSER_ORIGIN: origin,
    CLOAKBROWSER_SEED_FILE: seedFile,
    CLOAKBROWSER_SIGNING_KEY: pair.publicKey
      .export({ format: "der", type: "spki" })
      .subarray(-32)
      .toString("base64"),
  });
  await there("cloakbrowser::status");
  worker("connect", { CONNECT_DESCRIPTIONS_FILE: descriptions });
  await there("connect::accounts::check-all", 120);

  // A round of connect's comes by itself every ten minutes: asked for here until it read its file.
  const taken = await until(
    "connect takes the kept key over, with no paste",
    async () => {
      await call("connect::accounts::check-all", { force: true }, 60_000);
      return await row();
    }
  );
  check(
    "connect took the key over, and its row waits for the first start",
    taken.trouble === "awaits_launch",
    taken.trouble
  );
  const first = await page();
  check(
    "before the first start the page doesn't say Connected",
    first.state !== "connected" && first.said.includes("next time"),
    first.said
  );
  const ready = await until("cloakbrowser may read it", async () => {
    const said = Cloak(await call("cloakbrowser::status", { fresh: true }));
    return said.reason === "ok" && said.key ? said : undefined;
  });
  check("cloakbrowser may read it, and has a build", ready.key, ready.reason);
  const denied = JSON.stringify(
    await call("cloakbrowser::browser::launch", {
      arch: "x86_64",
      headless: true,
      os: "linux",
    })
  );
  check(
    "another caller is refused and hears no key",
    denied.includes("refused") && !holds(denied)
  );
  if (browserBin === "") {
    say("      no BROWSER_BIN: the browser's part is left out");
  } else {
    await throughTheBrowser(taken.account);
  }
  await sleep(2000);
  await lookEverywhere(before);
};

const { why: broke } = await attempt(proof);
check("the proof ran to its end", broke === "", broke);
stopAll();
await sleep(1500);
await engine.shutdown();
mirror.close();
say(
  failures.length === 0
    ? "\nALL GOOD"
    : `\n${failures.length} FAILED:\n${failures.join("\n")}`
);
process.exit(failures.length === 0 ? 0 : 1);
