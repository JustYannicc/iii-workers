// What connect::clients::list answers of a suite's OAuth clients (oauth-clients.ts): one row per
// client, with the accounts signed in with it, and one row for a suite with none, saying whether it
// still needs one. A secret is never in a row, only whether one was set.
import { Effect, Option } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  accountsOf,
  appMembers,
  membersOfApp,
  takenNames,
  publicUrl,
  services,
  signsInAt,
  suiteName,
  suiteOf,
} from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { agentsClientHow, appSuite } from "./apart.ts";
import { callbackUri, configuredBase } from "./callback.ts";
import { hasConsentPage, listClients } from "./contracts.ts";
import type { OAuthService } from "./contracts.ts";
import { serviceRejected } from "./failures.ts";
import {
  asSuite,
  boundTo,
  clientServes,
  clientsOf,
  pickFor,
} from "./oauth-clients.ts";
import type { Client, Clients } from "./oauth-clients.ts";
import { Operator } from "./operator.ts";
import { ownPlace } from "./place.ts";
import { say, suiteNameOf } from "./said.ts";
import { settings } from "./settings.ts";
import { firstSignIns } from "./sign-in-plan.ts";
import { atSite, isSite } from "./sites.ts";
import type { Place } from "./sites.ts";

type Row = (typeof listClients.output.Type.clients)[number];

/** A planned address is for setup only. It never selects the callback for a sign-in. */
export const redirects = Effect.gen(function* redirects() {
  const next = configuredBase(
    (yield* settings.get).next_public_url,
    (yield* Operator).signInHereLoopback
  );
  const active = { redirect_uri: callbackUri(yield* publicUrl) };
  return Option.isSome(next)
    ? { ...active, next_redirect_uri: callbackUri(next.value) }
    : active;
});

export const recordedRedirect = (
  active: string,
  recorded: string | undefined
) => {
  if (recorded === undefined) {
    return {};
  }
  const setup = { registered_redirect_uri: recorded };
  return recorded === active
    ? setup
    : { ...setup, redirect_changed: true as const };
};

const stateWithout = (registers: boolean) =>
  registers ? ("registers_itself" as const) : ("needed" as const);

/** The accounts of a suite bound to a client, by label. */
export const boundAccounts = (
  view: Clients,
  client: Client,
  records: readonly AccountRecord[],
  service: OAuthService | undefined
) => [
  // One label for each: an account and those kept apart from it share theirs.
  ...new Set(
    records.flatMap((record) => {
      const address =
        service !== undefined &&
        record.signed_in_at === undefined &&
        record.client_ref === undefined
          ? signsInAt(atSite(service, record.site).auth)
          : undefined;
      return boundTo(asSuite(view, record.service), client, record, address)
        ? [record.account]
        : [];
    })
  ),
];

/** Recover only the site's value, including for clients saved before they had names. */
const clientSite = (
  service: OAuthService | undefined,
  binding: string | undefined,
  place: Place
) => {
  if (service?.site === undefined || binding === undefined) {
    return {};
  }
  const template = signsInAt(service.auth);
  const marker = "{site}";
  const start = template.indexOf(marker);
  if (start === -1) {
    return {};
  }
  // The issuer and token endpoint can both contain the same placeholder.
  const copies = template.split(marker).length - 1;
  const width = marker.length + (binding.length - template.length) / copies;
  const site = binding.slice(start, start + width);
  return isSite(service, site, place) &&
    signsInAt(atSite(service, site).auth) === binding
    ? { site }
    : {};
};

/** How a suite's app gets a client for agents, where it may be given one here. */
export const agentsClientHere = (suite: string) =>
  Operator.pipe(
    Effect.map(({ agentSignIn }) =>
      agentSignIn ? agentsClientHow(suite) : undefined
    )
  );

/** What a row says of its client for agents, nothing where it may have none here. */
const agentsShown = (
  { agents }: Client,
  how: string | undefined
): Pick<Row, "agents"> => {
  if (how === undefined) {
    return {};
  }
  return {
    agents:
      agents === undefined
        ? { how, secret_set: false }
        : {
            client_id: agents.client_id,
            how,
            secret_set: agents.client_secret !== undefined,
          },
  };
};

