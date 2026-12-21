// CloakHQ's two reads over a stand-in HTTP client: what is asked, and what counts as an answer.
import assert from "node:assert/strict";

import { ConfigProvider, Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { test } from "vitest";

import {
  CLOAKHQ_ORIGIN,
  CloakHQ,
  layer,
  usableOrigin,
} from "../src/cloakhq.ts";
import { CLOAKHQ_SIGNING_KEY } from "../src/manifest.ts";

/** The service itself, as a handler would yield it. */
const cloakhq = Effect.gen(function* service() {
  return yield* CloakHQ;
});

interface Seen {
  url: string;
  platform: string | undefined;
  authorization: string | undefined;
}

const over = (
  answer: (url: string) => Response,
  env: Record<string, string> = {}
) => {
  const seen: Seen[] = [];
  const client = HttpClient.make((request) => {
    seen.push({
      authorization: request.headers.authorization,
      platform: request.headers["x-platform"],
      url: request.url,
    });
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, answer(request.url))
    );
  });
  const provided = layer.pipe(
    Layer.provide(Layer.succeed(HttpClient.HttpClient)(client)),
    Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(env)))
  );
  return { provided, seen };
};

test("latest asks with the platform and no key, and takes only a version", async () => {
  const { provided, seen } = over(() =>
    Response.json({ version: "159.0.8154.58.1" })
  );
  const version = await Effect.runPromise(
    cloakhq
      .pipe(Effect.flatMap((c) => c.latest("linux-x64")))
      .pipe(Effect.provide(provided))
  );
  assert.equal(version, "159.0.8154.58.1");
  assert.deepEqual(seen, [
    {
      authorization: undefined,
      platform: "linux-x64",
      url: `${CLOAKHQ_ORIGIN}/api/download/version`,
    },
  ]);
  const odd = over(() => Response.json({ version: "../../etc" }));
  const refused = await Effect.runPromise(
    Effect.flip(
      cloakhq.pipe(Effect.flatMap((c) => c.latest("linux-x64")))
    ).pipe(Effect.provide(odd.provided))
  );
  assert.equal(refused.step, "latest");
});

test("a manifest is SHA256SUMS and its .sig under the version's release, and a refusal keeps only its status", async () => {
  const { provided, seen } = over((url) =>
    url.endsWith(".sig")
      ? new Response("c2ln")
      : new Response("version=1.2.3.4\n")
  );
  const fetched = await Effect.runPromise(
    cloakhq
      .pipe(Effect.flatMap((c) => c.manifest("1.2.3.4")))
      .pipe(Effect.provide(provided))
  );
  assert.equal(Buffer.from(fetched.manifest).toString(), "version=1.2.3.4\n");
  assert.equal(fetched.signature, "c2ln");
  assert.deepEqual(
    seen.map((s) => s.url),
    [
      `${CLOAKHQ_ORIGIN}/releases/pro/chromium-v1.2.3.4/SHA256SUMS`,
      `${CLOAKHQ_ORIGIN}/releases/pro/chromium-v1.2.3.4/SHA256SUMS.sig`,
    ]
  );
  const missing = over(() => new Response("gone", { status: 404 }));
  const refused = await Effect.runPromise(
    Effect.flip(
      cloakhq.pipe(Effect.flatMap((c) => c.manifest("1.2.3.4")))
    ).pipe(Effect.provide(missing.provided))
  );
  assert.deepEqual(
    { status: refused.status, step: refused.step },
    { status: 404, step: "manifest" }
  );
});

test("the origin and signing key come from the environment, defaulting to CloakHQ's", async () => {
  const defaults = over(() => Response.json({}));
  const pinned = await Effect.runPromise(
    cloakhq.pipe(Effect.provide(defaults.provided))
  );
  assert.equal(pinned.origin, CLOAKHQ_ORIGIN);
  assert.equal(pinned.signingKey, CLOAKHQ_SIGNING_KEY);
  const mirrorKey = Buffer.alloc(32, 7).toString("base64");
  const mirror = over(() => Response.json({}), {
    CLOAKBROWSER_ORIGIN: "http://127.0.0.1:8123/",
    CLOAKBROWSER_SIGNING_KEY: mirrorKey,
    CLOAKBROWSER_VERSION: "159.0.8154.58.1",
  });
  const set = await Effect.runPromise(
    cloakhq.pipe(Effect.provide(mirror.provided))
  );
  assert.equal(set.origin, "http://127.0.0.1:8123");
  assert.equal(set.signingKey, mirrorKey);
  assert.equal(set.pinned, "159.0.8154.58.1");
  // Blank is unset.
  const blank = over(() => Response.json({}), {
    CLOAKBROWSER_ORIGIN: " ",
    CLOAKBROWSER_SIGNING_KEY: "",
  });
  const unset = await Effect.runPromise(
    cloakhq.pipe(Effect.provide(blank.provided))
  );
  assert.equal(unset.origin, CLOAKHQ_ORIGIN);
  assert.equal(unset.pinned, "");
  // A key that is no Ed25519 key, or a version that is none, stops the worker.
  const wrongs = [
    { CLOAKBROWSER_SIGNING_KEY: "a2V5" },
    { CLOAKBROWSER_VERSION: "latest" },
    { CLOAKBROWSER_ORIGIN: "http://mirror.example.com" },
  ];
  const exits = await Promise.all(
    wrongs.map(
      async (env) =>
        await Effect.runPromiseExit(
          cloakhq.pipe(
            Effect.provide(over(() => Response.json({}), env).provided)
          )
        )
    )
  );
  for (const [index, exit] of exits.entries()) {
    assert.equal(exit._tag, "Failure", JSON.stringify(wrongs[index]));
  }
});

test("only https, or http on loopback, without a user, query or fragment, is an origin", () => {
  assert.equal(
    usableOrigin("https://cloakbrowser.dev"),
    "https://cloakbrowser.dev"
  );
  assert.equal(usableOrigin("http://localhost:9000/"), "http://localhost:9000");
  assert.equal(usableOrigin("http://mirror.example.com"), undefined);
  const withUser = new URL("https://cloakbrowser.dev");
  withUser.username = "someone";
  assert.equal(usableOrigin(withUser.href), undefined);
  assert.equal(usableOrigin("https://cloakbrowser.dev/?x=1"), undefined);
  assert.equal(usableOrigin("file:///etc"), undefined);
  assert.equal(usableOrigin("not a url"), undefined);
});
