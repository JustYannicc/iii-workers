// No span connect makes, nor Effect's HTTP client under it, records an address a service chose,
// a plain path, a redirect's path or query, or a sign-in code's id: a request whose URL is not a
// template is traced by its method and status alone, and one by code by its template.
import assert from "node:assert/strict";

import { Effect, Exit, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { waitFor } from "iii-effect";
import { onTestFinished, test } from "vitest";

import { services } from "../src/accounts.ts";
import { send } from "../src/api.ts";
import { suites } from "../src/kit.ts";
import { PinSignIns } from "../src/pin-sign-in.ts";
import type { PinState } from "../src/pin-sign-in.ts";
import { defaults, settings } from "../src/settings.ts";
import { makeWorld, open } from "./harness.ts";
import {
  LIST,
  LISTED_HOST,
  recordingTracer,
  sendToListed,
} from "./listed-world.ts";
import { CODE, describePin, PIN_ID, startPinStandIn } from "./pin-stand-in.ts";

const URL_ATTRIBUTES = [
  "url.full=",
  "url.path=",
  "url.query=",
  "server.address=",
];

/** Whether any recorded span name or attribute holds one of these. */
const holdsAny = (traced: readonly string[], values: readonly string[]) =>
  traced.filter((each) => values.some((value) => each.includes(value)));

test("a request to a listed server, and the list read for it, leave no address, path or query in a span", async () => {
  const { traced, tracer } = recordingTracer();
  const exit = await sendToListed(
    "/library/sections/secret-section?token=q-secret",
    (url) =>
      url.hostname === "clients.plex.tv"
        ? Response.json(LIST)
        : Response.json({ ok: true }),
    tracer
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // Each exchange is traced: by its method alone.
  assert.ok(traced.includes("span GET (client)"), traced.join("\n"));
  assert.deepEqual(
    holdsAny(traced, [
      LISTED_HOST,
      "plex.direct",
      "secret-section",
      "q-secret",
      "clients.plex.tv",
      "/api/v2/resources",
      "includeHttps",
      ...URL_ATTRIBUTES,
    ]),
    []
  );
});

test("a redirect a request follows is traced with neither its address nor its path or query", async () => {
  const { traced, tracer } = recordingTracer();
  const urls: string[] = [];
  const fetch = async (input: string | URL | Request) => {
    await Promise.resolve();
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    return url.includes("/moved/")
      ? Response.json({ ok: true })
      : new Response(null, {
          headers: { location: "/moved/secret-path?token=q-secret" },
          status: 302,
        });
  };
  const service = suites.google({
    base_url: "https://example.com",
    id: "gmail",
    name: "Gmail",
    scopes: [],
  });
  const exit = await Effect.runPromiseExit(
    send(service, Redacted.make("a-token-long-enough"), {
      method: "GET",
      path: "/gmail/v1/users/me/messages/plain-path-value",
    }).pipe(
      Effect.withTracer(tracer),
      Effect.provide(
        Layer.merge(
          FetchHttpClient.layer.pipe(
            Layer.provide(Layer.succeed(FetchHttpClient.Fetch, fetch))
          ),
          settings.of(defaults)
        )
      )
    )
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  // The redirect was followed: two requests went out.
  assert.equal(urls.length, 2, urls.join("\n"));
  assert.ok(traced.includes("span GET (client)"), traced.join("\n"));
  assert.ok(
    traced.includes("http.response.status_code=200"),
    traced.join("\n")
  );
  assert.deepEqual(
    holdsAny(traced, [
      "secret-path",
      "q-secret",
      "plain-path-value",
      "example.com",
      ...URL_ATTRIBUTES,
    ]),
    []
  );
});

test("a sign-in by code asks for its code by the template, never the code's id or the code", async () => {
  const stand = await startPinStandIn();
  const world = open(makeWorld());
  onTestFinished(async () => {
    await world.close();
    await stand.close();
  });
  const plex = describePin(stand.url);
  const { traced, tracer } = recordingTracer();
  const exit = await world.run(
    Effect.gen(function* signingIn() {
      yield* services.set(plex.id, plex);
      const signIns = yield* PinSignIns;
      const id = yield* signIns.begin(plex, "home");
      stand.confirmed = true;
      let state: PinState | undefined;
      yield* waitFor(
        "the sign-in by code to finish",
        signIns.state(id).pipe(
          Effect.map((now) => {
            state = now;
            return now?._tag !== "Waiting";
          })
        ),
        { seen: () => state }
      );
      return state;
    }).pipe(Effect.withTracer(tracer))
  );
  assert.ok(Exit.isSuccess(exit), String(exit));
  assert.equal(exit.value?._tag, "Done", JSON.stringify(exit.value));
  const text = traced.join("\n");
  // The code was asked for, and the ask was traced by the description's template.
  assert.ok(text.includes("span POST /api/v2/pins (client)"), text);
  assert.ok(text.includes("span GET /api/v2/pins/{id} (client)"), text);
  assert.deepEqual(
    holdsAny(traced, [`/pins/${PIN_ID}`, `code=${CODE}`, ...URL_ATTRIBUTES]),
    []
  );
});
