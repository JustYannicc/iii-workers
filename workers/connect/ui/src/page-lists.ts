// Keep optional presentation fields when the page and the worker update separately.
// Struct would otherwise discard them before the page could read them.
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";
import { Connections } from "iii-effect/contract";

import {
  Account,
  listAccounts,
  listConnections,
  listServices,
} from "../../src/contracts.ts";

const app = Schema.Struct({
  ...Connections.fields,
  worker: Schema.String,
  name: Schema.optionalKey(Schema.String),
  settings: Schema.optionalKey(
    Schema.Struct({
      configuration_id: Schema.String,
      field: Schema.optionalKey(Schema.String),
    })
  ),
  status: Schema.optionalKey(
    Schema.Struct({
      state: Schema.Literals(["working", "needs_attention", "cant_check"]),
      said: Schema.optionalKey(Schema.String),
    })
  ),
});

export type Installation = typeof app.Type;

const workers = Schema.Struct({ workers: Schema.Array(app) });
export const appsForPage = {
  ...listConnections,
  output: workers,
  json: { ...listConnections.json, output: Schema.toCodecJson(workers) },
};

const accounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...Account.fields,
      display_name: Schema.optionalKey(Schema.String),
    })
  ),
});
export const accountsForPage = {
  ...listAccounts,
  output: accounts,
  json: { ...listAccounts.json, output: Schema.toCodecJson(accounts) },
};

// A newer sign-in kind must not invalidate every other service or start the wrong flow.
// Keep the suite's name, with no action, until the page knows how to start it.
const serviceList = Schema.Struct({ services: Schema.Array(Schema.Unknown) });
const hasServices = Schema.is(serviceList);
const hasKind = Schema.is(
  Schema.Struct({
    suite: Schema.String,
    suite_name: Schema.String,
    takes: Schema.String,
  })
);
const supported = new Set(["sign_in", "key", "web", "mcp"]);
const partition = (raw: typeof serviceList.Type) => {
  const unavailable: Installation[] = [];
  const services = raw.services.filter((entry) => {
    if (!hasKind(entry) || supported.has(entry.takes)) {
      return true;
    }
    unavailable.push({
      name: entry.suite_name,
      needs: [],
      status: {
        state: "cant_check",
        said: "This page doesn't support that sign-in yet.",
      },
      worker: entry.suite,
    });
    return false;
  });
  return { listed: { ...raw, services }, unavailable };
};

const services = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Struct({
      listed: listServices.json.output,
      unavailable: Schema.Array(app),
    }),
    {
      decode: SchemaGetter.transform((raw) =>
        hasServices(raw) ? partition(raw) : { listed: raw, unavailable: [] }
      ),
      encode: SchemaGetter.transform(({ listed }) => listed),
    }
  )
);

export const servicesForPage = {
  ...listServices,
  output: services,
  json: { ...listServices.json, output: services },
};
