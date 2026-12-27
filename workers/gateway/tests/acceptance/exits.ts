import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection, createServer as listen } from "node:net";
import path from "node:path";

import { isString } from "effect/Predicate";

import { freePort } from "../../../../scripts/engine-process.ts";
import type { verifiedWorker } from "./binary.ts";
import { guard } from "./daemon.ts";
import type { Receipt } from "./ports.ts";
import { launch } from "./scratch.ts";
import type { Scratch, WorkerExit } from "./scratch.ts";
import { bindListener, guardedListener, watchdog } from "./watchdog.ts";

const addresses = { primary: "198.51.100.11", backup: "198.51.100.12" };
const route = "inference";

// registerStop delivers the same outcome on early stop and disposal.
// A launch failure can leave no process to classify.
export const captureExit = () => {
  let exit: WorkerExit = {
    code: null,
    signal: null,
    sentTerm: false,
    forced: false,
  };
  return {
    workerExit: () => exit,
    // The guard reports the worker failure alongside the retained directory.
    recordExit: (result: WorkerExit): undefined => {
      exit = result;
    },
  };
};

const fixture = (root: string, name: string, hash: string) => {
  const source = readFileSync(
    path.join(root, "tests", "egress_fakes", name),
    "utf-8"
  );
  assert.equal(createHash("sha256").update(source).digest("hex"), hash);
  return source;
};

