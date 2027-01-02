// The inputs to Connections, with all the workers installed together. Check each
// description, since a rejected member of a suite leaves the rest looking fine.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { ConfigProvider, Deferred, Effect, Exit, Layer, Schema } from "effect";
import { onTestFinished, test } from "vitest";

import {
  Connections,
  servedConnections,
  CurrentInvocation,
  implement,
  serve,
  testLayer,
} from "../packages/iii-effect/src/index.ts";
import { IIIWorker } from "../packages/iii-effect/src/service.ts";
import { websites } from "../workers/audible/src/web.ts";
import { description as aws } from "../workers/aws/src/connect.ts";
import { functionsList, workersList } from "../workers/connect/src/callees.ts";
import { listConnectionsLive } from "../workers/connect/src/connections-list.ts";
import { registerService } from "../workers/connect/src/contracts.ts";
import { PinnedOwners } from "../workers/connect/src/service-owners.ts";
import {
  listServicesLive,
  registerServiceLive,
} from "../workers/connect/src/services.ts";
import { stepsListLive } from "../workers/connect/src/steps-manage.ts";
import { StockConnections } from "../workers/connect/src/stock-connections.ts";
import { workerSteps } from "../workers/connect/src/worker-steps.ts";
import { makeWorld, open } from "../workers/connect/tests/harness.ts";
import {
  registerOnce,
  servicesOf as networks,
} from "../workers/messages-bridges/src/registration.ts";
import {
  CONTRACT,
  register as registerSite,
} from "../workers/web-sessions/src/contracts.ts";
import { hasLogo } from "./connection-logos.ts";
import { servicesOf } from "./connection-sources.ts";
import { tsFiles } from "./contract-imports.ts";
import { callsIn, pathOf } from "./source-tree.ts";

