import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import { guardedListener, watchdog } from "./watchdog.ts";

export type Scenario =
  | "listener direct write"
  | "listener fault"
  | "intent fault"
  | "revoked during intent"
  | "expiry"
  | "direct write"
  | "both writes blocked"
  | "startup fault"
  | "heartbeat fault";

// Observe Python's real opens and renames, including the last marker before
// os._exit. A final file alone cannot distinguish the two publication paths.
export const program = (token: string, scenario: Scenario) => String.raw`
import os, socket, sys, threading, time
scenario = ${JSON.stringify(scenario)}
journal = os.open("journal", os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
def audit(event, args):
    if event == "open" and args[2] & (os.O_WRONLY | os.O_RDWR):
        name = os.path.basename(args[0])
        if scenario == "startup fault" and name.startswith(".next.alive."):
            raise OSError()
        line = "write " + name
    elif event == "open" and args[0] == ${JSON.stringify(token)} and threading.current_thread() is threading.main_thread():
        line = "lease"
        if scenario == "revoked during intent" and os.path.exists("intent." + instance + ".socks"):
            os.remove(token)
    elif event == "os.rename":
        name = os.path.basename(args[1])
        line = "rename " + os.path.basename(args[0]) + " " + name
    elif event == "socket.bind":
        line = "bind"
    else:
        return
    os.write(journal, (line + "\n").encode())
sys.addaudithook(audit)
${watchdog(token)}
name = "listening." + instance + ".socks"
if scenario.startswith("listener"):
    os.mkdir(".next." + name)
if scenario == "listener fault":
    os.mkdir(name)
if scenario == "intent fault":
    os.mkdir(".next.intent." + instance + ".socks")
host, port = "127.0.0.1", "0"
def listen(h, p, expected):
    with socket.socket() as server:
        ${guardedListener}
        with open("listening." + instance + "." + expected) as f:
            receipt = json.load(f)
        assert (receipt["host"], receipt["port"]) == server.getsockname()
listen(host, port, "socks")
# Distinct fixture arguments, both requesting ephemeral ports.
listen(host, "00", "http")
# Outlast both polls but terminate even if the watchdog breaks.
end = time.monotonic() + 12
while time.monotonic() < end:
    time.sleep(0.1)
raise SystemExit(2)
`;

export const events = (dir: string) =>
  readFileSync(path.join(dir, "journal"), "utf-8").split("\n");

export const checkAtomic = (dir: string, instance: string) => {
  const log = events(dir);
  const atomic = (name: string) => {
    const staging = `.next.${name}`;
    assert.ok(
      !log.includes(`write ${name}`),
      `Unexpected direct write to ${name}`
    );
    const write = log.indexOf(`write ${staging}`);
    const rename = log.indexOf(`rename ${staging} ${name}`);
    assert.ok(
      write !== -1 && rename > write,
      `Missing atomic publication of ${name}`
    );
    return rename;
  };
  let last = atomic(`alive.${instance}`);
  for (const kind of ["socks", "http"]) {
    const intent = atomic(`intent.${instance}.${kind}`);
    const bind = log.indexOf("bind", last + 1);
    const before = log.indexOf("lease", last + 1);
    const after = log.indexOf("lease", intent + 1);
    assert.ok(
      before > last && before < intent && after > intent && after < bind,
      `Missing ${kind} lease check`
    );
    last = atomic(`listening.${instance}.${kind}`);
    assert.ok(intent < bind && bind < last, `Incorrect ${kind} bind order`);
  }
  atomic(`revoked.${instance}`);
};
