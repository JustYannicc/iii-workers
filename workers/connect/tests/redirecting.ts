// Connect itself with an account at a service on this machine whose answers redirect, and another
// host beside it, for the tests of which redirects are followed.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";

import { Effect, Exit, Layer, Schema } from "effect";
import { call, serve } from "iii-effect";
import { onTestFinished } from "vitest";

import { registerService } from "../src/contracts.ts";
import { requestLive, requestSecretLive } from "../src/functions.ts";
import { defineService, ServiceRefused } from "../src/kit.ts";
import { registerServiceLive } from "../src/services.ts";
import type { Settings } from "../src/settings.ts";
import { connect, makeWorld } from "./harness.ts";
import { startProvider } from "./provider.ts";

export const provider = await startProvider();
export const STATUSES = [301, 302, 303, 307, 308];
/** What only the failure of a write says. */
export const UNSURE = /Nobody can tell whether the change was made/u;

/** Where it takes a request and drops the connection; an answer of `/licence` would be key material. */
const DROPPED = new Set(["/gone", "/lapsed", "/licence"]);
/** Where the first sign-in ends, with how often it is refused before nobody listens any more. */
const ENDING = new Map([
  ["/lapsed", Number.POSITIVE_INFINITY],
  // The refusal, and the one that confirms it.
  ["/lapsed-last", 2],
]);
/**
 * A server here: `/to/<status>` answers with that status and `leads` as its location, `/no/<status>`
 * refuses, `/no/<status>/later` with a Retry-After of 30 seconds, `/gone` and `/licence` drop the connection, `/half` does so in the middle of its answer,
 * `/lapsed` ends the first sign-in it gets, everywhere, and drops the connection of any other,
 * `/lapsed-last` does so too, and nobody listens any more once that sign-in was refused a second time,
 * `/large` answers with 1000 letters, anything else 200 as a page.
 */
const serverHere = async (leads: (path: string) => string) => {
  const seen: string[] = [];
  /** Those of them that carried a credential, and those that carried a body, with it. */
  const signed: string[] = [];
  const bodies: string[] = [];
  /** What kind of answer each asked for. */
  const accepts: string[] = [];
  /** Those that carried a condition of the caller's (If-Match), with it. */
  const conditions: string[] = [];
  /** The sign-in that ended, refused from then on. */
  let ended: string | undefined;
  /** How many refusals are left before nobody listens any more. */
  let left = Number.POSITIVE_INFINITY;
  const refusedOnce = () => {
    left -= 1;
    if (left === 0) {
      server.close();
    }
  };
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
      accepts.push(headers.accept ?? "");
      if (headers.authorization !== undefined) {
        signed.push(asked);
      }
      if (body !== "") {
        bodies.push(`${asked} ${body}`);
      }
      if (headers["if-match"] !== undefined) {
        conditions.push(`${asked} ${headers["if-match"]}`);
      }
      response.setHeader("content-type", "application/json");
      if (ENDING.has(url)) {
        ended ??= headers.authorization;
        left = ENDING.get(url) ?? left;
      }
      if (ended !== undefined && headers.authorization === ended) {
        response.writeHead(401, { connection: "close" }).end("{}");
        refusedOnce();
        return;
      }
      if (DROPPED.has(url)) {
        request.socket.destroy();
        return;
      }
      if (url === "/half") {
        response.writeHead(200, { "content-length": "100" });
        response.write('{"id":', () => {
          request.socket.destroy();
        });
        return;
      }
      if (url === "/large") {
        response.end(JSON.stringify("x".repeat(1000)));
        return;
      }
      const { kind, status } =
        /^\/(?<kind>to|no)\/(?<status>\d+)/u.exec(url)?.groups ?? {};
      if (kind === undefined) {
        response.setHeader("link", `<${url}>; rel=self`);
        response.end(JSON.stringify({ email: "ada@example.com", id: "u-1" }));
      } else {
        // As many services do, the body of a redirect names the address again.
        response.setHeader("content-type", "text/plain");
        if (url.endsWith("/later")) {
          response.setHeader("retry-after", "30");
        }
        if (kind === "to") {
          response.setHeader("location", leads(url));
          response.setHeader("link", `<${leads(url)}>; rel=next`);
        }
        response
          .writeHead(Number(status))
          .end(kind === "to" ? `This has been moved to ${leads(url)}.` : "");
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
  return {
    accepts,
    bodies,
    conditions,
    origin: `http://127.0.0.1:${port}`,
    seen,
    signed,
    /** From then on nobody listens at its address. */
    stop: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
};

/** Connect itself, with the account main at a service here, and another host with a sign-in page. */
export const signedIn = async (settings: Partial<Settings> = {}) => {
  const leads = { apart: new Map<string, string>(), to: "" };
  let further = "";
  const abroad = await serverHere(() => further);
  const home = await serverHere((path) => leads.apart.get(path) ?? leads.to);
  const service = {
    ...provider.service,
    api: {
      ...provider.service.api,
      base_url: home.origin,
      secret_answers: ["/licence"],
      send_headers: ["if-match"],
    },
  };
  const live = serve(registerServiceLive, requestLive, requestSecretLive).pipe(
    Layer.provideMerge(
      makeWorld({ ...settings, caller: { worker: "connect" } }).layer
    )
  );
  const run = async <A, E>(
    effect: Effect.Effect<A, E, Layer.Success<typeof live>>
  ) => await Effect.runPromiseExit(effect.pipe(Effect.provide(live)));
  // Its worker is the one that calls here: only that one gets an answer that holds key material.
  const ready = await run(
    call(registerService, service).pipe(
      Effect.andThen(connect(provider, "main", service))
    )
  );
  assert.ok(Exit.isSuccess(ready), String(ready));
  home.seen.length = 0;
  home.signed.length = 0;
  home.bodies.length = 0;
  home.accepts.length = 0;
  home.conditions.length = 0;
  return {
    abroad: {
      ...abroad,
      /** Where the other host's own redirects lead. */
      leadsTo: (to: string) => {
        further = to;
      },
    },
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
