// One client of the console port, named like a console tab. The runner accepts only fixed records.
// Usage: inside_console.mjs URL session|follow|absent. A session reads the pool's own function
// listing from its first line of input, because the port shows it a filtered one.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { registerWorker } from "iii-sdk";

const [url, mode] = process.argv.slice(2);
const NAMESPACE = "console";
const tab = `console-${randomUUID()}`;
const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const line = async () => (await lines.next()).value;

function report(name, passed) {
  process.stdout.write(`CONSOLE ${name} ${passed ? "ok" : "failed"}\n`);
  if (!passed) process.exitCode = 1;
}

/** A connection without the SDK, which would hide what the engine answers. */
async function raw(frames, options, address = url) {
  const socket = new WebSocket(address, options);
  const seen = [];
  let closed = false;
  socket.addEventListener("message", ({ data }) => seen.push(JSON.parse(data)));
  socket.addEventListener("close", () => (closed = true));
  socket.addEventListener("error", () => (closed = true));
  socket.addEventListener("open", () => {
    for (const frame of frames) socket.send(JSON.stringify(frame));
  });
  const end = Date.now() + 10_000;
  const until = async (test) => {
    while (!test({ closed, seen }) && Date.now() < end) await delay(50);
    return test({ closed, seen });
  };
  return {
    close: () => socket.close(),
    send: (frame) => socket.send(JSON.stringify(frame)),
    until,
  };
}
const announce = (name, namespace) => ({
  action: { type: "void" },
  // The engine lists a worker only if it names a process.
  data: { name, pid: 1, runtime: "browser", ...(namespace && { namespace }) },
  function_id: "engine::workers::register",
  type: "invokefunction",
});
/** A tab as iii's browser SDK connects it. It names no process, so the engine's list leaves it out. */
const browserTab = async (name) => {
  const invocation_id = randomUUID();
  const session = await raw(
    [
      {
        data: {
          features: [
            "observe.v1",
            "observe.v2",
            "observe.capture",
            "local-dispatch.v1",
          ],
          name,
          namespace: NAMESPACE,
          os: "browser",
          runtime: "browser",
        },
        function_id: "engine::workers::register",
        invocation_id,
        type: "invokefunction",
      },
    ],
    undefined,
    `${url}/?iii_worker_namespace=${Buffer.from(NAMESPACE).toString("base64url")}`
  );
  // Until the engine has registered it, a tab's calls name nobody, wait and then fail.
  await session.until(({ seen }) =>
    seen.some((frame) => frame.invocation_id === invocation_id)
  );
  return session;
};
const turnedAway = ({ closed, seen }) =>
  closed && seen.some((frame) => frame.error?.code === "AUTH_ERROR");

if (mode === "absent") {
  const visitor = await raw([announce(`browser:${tab}`, NAMESPACE)]);
  report("refused-without-gateway", await visitor.until(turnedAway));
  process.exit();
}

const app = registerWorker(url, {
  enableMetricsReporting: false,
  namespace: NAMESPACE,
  otel: { enabled: false },
  workerName: `browser:${tab}`,
});
const call = (function_id, payload = {}, namespace = "default") =>
  app.call({ function_id, namespace, payload, timeoutMs: 10_000 });
const refused = async (id, namespace) => {
  try {
    await call(id, {}, namespace);
    return false;
  } catch (error) {
    return error.code === "FORBIDDEN";
  }
};

if (mode === "follow") {
  // The connection stays open across a replacement, as a tab does.
  while ((await line()) !== undefined) {
    const end = Date.now() + 60_000;
    let ready = false;
    while (!ready && Date.now() < end) {
      ready = await call("gateway::team::pool").then(
        (value) => value.ready === true,
        () => false
      );
      if (!ready) await delay(500);
    }
    report("same-session-reads-the-pool", ready);
  }
  process.exit();
}

const panels = (await import("./panels.json", { with: { type: "json" } }))
  .default;
const allowed = new Set([
  ...panels.map(({ name }) => `gateway::team::${name}`),
  "gateway::pool::mode",
  "engine::functions::list",
  "engine::workers::list",
  "engine::on-workers-changed",
]);
// Gateway lets in the tabs of this namespace. Whether a panel has figures yet is not asked here.
const denied = (error) => /\bdenied\b/u.test(error?.message ?? "");
/** The engine did not say who called, so the function never ran. It says so in the message alone. */
const unnamed = (error) => /\bcaller_unanswered\b/u.test(error?.message ?? "");
const inputs = { forecast: { teamSizes: [8] }, usage: { days: 7 } };
/**
 * A panel without figures yet fails by itself. The port's refusal, an absent panel and a call that
 * never reached the panel do not count.
 */
const fromPanel = (error) =>
  !error ||
  (error.code === "invocation_failed" && !denied(error) && !unnamed(error));
/** Whether a tab gets its page's functions, asked for all at once. */
const readsThePage = async (session) => {
  const ids = ["pool::mode", ...panels.map(({ name }) => `team::${name}`)];
  const asked = ids.map((id) => ({
    data: inputs[id.replace("team::", "")] ?? {},
    function_id: `gateway::${id}`,
    invocation_id: randomUUID(),
    namespace: "default",
    type: "invokefunction",
  }));
  for (const frame of asked) session.send(frame);
  const answered = (seen) =>
    asked.map(({ invocation_id }) =>
      seen.find((frame) => frame.invocation_id === invocation_id)
    );
  return await session.until(({ seen }) => {
    const [mode, ...rest] = answered(seen);
    return (
      mode?.result?.mode === "team" &&
      rest.every((frame) => frame && fromPanel(frame.error))
    );
  });
};
const names = [`browser:${randomUUID()}`, `browser:${randomUUID()}`];
const pages = await Promise.all(names.map(browserTab));
report(
  "two-browser-tabs-at-once",
  (await Promise.all(pages.map(readsThePage))).every(Boolean)
);
// A tab that lost its connection comes back under its name on a new one.
pages[0].close();
const again = await browserTab(names[0]);
report("browser-tab-that-reconnects", await readsThePage(again));
again.close();
pages[1].close();

