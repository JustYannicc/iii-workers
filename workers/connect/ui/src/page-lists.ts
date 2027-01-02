// Keep optional presentation fields when the page and the worker update separately.
// Struct would otherwise discard them before the page could read them.
import * as Schema from "effect/Schema";
import * as SchemaGetter from "effect/SchemaGetter";

import {
  KeptMcpClient,
  ListedAccount,
  WentBack,
  MAX_WENT_BACK,
  listAccounts,
  McpDoorEndpoint,
  mcpClientsShown,
  listConnections,
  listServices,
  stepsList,
} from "../../src/contracts.ts";

export type Installation =
  (typeof listConnections.output.Type)["workers"][number];
/** A command-line tool that uses a connected account. */
export type ToolInUse = NonNullable<
  (typeof listConnections.output.Type)["tools"]
>[number];

// Read only the optional fields beside the contract: names, when an account was last checked, and
// which reason it is. Keep the contract's
// validation of the service, account and status, including their order.
const stepNames = Schema.Struct({
  services: Schema.Array(
    Schema.Struct({
      accounts: Schema.Array(
        Schema.Struct({
          checked_at: Schema.optionalKey(Schema.String),
          display_name: Schema.optionalKey(Schema.String),
          reason_key: Schema.optionalKey(Schema.String),
        })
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

// Decode both kinds before selecting ordinary accounts. The steps list owns
// worker-driven sign-ins and their actions.
const [ordinary, step] = ListedAccount.members;
// A newer service may explain a change by a name this page doesn't know yet.
// Keep the rest of the entry, including the two answers and the exact time.
const [saved, unreadable] = ordinary.fields.agents_way.schema.members;
const pageChange = Schema.Struct({
  ...WentBack.fields,
  what: Schema.Array(Schema.NonEmptyString).check(Schema.isMinLength(1)),
});
const pageChoice = Schema.Struct({
  ...saved.fields,
  went_back: Schema.optionalKey(
    Schema.Array(pageChange).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(MAX_WENT_BACK)
    )
  ),
});
const pageAccount = Schema.Struct({
  ...ordinary.fields,
  agents_way: Schema.optionalKey(Schema.Union([pageChoice, unreadable])),
  display_name: Schema.optionalKey(Schema.String),
});
export type PageAccount = typeof pageAccount.Type;
const accounts = Schema.Struct({
  accounts: Schema.Array(Schema.Union([pageAccount, step])),
}).pipe(
  Schema.decodeTo(Schema.Struct({ accounts: Schema.Array(pageAccount) }), {
    decode: SchemaGetter.transform((listed) => ({
      accounts: listed.accounts.filter(
        (row): row is PageAccount => row.services !== undefined
      ),
    })),
    encode: SchemaGetter.passthroughSubtype(),
  })
);
export const accountsForPage = {
  ...listAccounts,
  output: accounts,
  json: { ...listAccounts.json, output: accounts },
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
type SignInKind =
  (typeof listServices.output.Type)["services"][number]["takes"];
const supported = {
  key: true,
  mcp: true,
  mcp_client: true,
  sign_in: true,
  web: true,
} satisfies Record<SignInKind, true>;
const partition = (raw: typeof serviceList.Type) => {
  const unavailable: Installation[] = [];
  const services = raw.services.filter((entry) => {
    if (!hasKind(entry) || Object.hasOwn(supported, entry.takes)) {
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

// An older server omits where a key is made, and one before it the address. Keep its rows for
// Revoke, and what it does say, even when a newer server reports what the page doesn't understand.
const { id, label, made, own } = KeptMcpClient.fields;
// The limit stays with the row: without it a key held to a list would look like one for everything.
const functions = Schema.optional(Schema.Array(Schema.String));
const rows = Schema.Array(Schema.Struct({ functions, id, label, made, own }));
const agentList = Schema.Union([
  mcpClientsShown.json.output,
  Schema.Struct({ clients: rows, endpoint: McpDoorEndpoint }),
  Schema.Struct({ clients: rows }),
]);
export const agentsForPage = {
  ...mcpClientsShown,
  output: agentList,
  json: { ...mcpClientsShown.json, output: agentList },
};
