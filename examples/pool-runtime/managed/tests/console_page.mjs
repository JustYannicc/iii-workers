// Opens the stock console on the pinned iii engine's restricted port in a browser, with Gateway's
// own page and checks and made-up figures, on fresh loopback ports and in a temporary home:
//   node examples/pool-runtime/managed/tests/console_page.mjs [picture folder]
// The browser is Playwright's Chromium, or the one CHROMIUM names.
// It covers the page, a killed console and a replaced pool. Containers are the hosted rehearsal's.
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, connect } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { iiiBin, prepareIii } from "../../../../scripts/engine-iii.ts";

const here = import.meta.dirname;
const managed = path.resolve(here, "..");
const home = mkdtempSync(path.join(tmpdir(), "console-page-"));
const pictures = path.resolve(process.argv[2] ?? home);

const freePort = async () => {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
};
const [main, writer, port, web] = [
  await freePort(),
  await freePort(),
  await freePort(),
  await freePort(),
];
const env = {
  HOME: home,
  III_TELEMETRY_ENABLED: "false",
  PATH: process.env.PATH,
};
const children = [];
const start = (command, args, more = {}, stdio = "ignore") => {
  const child = spawn(command, args, {
    cwd: home,
    env: { ...env, ...more },
    stdio,
  });
  children.push(child);
  return child;
};
const stop = async (child, signal = "SIGTERM") => {
  if (child.exitCode !== null || child.signalCode !== null) return;
  child.kill(signal);
  await Promise.race([once(child, "exit"), delay(15_000)]);
  if (child.exitCode === null && child.signalCode === null)
    child.kill("SIGKILL");
};
const open = async (at) => {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const socket = connect({ host: "127.0.0.1", port: at });
    const up = await once(socket, "connect").then(
      () => true,
      () => false
    );
    socket.destroy();
    if (up) return;
    await delay(200);
  }
  throw new Error(`Nothing listens on ${at}`);
};

const consoleBinary = async () => {
  const { version, platforms } = JSON.parse(
    readFileSync(path.join(managed, "console-release.json"), "utf-8")
  );
  const pin = platforms[`${process.platform}-${process.arch}`];
  if (!pin)
    throw new Error("console-release.json has no console for this machine");
  const reply = await fetch(
    `https://api.workers.iii.dev/download/ade/${version}/${pin.target}`
  );
  const archive = Buffer.from(await reply.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== pin.sha256)
    throw new Error("The console's archive is not the pinned one");
  writeFileSync(path.join(home, "ade.tar.gz"), archive);
  execFileSync("tar", ["-xzf", "ade.tar.gz", "ade"], { cwd: home });
  return path.join(home, "ade");
};

try {
  await prepareIii();
  execFileSync(
    process.execPath,
    [path.resolve(managed, "../../../workers/gateway/ui/build.mjs")],
    { stdio: "ignore" }
  );
  const ade = await consoleBinary();
  const frozen = execFileSync(
    process.env.PYTHON ?? "python3",
    [
      "-IBSc",
      "import sys; sys.path.insert(0, sys.argv[1]); from managed import engine_release; print(engine_release._compose('keeper', None))",
      path.dirname(managed),
    ],
    { encoding: "utf-8" }
  );
  writeFileSync(
    path.join(home, "worker-compose.yaml"),
    `${frozen.split("\ncontainers:\n")[0]}\ncontainers: {}\n`
      .replaceAll("39869", String(main))
      .replaceAll("39874", String(writer))
      .replaceAll("39875", String(port))
      .replace("/opt/pool/project/config", path.join(home, "config"))
  );
  writeFileSync(
    path.join(home, "console.yaml"),
    readFileSync(path.join(managed, "console/config.yaml"), "utf-8")
      .replaceAll("3113", String(web))
      .replace("/run/console", home)
  );

  const pool = async (healthy) => {
    const engine = start(iiiBin(), [
      "--no-update-check",
      "compose",
      "--up",
      "--file",
      "worker-compose.yaml",
    ]);
    await open(port);
    const gateway = start(
      process.execPath,
      [path.join(here, "console_panels.ts")],
      {
        HEALTHY: String(healthy),
        III_DISABLE_TRACE_PAYLOADS: "1",
        III_EFFECT_FAILURE_WIRE_MODE: "redacted",
        III_URL: `ws://127.0.0.1:${main}`,
      }
    );
    return async () => {
      await stop(gateway);
      await stop(engine);
    };
  };
  const console_ = async () => {
    copyFileSync(
      path.join(managed, "console/workspace.json"),
      path.join(home, "workspace.json")
    );
    const child = start(
      ade,
      ["--config", "console.yaml"],
      {
        III_CONSOLE_ONBOARDING_AUTO_OPEN: "false",
        III_NAMESPACE: "console",
        III_URL: `ws://127.0.0.1:${port}`,
      },
      process.env.CONSOLE_LOG ? "inherit" : "ignore"
    );
    await open(web);
    return child;
  };

  let replace = await pool(3);
  let served = await console_();
  const tab = start(
    process.execPath,
    [
      path.join(here, "release_linux/browser.mjs"),
      `http://127.0.0.1:${web}`,
      pictures,
    ],
    { CHROMIUM: process.env.CHROMIUM ?? "", HOME: process.env.HOME },
    ["pipe", "pipe", "inherit"]
  );
  const said = createInterface({ input: tab.stdout })[Symbol.asyncIterator]();
  const ask = async (command) => {
    if (command) tab.stdin.write(`${command}\n`);
    let value;
    do {
      ({ value = "BROWSER ended failed" } = await said.next());
      console.log(value);
    } while (value.startsWith("PANEL "));
    if (!/^BROWSER \S+ ok/u.test(value)) throw new Error(value);
  };
  await ask();
  await ask("panels");
  await ask("figure 3 of 4 healthy");
  await ask("strangers");
  await ask("pictures models");

  // Docker starts a killed console again. The tab stays open.
  await ask("mark");
  await stop(served, "SIGKILL");
  served = await console_();
  await ask("fresh");
  await ask("panels");

  // The pool is replaced under a running console.
  await ask("mark");
  await replace();
  replace = await pool(4);
  await ask("fresh");
  await ask("figure 4 of 4 healthy");
  await ask("panels");
  tab.stdin.end();
  await ask();
  console.log("Console page verified in a browser");
} finally {
  for (const child of children.toReversed()) await stop(child);
  rmSync(home, { force: true, recursive: true });
}
process.exit();
