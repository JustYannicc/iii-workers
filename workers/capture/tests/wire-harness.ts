// The device listener on loopback over the store's stand-ins, for the wire tests.
import { once } from "node:events";

import { Effect, Exit, Layer, Predicate, Scope } from "effect";

import { makeListener } from "../src/listener.ts";
import { storageServer, storeWorld } from "./store-stand-ins.ts";

export const LOGIN = "owner@example.com";

export const startListener = async () => {
  const storage = await storageServer();
  const world = storeWorld(storage.base, storage.objects);
  const scope = Effect.runSync(Scope.make());
  const live = await Effect.runPromise(
    Layer.buildWithScope(world.layer, scope)
  );
  const server = await Effect.runPromise(
    makeListener(LOGIN).pipe(Effect.provide(live))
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
    itemHeader: "x-flint-item",
    port: address.port,
    records: world.records,
    server,
    storage,
  };
};
