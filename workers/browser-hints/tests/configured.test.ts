import assert from "node:assert/strict";

import { functions } from "agent-guard/contracts";
import { Effect, Layer, Schema } from "effect";
import { testLayer } from "iii-effect";
import { test } from "vitest";
import { siteHosts } from "web-sessions/contracts";

import { accounts } from "../src/accounts.ts";
import { lookup } from "../src/catalog.ts";
import { installed, refresh, services } from "../src/refresh.ts";
import { settings } from "../src/settings.ts";

const site = {
  host: "shop.example.org",
  worker: "stock",
  reads: ["stock::orders::list"],
};
const page = "https://shop.example.org/orders";
const read = {
  function_id: "stock::orders::list",
  worker: "stock",
  namespace: "default",
  standing: "reads",
  says_it_reads: false,
  decided_by: "definition",
  description: "List orders",
};

test("extra sites start empty and accept only distinct public hosts", () => {
  const decode = Schema.decodeUnknownSync(settings.schema);
  assert.deepEqual(decode({}), { extra_sites: [] });
  assert.deepEqual(decode({ extra_sites: [site] }).extra_sites, [site]);
  for (const host of [
    "*.example.org",
    "8.8.8.8",
    "localhost",
    "shop.example.org:443",
    "shop.example.org/cart",
    "https://shop.example.org",
  ]) {
    assert.throws(() => decode({ extra_sites: [{ ...site, host }] }));
  }
  assert.throws(() =>
    decode({ extra_sites: [site, { ...site, worker: "other" }] })
  );
  for (const reads of [[], ["orders"], ["stock::*"]]) {
    assert.throws(() => decode({ extra_sites: [{ ...site, reads }] }));
  }
});

const service = {
  id: "stock",
  accounts: ["example"],
  declared: {
    owner: "running",
    kind: "key",
    readers: "owner",
    one_copy: true,
  },
};
const account = {
  account: "example",
  service: "stock",
  services: ["stock"],
  status: "connected",
  proof: "proved",
  default: true,
};
const rowFor = (variant: string) => ({
  ...account,
  account: variant === "other" ? "unrelated" : "example",
  default: variant !== "secondary",
  proof: variant === "refused" ? "refused" : "proved",
  status: variant === "stale" ? "needs_sign_in" : "connected",
});
/** Whose sign-in the worker has, as Connect's records say. */
const copyOf = (variant: string) => {
  if (variant === "not handed over") {
    return {};
  }
  return {
    kept_for: variant === "handed over for another" ? "home" : "example",
  };
};

const catalog = async (variant: string) => {
  const worker = testLayer({
    name: "browser-hints",
    intercept: ({ functionId, payload }, proceed) => {
      switch (functionId) {
        case functions.id: {
          return Effect.succeed({
            mode: "default_deny",
            registry_loaded: true,
            functions: [
              {
                ...read,
                standing: variant === "denied" ? "denied_by_list" : "reads",
                needs_read_only_mark: variant === "unmarked",
              },
              {
                ...read,
                function_id: "stock::orders::cancel",
                standing: "asks",
              },
              // A write the guard leaves open, listed beside the reads and no read itself.
              {
                ...read,
                function_id: "stock::orders::create",
                description: "Create orders",
              },
            ],
          });
        }
        case installed.id: {
          return Effect.succeed({
            functions:
              variant === "missing"
                ? []
                : [
                    read.function_id,
                    "stock::orders::cancel",
                    "stock::orders::create",
                  ].map((function_id) => ({
                    function_id,
                    worker_name: "stock",
                  })),
          });
        }
        case siteHosts.id: {
          return Effect.succeed({ sites: [] });
        }
        case services.id: {
          assert.deepEqual(payload, { delivery: false });
          return Effect.succeed({
            services: [
              {
                ...service,
                declared: {
                  ...service.declared,
                  ...copyOf(variant),
                  held: variant === "held",
                  owner: variant === "stopped" ? "not_running" : "running",
                },
              },
            ],
          });
        }
        case accounts.id: {
          assert.deepEqual(payload, { delivery: false });
          return variant === "outage"
            ? proceed
            : Effect.succeed({ accounts: [rowFor(variant)] });
        }
        default: {
          return proceed;
        }
      }
    },
  });
  return await Effect.runPromise(
    refresh.pipe(
      Effect.provide(
        Layer.merge(
          settings.of({ extra_sites: variant === "disabled" ? [] : [site] }),
          worker
        )
      )
    )
  );
};

test("only a sign-in handed to its worker and an explicitly allowed stock read yield a hint", async () => {
  const index = await catalog("ready");
  const hit = lookup(index, page);
  assert.ok(hit);
  assert.match(hit.hint, /stock::orders::list/u);
  assert.doesNotMatch(hit.hint, /cancel|create|example/u);
  assert.equal(lookup(index, "https://other.shop.example.org"), undefined);
});
test.each([
  "disabled",
  "held",
  "stopped",
  "stale",
  "refused",
  "unmarked",
  "not handed over",
  "handed over for another",
  "other",
  "secondary",
  "missing",
  "denied",
  "outage",
])("configured site stays silent when %s", async (variant) => {
  const index = await catalog(variant);
  assert.equal(lookup(index, page), undefined);
});
