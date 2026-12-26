// The GitHub login a person made with gh, for connect's own requests to GitHub
// (github-runner-socket.ts): the account the declared copy is for, on that copy's terms. It may do
// everything the person can.
import { Effect, Option, Schema } from "effect";
import type { Redacted } from "effect";

import { accountsOf, defaultOf, suiteOf } from "./accounts.ts";
import type { AccountRecord } from "./accounts.ts";
import { isGitHubCli } from "./contracts.ts";
import type { Service } from "./contracts.ts";
import { accountsFor } from "./declared-copies.ts";
import { acceptedEntries, Declared } from "./declared-entries.ts";
import { permissionFor } from "./declared-permission.ts";
import { ownToken } from "./deliver.ts";

/** Connect cannot say whose login it would be: why, for its log. Whoever runs the server sees to it. */
export class NotKnown extends Schema.TaggedError<NotKnown>()("NotKnown", {
  why: Schema.String,
}) {}

export interface Login {
  readonly record: AccountRecord;
  readonly service: Service;
  readonly token: Redacted.Redacted;
}

/** The accepted entry that signs in with gh, and where its copy goes. */
const declaredCopy = Effect.fnUntraced(function* declaredCopy() {
  const { entries, file, outcomes } = yield* Declared;
  const meant = entries.filter(
    ({ entry }) => entry !== undefined && isGitHubCli(entry.description)
  );
  const accepted = (yield* acceptedEntries()).find(
    ({ handover, index }) =>
      handover !== undefined && meant.some((each) => each.index === index)
  );
  if (accepted?.handover !== undefined) {
    const { entry, handover } = accepted;
    return { handover, service: entry.description };
  }
  if (file === "unreadable") {
    return yield* new NotKnown({ why: "the declarations do not read" });
  }
  const [first] = meant;
  if (first === undefined) {
    return yield* new NotKnown({
      why: entries.some(({ reason }) => reason === "entry_unreadable")
        ? "a declaration does not read"
        : "no declaration signs in to GitHub with gh",
    });
  }
  const outcome = outcomes.get(first.index);
  const reason = first.reason ?? outcome?.reason;
  if (reason !== undefined) {
    return yield* new NotKnown({
      why: `its declaration is refused: ${reason}`,
    });
  }
  return yield* new NotKnown({
    why:
      outcome === undefined
        ? "its declaration is not taken yet"
        : "its declaration keeps no copy",
  });
});

/**
 * The login of the account the declared copy is for, while that copy may be written, with the
 * service it is a login of; none when nobody is connected.
 */
export const login = Effect.fnUntraced(function* login() {
  const { handover, service } = yield* declaredCopy();
  const suite = suiteOf(service);
  if ((yield* accountsOf(suite)).length === 0) {
    return Option.none<Login>();
  }
  const whose =
    handover.account ?? Option.getOrUndefined(yield* defaultOf(suite));
  if (whose === undefined) {
    return yield* new NotKnown({ why: "none of its accounts is the default" });
  }
  const record = (yield* accountsFor(service, handover)).find(
    ({ account }) => account === whose
  );
  if (
    record === undefined ||
    (yield* permissionFor(service, handover, record)) === undefined
  ) {
    return Option.none<Login>();
  }
  const own = yield* ownToken(service, record);
  return Option.isNone(own)
    ? Option.none<Login>()
    : Option.some<Login>({ record, service, token: own.value.token });
});
