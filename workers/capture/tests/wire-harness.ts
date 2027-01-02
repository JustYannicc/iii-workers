// The device listener on loopback over the store's stand-ins, for the wire tests.
import { once } from "node:events";

import { ConfigProvider, Effect, Exit, Layer, Predicate, Scope } from "effect";

import type { Keys } from "../src/keys.ts";
import { makeListener } from "../src/listener.ts";
import { admission, settings } from "../src/settings.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

export const LOGIN = "owner@example.com";

export const startListener = async (
  env: Record<string, string> = {},
  maxStoredMib: number | "unread" = 65_536,
  keys?: Keys
) => {
  const storage = await storageServer();
  const world = storeWorld(storage.base, storage.objects);
  const scope = Effect.runSync(Scope.make());
  const configured =
    maxStoredMib === "unread"
      ? settings.layer
      : settings.of({
          cleanupInstructions: "",
          cleanupModel: "",
          transcribeNewRecordings: false,
          maxStoredMib,
          generateTitles: false,
          titleOlderNotes: false,
        });
  const worker = admission.pipe(
    Layer.provide(configured),
    Layer.provideMerge(world.layer)
  );
  const live = await Effect.runPromise(
    Layer.buildWithScope(
      Layer.merge(
        worker,
        ConfigProvider.layer(ConfigProvider.fromEnv({ env }))
      ),
      scope
    )
  );
  const server = await Effect.runPromise(
    makeListener(LOGIN, undefined, keys).pipe(Effect.provide(live))
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || Predicate.isString(address)) {
    throw new Error("the listener has no port");
  }
  return {
    close: async () => {
      server.close();
      server.closeAllConnections();
      await Effect.runPromise(Scope.close(scope, Exit.void));
      await storage.close();
    },
    claims: world.claims,
    delivery: world.delivery,
    disk: world.disk,
    itemHeader: "x-flint-item",
    port: address.port,
    queue: world.queue,
    records: world.records,
    sent: world.sent,
    server,
    storage,
  };
};