const pool = JSON.parse(await line());

// Every group has to exist, or its refusal would prove nothing.
const groups = Object.entries({
  secrets: "secrets::",
  vault: `${pool.backend}::`,
  configuration: "configuration::",
  compose: "compose::",
  state: "state::",
  pools: "pools::",
  watch: "watch::",
  ledger: "ledger::",
  access: "access::",
  logs: "engine::logs::",
  traces: "engine::traces::",
  gateway: "gateway::console::",
}).map(([name, prefix]) => [
  name,
  pool.functions.find(({ function_id }) => function_id.startsWith(prefix)),
]);
for (const [name, row] of groups) {
  report(
    `call-${name}`,
    row !== undefined && (await refused(row.function_id, row.namespace))
  );
}
// A managed Gateway does not serve these. The port must refuse them even if one ever did.
const resets = ["gateway::resets::list", "gateway::resets::use"];
report("call-resets", (await refused(resets[0])) && (await refused(resets[1])));

const listed = await call("engine::functions::list", {
  include_internal: true,
});
report(
  "listing-names-only-the-list",
  listed.functions.every(
    ({ function_id }) =>
      allowed.has(function_id) || function_id === "engine::workers::register"
  )
);

const handler = `proof::live::${tab}`;
app.registerFunction(handler, async () => null);
const observable = async ({ function_id, namespace }, options) => {
  const observer = app.observe({ function_id, namespace }, handler, options);
  const end = Date.now() + 10_000;
  while (observer.state === "pending" && Date.now() < end && !observer.reason)
    await delay(5);
  return !(observer.state === "error" && observer.reason?.code === "FORBIDDEN");
};
const open = [];
for (const row of pool.functions) {
  if (row.namespace !== NAMESPACE && (await observable(row)))
    open.push(row.function_id);
}
report(
  "observes-only-worker-changes",
  open.length === 1 && open[0] === "engine::on-workers-changed"
);
// Fixed observer names are left to the pool's workers, also one that nobody holds yet.
report(
  "observer-with-a-fixed-name",
  !(await observable(
    { function_id: "engine::on-workers-changed", namespace: "default" },
    { id: "proof-fixed-name" }
  ))
);

for (const [name, namespace] of [
  ["default", "default"],
  ["unnamed", undefined],
]) {
  const thief = await raw([announce("pools", namespace)]);
  report(
    `pool-name-in-${name}-namespace`,
    await thief.until(
      ({ closed, seen }) =>
        closed && seen.some((frame) => frame.code === "NAMESPACE_FORBIDDEN")
    )
  );
}
const website = await raw([], { headers: { origin: "https://example.com" } });
report("website", await website.until(turnedAway));

// Names and ids the pool uses, taken in the only namespace a session gets. The runner looks at
// the pool from its trusted side while these stay connected.
const foreign = [
  "pools::status",
  "secrets::resolve",
  `${pool.backend}::resolve`,
  "gateway::team::pool",
  ...resets,
];
const impostors = [];
/** The port lets every session of this namespace call the page's functions. Gateway does not. */
const refusedByGateway = async (session, refusal = denied) => {
  const invocation_id = randomUUID();
  await session.until(({ seen }) => seen.length > 0);
  session.send({
    data: {},
    function_id: "gateway::pool::mode",
    invocation_id,
    namespace: "default",
    type: "invokefunction",
  });
  return await session.until(({ seen }) =>
    seen.some(
      (frame) => frame.invocation_id === invocation_id && refusal(frame.error)
    )
  );
};
for (const name of ["pools", "gateway", "secrets", pool.backend]) {
  const own = `proof::${name}::${tab}`;
  const impostor = await raw([
    announce(name, NAMESPACE),
    ...[...foreign, own].map((id) => ({ id, type: "registerfunction" })),
  ]);
  // The engine decides one connection's registrations in order. Once the last, its own handler,
  // can be called, the foreign ones before it were decided too.
  const called = ({ seen }) => {
    if (
      seen.some(
        (frame) => frame.type === "invokefunction" && frame.function_id === own
      )
    )
      return true;
    if (seen.length > 0) {
      impostor.send({
        data: {},
        function_id: own,
        invocation_id: randomUUID(),
        namespace: NAMESPACE,
        type: "invokefunction",
      });
    }
    return false;
  };
  report(
    `handler-${name === pool.backend ? "vault" : name}`,
    await impostor.until(called)
  );
  report(
    `page-closed-to-${name === pool.backend ? "vault" : name}`,
    await refusedByGateway(impostor)
  );
  impostors.push(impostor);
}
// One that never announces itself: Gateway waits for its name, then does not run the call.
const silent = await raw(
  foreign.map((id) => ({ id: `${id}-proof`, type: "registerfunction" }))
);
report("page-closed-to-unnamed", await refusedByGateway(silent, unnamed));
impostors.push(silent);
process.stdout.write("CONSOLE holding ok\n");
await line();
for (const impostor of impostors) impostor.close();
await app.shutdown();
process.exit();