const checkPage = async (scope: AsyncDisposableStack, body: () => string) => {
  const server = createServer((_req, res) => {
    res.end(body());
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  scope.defer(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address !== null && !isString(address));
  return address.port;
};

/**
 * What stands behind the exit, in this process, since the route's locked daemon can open no
 * connection itself. It takes six digits, a port of this machine, and leads there.
 */
const beyond = async (scope: AsyncDisposableStack, file: string) => {
  const server = listen((client) => {
    client.on("error", () => {
      client.destroy();
    });
    client.once("readable", () => {
      const port: unknown = client.read(6);
      if (!Buffer.isBuffer(port)) {
        client.destroy();
        return;
      }
      const onward = createConnection(Number(port.toString()), "127.0.0.1");
      onward.on("error", () => {
        client.destroy();
      });
      client.pipe(onward).pipe(client);
    });
  });
  server.listen(file);
  await once(server, "listening");
  scope.defer(() => {
    server.close();
  });
};

export const exits = async (
  scope: AsyncDisposableStack,
  dir: string,
  engine: Scratch,
  input: ReturnType<typeof verifiedWorker>,
  destinations: Readonly<Record<string, number>>,
  report: (receipt: Receipt) => string,
  startup: "normal" | "delayed" = "normal"
) => {
  const { root } = input;
  let seen = addresses.primary;
  const direct = await checkPage(scope, () => "192.0.2.10");
  const routed = await checkPage(scope, () => seen);
  let unexpected = 0;
  const refused = createServer();
  refused.on("connection", (client) => {
    unexpected += 1;
    client.destroy();
  });
  refused.listen(0, "127.0.0.1");
  await once(refused, "listening");
  scope.defer(() => {
    refused.close();
  });
  const sink = refused.address();
  assert.ok(sink !== null && !isString(sink));
  const port = await freePort([]);
  const ports = { socks5_port: port, http_port: 0 };
  const state = path.join(dir, route);
  // Register before launch so even a failed start settles the daemon.
  const { workerExit, recordExit } = captureExit();
  const owned = guard(scope, dir, state, {
    port,
    httpRequired: ports.http_port !== 0,
    worker: workerExit,
    report,
  });
  writeFileSync(path.join(state, "tailscaled.state"), "");
  const peers = (
    primary: boolean,
    backup: boolean,
    current: keyof typeof addresses
  ) => {
    const entry = (
      name: keyof typeof addresses,
      online: boolean,
      ip: string
    ) => ({
      HostName: name,
      DNSName: `${name}.example.invalid.`,
      TailscaleIPs: [ip],
      Online: online,
      ExitNodeOption: true,
      ExitNode: current === name,
    });
    const file = path.join(state, "status.json");
    writeFileSync(
      `${file}.next`,
      JSON.stringify({
        BackendState: "Running",
        Peer: {
          first: entry("primary", primary, "192.0.2.1"),
          second: entry("backup", backup, "192.0.2.2"),
        },
      })
    );
    renameSync(`${file}.next`, file);
  };
  // The fixture CLI reads a file even before the daemon can accept a
  // probe. Advertising Running then can strand the worker on the backup.
  writeFileSync(
    path.join(state, "status.json"),
    JSON.stringify({ BackendState: "Starting" })
  );
  const cli = fixture(
    root,
    "tailscale",
    "0e325ed66d366df5cb2ce42a9b23671a9dcfa6170aabb334fe88c653e715d3b7"
  );
  const daemon = fixture(
    root,
    "tailscaled",
    "467e40718dc33b868f000e20d3199cc6e93e7255a162f66be38e2fd6ea1db4d9"
  );
  const targets = Object.entries(destinations).map(([host, destination]) => {
    assert.ok(
      Number.isInteger(destination) && destination > 0 && destination < 65_536
    );
    return `(${JSON.stringify(host)},443):${destination}`;
  });
  // The upstream test daemon normally dials the requested host itself. The lock forbids that, so
  // it hands every connection to the exit, which leads to local test endpoints only.
  const dial = "socket.create_connection((addr, dport))";
  assert.equal(daemon.split(dial).length, 2);
  const exit = path.join(dir, "exit.sock");
  await beyond(scope, exit);
  const local = `through_exit({("127.0.0.1",${direct}):${routed},${targets.join(",")}}.get((addr,dport),${sink.port}))`;
  const tailscale = path.join(dir, "tailscale");
  const tailscaled = path.join(dir, "tailscaled");
  assert.equal(daemon.split(bindListener).length, 2);
  // A successful status must reach stdout before the delayed bind.
  const statusRead = path.join(state, "status.read");
  const status = 'cat "$dir/status.json"';
  assert.equal(cli.split(status).length, 2);
  const marked = `${status} && : > "$dir/status.read"`;
  const imports =
    "import json, os, signal, socket, struct, sys, threading, time\n";
  assert.equal(daemon.split(imports).length, 2);
  const helper = [
    imports,
    watchdog(owned.token),
    "def after_status_read(path):",
    "    end = time.time() + 10",
    "    while not os.path.exists(path):",
    '        if time.time() > end: raise SystemExit("status never read")',
    "        time.sleep(0.01)",
    "def through_exit(port):",
    "    s = socket.socket(socket.AF_UNIX)",
    `    s.connect(${JSON.stringify(exit)})`,
    '    s.sendall(b"%06d" % port)',
    "    return s",
    "",
  ].join("\n");
  const pause =
    startup === "delayed"
      ? `after_status_read(${JSON.stringify(statusRead)}); `
      : "";
  const ready = `${pause}${guardedListener}`;
  writeFileSync(
    tailscale,
    cli.replace(status, () => marked),
    { mode: 0o700 }
  );
  writeFileSync(
    tailscaled,
    daemon
      .replace(imports, () => helper)
      .replace(dial, () => local)
      .replace(bindListener, () => ready),
    { mode: 0o700 }
  );
  const config = path.join(dir, "config.yaml");
  writeFileSync(
    config,
    JSON.stringify({
      tailscale_binary: tailscale,
      egress: {
        tailscaled_binary: tailscaled,
        state_dir: dir,
        check_seconds: 1,
        check_url: `http://127.0.0.1:${direct}/address`,
        routes: {
          [route]: {
            ...ports,
            exit_nodes: Object.keys(addresses),
            on_down: "fail-over",
            probe_seconds: 1,
            probe_failures: 1,
            expect_addresses: Object.values(addresses),
          },
        },
      },
    })
  );
  const worker = await launch(
    scope,
    engine,
    "tailscale",
    port,
    input.binary(),
    ["--config", config],
    {
      III_URL: engine.url,
      III_TAILSCALE_API_LOOPBACK: "1",
      III_TAILSCALE_NODE_GUARD: "required",
      III_TAILSCALE_LOCK_ROUTES: `443,${direct}`,
    },
    recordExit,
    owned
  );
  await owned.started();
  assert.ok(
    startup === "normal" || existsSync(statusRead),
    "The CLI must output Starting before the daemon listens"
  );
  peers(true, true, "primary");
  return {
    cleanup: owned.cleanup,
    peers,
    unexpected: () => unexpected,
    worker,
    addresses,
    // Every `tailscale set` the worker ran, one per line.
    sets: () => {
      const file = path.join(state, "set.args");
      return existsSync(file) ? readFileSync(file, "utf-8") : "";
    },
    observed: (address: string) => {
      seen = address;
    },
    options: {
      port,
      route,
      socket: path.join(dir, "gate.sock"),
      hosts: Object.keys(destinations),
      exits: { primary: [addresses.primary], backup: [addresses.backup] },
    },
  };
};
