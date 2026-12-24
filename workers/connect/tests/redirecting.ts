// Connect itself with an account at a service on this machine whose answers redirect, and another
// host beside it, for the tests of which redirects are followed.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Layer, Schema } from "effect";
import { serve } from "iii-effect";
import { onTestFinished } from "vitest";

import { requestLive } from "../src/functions.ts";
import { defineService, ServiceRefused } from "../src/kit.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

export const provider = await startProvider();
export const STATUSES = [301, 302, 303, 307, 308];
/** What only the failure of a write says. */
export const UNSURE = /Nobody can tell whether the change was made/u;

/** A server here: `/to/<status>` redirects to `leads`, anything else answers 200 as a page. */
const serverHere = async (leads: (path: string) => string) => {
  const seen: string[] = [];
  /** Those of them that carried a credential, and those that carried a body, with it. */
  const signed: string[] = [];
  const bodies: string[] = [];
  const server = createServer((request, response) => {
    const { headers, method = "", url = "" } = request;
    const asked = `${method} ${url}`;
    let body = "";
    request.setEncoding("utf-8");
    request.on("data", (chunk) => {
      body += String(chunk);
    });
    request.on("end", () => {
      seen.push(asked);
      if (headers.authorization !== undefined) {
        signed.push(asked);
      }
      if (body !== "") {
        bodies.push(`${asked} ${body}`);
      }
      response.setHeader("content-type", "application/json");
      const status = /^\/to\/(?<status>\d+)/u.exec(url)?.groups?.status;
      if (status === undefined) {
        response.end(JSON.stringify({ email: "ada@example.com", id: "u-1" }));
      } else {
        response.writeHead(Number(status), { location: leads(url) }).end();
      }
    });
  }).listen(0, "127.0.0.1");
  onTestFinished(() => {
    server.close();
  });
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(
    Schema.Struct({ port: Schema.Int })
  )(server.address());
  return { bodies, origin: `http://127.0.0.1:${port}`, seen, signed };
};

/** Connect itself, with the account main at a service here, and another host with a sign-in page. */
export const signedIn = async () => {
  const leads = { apart: new Map<string, string>(), to: "" };
  const abroad = await serverHere(() => "");
  const home = await serverHere((path) => leads.apart.get(path) ?? leads.to);
  const service = {
    ...provider.service,
    api: { ...provider.service.api, base_url: home.origin },
  };
  const live = serve(requestLive).pipe(
    Layer.provideMerge(makeWorld({ caller: { worker: "connect" } }).layer)
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => await Effect.runPromiseExit(effect.pipe(Effect.provide(live)));
  const ready = await run(connect(provider, "main", service));
  assert.ok(Exit.isSuccess(ready), String(ready));
  home.seen.length = 0;
  home.signed.length = 0;
  home.bodies.length = 0;
  return {
    abroad,
    home,
    kit: defineService(service),
    /** Where the service's redirects lead from now on; `apart`, by path, those that lead elsewhere. */
    leadsTo: (to: string, apart: Readonly<Record<string, string>> = {}) => {
      leads.to = to;
      leads.apart = new Map(Object.entries(apart));
    },
    run,
  };
};

/** The refusal a call ended in. */
export const refusalOf = <A, E>(exit: Exit.Exit<A, E>) => {
  assert.ok(Exit.isFailure(exit), "expected a failure");
  const [reason] = exit.cause.reasons;
  assert.ok(reason?._tag === "Fail", String(exit));
  assert.ok(reason.error instanceof ServiceRefused, String(reason.error));
  return reason.error;
};
