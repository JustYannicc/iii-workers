// Keep optional presentation fields when the page and the worker update separately.
// Struct would otherwise discard them before the page could read them.
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import {
  KeptMcpClient,
  ListedAccount,
  mcpClientsShown,
  listAccounts,
  listConnections,
  listServices,
  stepsList,
} from "../../src/contracts.ts";

export type Installation =
  (typeof listConnections.output.Type)["workers"][number];

// Read only the optional display names beside the contract. Keep the contract's
// validation of the service, account and status, including their order.
const stepNames = Schema.Struct({
  services: Schema.Array(
    Schema.Struct({
      accounts: Schema.Array(
        Schema.Struct({ display_name: Schema.optionalKey(Schema.String) })
      ),
    })
  ),
});
const hasStepNames = Schema.is(stepNames);
const stepAnswers = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Struct({
      listed: stepsList.json.output,
      names: stepNames,
    }),
    {
      decode: SchemaGetter.transform((raw) => ({
        listed: raw,
        names: hasStepNames(raw) ? raw : { services: [] },
      })),
      encode: SchemaGetter.transform(({ listed }) => listed),
    }
  )
);
export const stepsForPage = {
  ...stepsList,
  output: stepAnswers,
  json: { ...stepsList.json, output: stepAnswers },
};

export const withStepNames = ({ listed, names }: typeof stepAnswers.Type) => ({
  services: listed.services.map((service, index) => ({
    ...service,
    accounts: service.accounts.map((account, position) => ({
      ...account,
      ...names.services[index]?.accounts[position],
    })),
  })),
});

const accounts = Schema.Struct({
  accounts: Schema.Array(
    Schema.Struct({
      ...ListedAccount.fields,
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
  return {
    listed: { ...raw, services },
    unavailable: { workers: unavailable },
  };
};

const services = Schema.Unknown.pipe(
  Schema.decodeTo(
    Schema.Struct({
      listed: listServices.json.output,
      unavailable: listConnections.json.output,
    }),
    {
      decode: SchemaGetter.transform((raw) =>
        hasServices(raw)
          ? partition(raw)
          : { listed: raw, unavailable: { workers: [] } }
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

// An older server omits the address. Keep its rows available for Revoke even
// when a newer server reports an endpoint the page doesn't understand.
const { id, label, made } = KeptMcpClient.fields;
const agentList = Schema.Union([
  mcpClientsShown.json.output,
  Schema.Struct({ clients: Schema.Array(Schema.Struct({ id, label, made })) }),
]);
export const agentsForPage = {
  ...mcpClientsShown,
  output: agentList,
  json: { ...mcpClientsShown.json, output: agentList },
};