/** A suite's rows: one per client, the default first, or the suite's own when it has none. */
const suiteRows = (
  members: readonly OAuthService[],
  name: string,
  suite: string,
  redirect: Effect.Success<typeof redirects>,
  records: readonly AccountRecord[],
  view: Clients,
  place: Place,
  /** The names a new account cannot have, by suite. */
  taken: ReadonlyMap<string, readonly string[]>,
  forAgents: string | undefined
) => {
  const [first] = members;
  const registers =
    first?.auth.type === "oauth2" && first.auth.client.type === "dynamic";
  const base = {
    name,
    ...redirect,
    services: members.map((member) => member.id),
    suite,
  };
  const at = first === undefined ? undefined : signsInAt(first.auth);
  const rows = view.clients.map((client): Row => {
    const site = clientSite(first, client.signs_in_at, place);
    const usable =
      at?.includes("{site}") === true
        ? site.site !== undefined
        : clientServes(client, at);
    const firstSignIn =
      usable && records.length === 0
        ? firstSignIns(members, client, taken, redirect.redirect_uri)
        : {};
    return {
      ...base,
      ...site,
      ...firstSignIn,
      ...agentsShown(client, forAgents),
      accounts_bound: boundAccounts(view, client, records, first),
      ...recordedRedirect(
        redirect.redirect_uri,
        usable ? client.registered_redirect_uri : undefined
      ),
      client_id: client.client_id,
      client_ref: client.client_ref,
      default:
        usable &&
        pickFor(view, client.signs_in_at ?? at)?.client_ref ===
          client.client_ref,
      name: client.name,
      secret_set: client.client_secret !== undefined,
      state: usable ? "set" : stateWithout(registers),
    };
  });
  rows.sort(
    (a, b) =>
      Number(b.default) - Number(a.default) || a.name.localeCompare(b.name)
  );
  // Old apps remain manageable after a service moves. Their details do not belong on the setup row.
  if (!rows.some((row) => row.state === "set")) {
    rows.unshift({
      ...base,
      accounts_bound: [],
      secret_set: false,
      default: false,
      state: stateWithout(registers),
    });
  }
  return rows;
};

/** Every suite people sign in to with OAuth, one row per client, or one for a suite with none. */
const clientRows = Effect.fnUntraced(function* clientRows() {
  const accounts = Map.groupBy(yield* accountsOf(), (record) =>
    appSuite(record.service)
  );
  const redirect = yield* redirects;
  const place = yield* ownPlace;
  const taken = yield* takenNames;
  const offered = (yield* services.list).filter(hasConsentPage);
  const rows = yield* Effect.forEach(
    // A suite kept apart has no apps of its own: they are listed under the suite they are set for,
    // with the services of the ones kept apart only while that suite has none here.
    new Set(offered.map((service) => appSuite(suiteOf(service)))),
    (suite) =>
      Effect.gen(function* appRows() {
        const members = appMembers(suite, offered).filter(hasConsentPage);
        const [first] = members;
        return suiteRows(
          members,
          first === undefined ? suite : suiteName(first),
          suite,
          redirect,
          accounts.get(suite) ?? [],
          yield* clientsOf(suite),
          place,
          taken,
          yield* agentsClientHere(suite)
        );
      }),
    { concurrency: "unbounded" }
  );
  return rows.flat();
});

export const listClientsLive = implement(listClients, () =>
  Effect.gen(function* listClientsHandler() {
    const clients = yield* clientRows();
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        clients: clients.filter((row) => row.client_ref !== undefined).length,
        needed: clients.flatMap((row) =>
          row.state === "needed" && row.client_ref === undefined
            ? [row.suite]
            : []
        ),
      },
    });
    return { clients };
  })
);

/** Do all reads before a write. Build its answer from the exact clients the write committed. */
export const prepareAnswer = Effect.fnUntraced(function* prepareAnswer(
  suite: string
) {
  const members = (yield* membersOfApp(suite)).filter(hasConsentPage);
  const redirect = yield* redirects;
  const place = yield* ownPlace;
  const taken = yield* takenNames;
  const forAgents = yield* agentsClientHere(suite);
  return (view: Clients, ref: string, records: readonly AccountRecord[]) => {
    const rows = suiteRows(
      members,
      suite,
      suite,
      redirect,
      records,
      view,
      place,
      taken,
      forAgents
    );
    const found = rows.find((row) => row.client_ref === ref);
    if (found?.client_id === undefined) {
      return serviceRejected(
        say("services.no-services", { suite: suiteNameOf({ id: suite }) })
      );
    }
    return Effect.succeed({
      ...found,
      client_id: found.client_id,
      client_ref: ref,
    });
  };
});
