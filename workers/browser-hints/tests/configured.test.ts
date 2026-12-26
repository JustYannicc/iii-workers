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

const site = { host: "shop.example.org", worker: "stock" };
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
});

const service = {
  id: "stock",
  accounts: ["example"],
  declared: { owner: "running", kind: "key", readers: "owner", one_copy: true },
};
const account = {
  account: "example",
  service: "stock",
  services: ["stock"],
  status: "connected",
  proof: "proved",
  default: true,
};
const rowFor = (variant: string, asked: boolean) => {
  const row = {
    ...account,
    account: variant === "other" ? "unrelated" : "example",
    default: variant !== "secondary",
    proof: variant === "refused" ? "refused" : "proved",
    status: variant === "stale" ? "needs_sign_in" : "connected",
  };
  // Connect says how a delivery stands only in a list asked with it.
  if (!asked || variant === "unconfirmed") {
    return row;
  }
  return variant === "pending"
    ? { ...row, delivery_pending: true }
    : { ...row, delivers: true };
};

const catalog = async (variant: string) => {
  const checks: string[] = [];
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
            ],
          });
        }
        case installed.id: {
          return Effect.succeed({
            functions:
              variant === "missing"
                ? []
                : [read.function_id, "stock::orders::cancel"].map(
                    (function_id) => ({ function_id, worker_name: "stock" })
                  ),
          });
        }
        case siteHosts.id: {
          return Effect.succeed({ sites: [] });
        }
        case services.id: {
          return Effect.succeed({
            services: [
              {
                ...service,
                declared: {
                  ...service.declared,
                  held: variant === "held",
                  owner: variant === "stopped" ? "not_running" : "running",
                },
              },
            ],
          });
        }
        case accounts.id: {
          const asked = Schema.is(Schema.Struct({ service: Schema.String }))(
            payload
          );
          if (asked) {
            assert.equal(payload.service, "stock");
            checks.push("stock");
          } else {
            assert.deepEqual(payload, { delivery: false });
          }
          return variant === "outage"
            ? proceed
            : Effect.succeed({ accounts: [rowFor(variant, asked)] });
        }
        default: {
          return proceed;
        }
      }
    },
  });
  const index = await Effect.runPromise(
    refresh.pipe(
      Effect.provide(
        Layer.merge(
          settings.of({ extra_sites: variant === "disabled" ? [] : [site] }),
          worker
        )
      )
    )
  );
  return { index, checks };
};

test("only a confirmed declared delivery and an explicitly allowed stock read yield a hint", async () => {
  const { index, checks } = await catalog("ready");
  assert.deepEqual(checks, ["stock"]);
  const hit = lookup(index, page);
  assert.ok(hit);
  assert.match(hit.hint, /stock::orders::list/u);
  assert.doesNotMatch(hit.hint, /cancel|example/u);
  assert.equal(lookup(index, "https://other.shop.example.org"), undefined);
});
test.each([
  "disabled",
  "held",
  "stopped",
  "stale",
  "refused",
  "unmarked",
  "pending",
  "unconfirmed",
  "other",
  "secondary",
  "missing",
  "denied",
  "outage",
])("configured site stays silent when %s", async (variant) => {
  const { index, checks } = await catalog(variant);
  assert.equal(lookup(index, page), undefined);
  // Only a mapped service whose worker runs and whose account works is asked about its delivery.
  if (["disabled", "held", "stopped", "stale", "refused"].includes(variant)) {
    assert.deepEqual(checks, []);
  }
  if (["pending", "unconfirmed", "secondary"].includes(variant)) {
    assert.deepEqual(checks, ["stock"]);
  }
});