const root = path.join(import.meta.dirname, "../workers");
const manifest = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({ connections: Connections, name: Schema.String })
  )
);
const installed = readdirSync(root, { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(path.join(root, entry.name, "package.json"))
  )
  .map(({ name }) => name)
  .toSorted()
  .map((name) => {
    const dir = path.join(root, name);
    const { connections, name: worker } = manifest(
      readFileSync(path.join(dir, "package.json"), "utf-8")
    );
    assert.equal(worker, name);
    return { connections, dir, worker };
  });

// servicesOf sees exported kits. A second, private kit could disappear while
// its worker still has a row. Check the source count independently, including
// direct registrations. A factory can produce more than one kit.
const checkCoverage = (dir: string, worker: string, count: number) => {
  const calls = tsFiles(path.join(dir, "src")).flatMap((file) => {
    const text = readFileSync(file, "utf-8");
    return /defineService|defineSite|registerService|optIn/u.test(text)
      ? callsIn(text, file)
      : [];
  });
  const definitions = calls.filter(
    ({ callee, args }) =>
      callee === "defineService" ||
      (worker !== "connect" &&
        callee === "call" &&
        pathOf(args[0])?.at(-1) === "registerService")
  );
  // One definition in Google Health is a factory. Each opt-in member is
  // a separate description. A new factory needs its own count here.
  const factory =
    worker === "google-health"
      ? calls.filter(({ callee }) => callee === "optIn").length - 1
      : 0;
  assert.equal(
    count,
    definitions.length + factory,
    `${worker}: service descriptions differ from the source`
  );
  return calls.some(({ callee }) => callee === "defineSite");
};

const bridge = "messages-bridges";
const engine = Layer.mergeAll(
  serve(
    implement(workersList, () =>
      Effect.succeed({
        workers: installed.map(({ worker }) => ({
          name: worker,
          status: "connected",
        })),
      })
    ),
    implement(functionsList, () =>
      Effect.succeed({
        functions: [
          { function_id: workerSteps(bridge).step.id, worker_name: bridge },
        ],
      })
    )
  ),
  // Give each layer its own name on the same in-memory engine.
  ...installed.map(({ connections, worker }) =>
    servedConnections(connections).pipe(
      Layer.provide(
        Layer.effect(
          IIIWorker,
          IIIWorker.pipe(
            Effect.map((engineWorker) => ({ ...engineWorker, name: worker }))
          )
        )
      )
    )
  )
);

type Description = typeof registerService.input.Type;

// Audible registers its website from a private kit. Take the description it
// actually sends, alongside the exported app kit.
const audibleSite = Effect.gen(function* site() {
  const sent = yield* Deferred.make<Description>();
  const endpoints = serve(
    implement(registerSite, ({ id }) =>
      Effect.succeed({ contract: CONTRACT, site: id })
    ),
    implement(registerService, (given) =>
      Deferred.succeed(sent, given).pipe(
        Effect.as({ service: given.id, sign_in_url: "" })
      )
    )
  );
  return yield* Deferred.await(sent).pipe(
    Effect.provide(
      websites.pipe(
        Layer.provide(endpoints),
        Layer.provide(testLayer({ name: "audible" }))
      )
    )
  );
});

const decode = Schema.decodeUnknownSync(registerService.input);
const register = (worker: string, description: Description) =>
  registerServiceLive.handler(decode(description)).pipe(
    Effect.provideService(CurrentInvocation, {
      caller: { worker, function: undefined, invocation: undefined },
      functionId: registerService.id,
      invocationId: "test",
      recognised: Effect.succeed("recognised" as const),
      within: undefined,
    })
  );

const stepServices = networks([
  { network: "whatsapp" },
  { network: "twitter" },
  { network: "signal" },
]);

test("every declared sign-in reaches the page with its owner, including each suite member", async () => {
  const { run, close } = open(makeWorld({ owner_reads: ["home-assistant"] }));
  onTestFinished(close);
  const groups = await Promise.all(
    installed.map(async ({ dir, worker }) => ({
      dir,
      worker,
      descriptions: await servicesOf(dir),
    }))
  );
  const exit = await run(
    Effect.gen(function* coverage() {
      const { workers } = yield* listConnectionsLive.handler({});
      assert.deepEqual(
        workers.map(({ worker, needs }) => ({ worker, needs })),
        installed.map(({ worker, connections }) => ({
          worker,
          needs: connections.needs,
        }))
      );
      const expected = new Map<string, string>();
      const byHand = new Set<string>();
      for (const { dir, worker, descriptions } of groups) {
        const offered: Description[] = [...descriptions];
        if (worker === "aws") {
          offered.push(aws);
        }
        if (worker === "audible") {
          offered.push(yield* audibleSite);
        }
        if (checkCoverage(dir, worker, offered.length)) {
          byHand.add(worker);
        }
        for (const service of offered) {
          if (service.auth.type === "web_session") {
            byHand.add(worker);
          }
          assert.ok(!expected.has(service.id), service.id);
          expected.set(service.id, worker);
          const result = yield* register(worker, service).pipe(Effect.exit);
          assert.ok(Exit.isSuccess(result), `${service.id} ${String(result)}`);
        }
      }
      assert.equal(stepServices.length, 3);
      for (const network of stepServices) {
        const answer = yield* registerOnce(network).pipe(
          Effect.provide(
            serve(
              implement(registerService, (given) => register(bridge, given))
            )
          )
        );
        assert.deepEqual(answer, { outcome: "registered" });
      }
      const { services } = yield* listServicesLive.handler({});
      const steps = yield* stepsListLive.handler({});
      // Whatever registered it, and however, every row has a logo, as has every worker's own row
      // and each of iii's workers connect has a row for.
      const stock = yield* StockConnections;
      const pages = new Map(
        groups.flatMap(({ descriptions }) =>
          descriptions.map(({ id, vendor_site }) => [id, vendor_site] as const)
        )
      );
      assert.deepEqual(
        [
          ...services.map(({ id }) => id),
          ...steps.services.map(({ id }) => id),
          ...workers.flatMap(({ needs, worker }) =>
            needs.length > 0 ? [worker] : []
          ),
          ...stock.keys(),
        ].filter((id) => !hasLogo({ id, vendor_site: pages.get(id) })),
        []
      );
      assert.equal(services.length, expected.size);
      assert.equal(steps.services.length, stepServices.length);
      assert.deepEqual(
        new Map(services.map(({ id, owner }) => [id, owner])),
        expected
      );
      assert.deepEqual(
        new Map(steps.services.map(({ id, worker }) => [id, worker])),
        new Map(stepServices.map(({ id }) => [id, bridge]))
      );
      const owners = new Set([
        ...services.map(({ owner }) => owner),
        ...steps.services.map(({ worker }) => worker),
      ]);
      const unmatched = workers.filter(
        ({ needs, worker }) =>
          (needs.includes("account") || needs.includes("sign_in_by_hand")) &&
          !owners.has(worker)
      );
      assert.deepEqual(unmatched, []);
      for (const { worker, needs } of workers) {
        if (byHand.has(worker)) {
          assert.ok(needs.includes("sign_in_by_hand"), worker);
        }
        if (owners.has(worker)) {
          assert.ok(needs.includes("account"), worker);
        }
      }
    }).pipe(
      // A website beside an API of the same worker: whoever runs the engine pins its name, as the
      // worker's README says.
      Effect.provideService(PinnedOwners, { "zoho-people-web": "zoho-people" }),
      Effect.provide(
        engine.pipe(
          Layer.provide(
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} }))
          )
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
});
