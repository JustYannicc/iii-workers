import type { Area } from "../types.ts";

export const area: Area = {
  title: "Platform and driver packages",
  rows: [
    {
      id: "effect-platform-cloudflare",
      capability:
        "`@effect/platform-cloudflare` (`CloudflareWorkflowEngine`, `CloudflareCluster`, `CloudflarePersistedQueue`, `CloudflareTracer`), `@effect/sql-d1`, `@effect/sql-sqlite-do`",
      onIii:
        "Backends that exist only inside a Cloudflare Worker: one Durable Object per workflow execution, entity or queue, spans in Cloudflare's own trace, and D1 or a Durable Object's SQLite as the database. A worker here runs on Node and has none of those bindings; the Workflows, Storage and SQL rows say what stands in for each on iii.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        unverified:
          "None of these packages is installed here and none was run; the module headers of `CloudflareWorkflowEngine`, `CloudflareCluster`, `CloudflarePersistedQueue`, `CloudflareTracer`, `D1Client` and the Durable Object `SqliteClient` were read in the published 4.2.1 packages.",
      },
    },
    {
      id: "effect-platform-browser",
      capability:
        "`@effect/platform-browser` (`IndexedDb`, `BrowserKeyValueStore`, `BrowserPersistence`, `BrowserWorker`, `Clipboard`, `Geolocation`), `@effect/sql-sqlite-wasm`, `WebSdk` from `@effect/opentelemetry`",
      onIii:
        "Browser APIs and browser storage, which a worker on Node does not have. The browser a worker reaches is a function's view: one HTML file with its scripts inline that calls the worker's functions through `iiiView()`, and nothing here bundles Effect into one.",
      backedBy: "nothing",
      adapter: "none",
      status: "does-not-fit",
      evidence: {
        source: [
          "packages/iii-effect/README.md",
          "workers/greeter/views/greet.html",
        ],
        unverified:
          "Neither `@effect/platform-browser` nor `@effect/sql-sqlite-wasm` is installed here; their module lists were read in the published 4.2.1 packages, and no view was built with them.",
      },
    },
  ],
};
