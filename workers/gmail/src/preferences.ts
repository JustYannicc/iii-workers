// The settings functions: each one Gmail method, Google's answer passed on.
// https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.settings
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { allKnown, leftTo } from "./asks.ts";
import { ME } from "./google.ts";
import {
  getAutoForwarding,
  getForwardingAddress,
  getImap,
  getLanguage,
  getPop,
  getVacation,
  listForwardingAddresses,
  turnOffVacation,
  updateImap,
  updateLanguage,
  updatePop,
} from "./preference-contracts.ts";
import { service } from "./service.ts";
import {
  describeUpdateAnyImap,
  describeUpdateAnyPop,
  describeUpdateVacation,
  updateAnyImap,
  updateAnyPop,
  updateVacation,
} from "./setting-asks-contracts.ts";
import { imapLine, popLine, vacationLine } from "./setting-lines.ts";
import {
  AutoForwarding,
  ForwardingAddress,
  Imap,
  Language,
  Pop,
  Vacation,
} from "./setting-shapes.ts";
import { describing, takesAll } from "./takes.ts";
import { asIs, replacing, thin } from "./thin.ts";

const SETTINGS = `${ME}/settings`;

const get = (setting: string) => () => ({
  method: "GET" as const,
  params: { setting },
  path: `${SETTINGS}/{setting}`,
});

// Every field but the account goes to Gmail, which replaces the setting with it.
const put =
  (setting: string) =>
  ({ account: _, ...body }: { readonly account?: string | undefined }) => ({
    body,
    method: "PUT" as const,
    params: { setting },
    path: `${SETTINGS}/{setting}`,
  });

/** A setting as it is now. */
const read = <A>(
  setting: string,
  account: string | undefined,
  fields: Schema.Codec<A, unknown>
) =>
  service
    .send({
      account,
      method: "GET",
      params: { setting },
      path: `${SETTINGS}/{setting}`,
    })
    .pipe(service.as(fields));

/** Replaces a setting and hands back what it was. */
const change = Effect.fnUntraced(function* change<A extends object>(
  setting: string,
  fields: Schema.Codec<A, unknown>,
  input: A & { readonly account?: string | undefined },
  before: A
) {
  const { account, ...body } = input;
  const now = yield* service
    .send({
      account,
      body,
      method: "PUT",
      params: { setting },
      path: `${SETTINGS}/{setting}`,
    })
    .pipe(service.as(fields));
  return { ...now, before };
});

/** A value that says something: Google's "…Unspecified" leaves a field as open as none does. */
const said = <A extends string>(value: A | undefined) =>
  value === undefined || value.endsWith("Unspecified") ? undefined : value;

/** Whether a setting would lose mail, or nobody can tell. */
const loses = (losing: string, value: string | undefined) =>
  value === undefined || value === losing;

// Google does not say what leaving a field out does, so every field is sent: as the call gives it,
// else as it is now.
export const updateImapLive = implement(updateImap, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updateImap, input);
    const { account } = input;
    const before = yield* read("imap", account, Imap);
    const next = {
      autoExpunge: input.autoExpunge ?? before.autoExpunge,
      enabled: input.enabled ?? before.enabled,
      expungeBehavior:
        said(input.expungeBehavior) ?? said(before.expungeBehavior),
      maxFolderSize: input.maxFolderSize ?? before.maxFolderSize,
    };
    yield* leftTo(
      updateAnyImap,
      "deletes",
      loses("deleteForever", next.expungeBehavior)
    );
    yield* allKnown(updateImap, next);
    return yield* change("imap", Imap, { account, ...given(next) }, before);
  })
);

export const updatePopLive = implement(updatePop, (input) =>
  Effect.gen(function* update() {
    yield* takesAll(updatePop, input);
    const { account } = input;
    const before = yield* read("pop", account, Pop);
    const next = {
      accessWindow: said(input.accessWindow) ?? said(before.accessWindow),
      disposition: said(input.disposition) ?? said(before.disposition),
    };
    yield* leftTo(updateAnyPop, "bins", loses("trash", next.disposition));
    yield* allKnown(updatePop, next);
    return yield* change("pop", Pop, { account, ...given(next) }, before);
  })
);

export const updateAnyImapLive = implement(updateAnyImap, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateAnyImap);
    yield* takesAll(updateAnyImap, input);
    const before = yield* read("imap", input.account, Imap);
    return yield* change("imap", Imap, input, before);
  })
);

export const updateAnyPopLive = implement(updateAnyPop, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateAnyPop);
    yield* takesAll(updateAnyPop, input);
    const before = yield* read("pop", input.account, Pop);
    return yield* change("pop", Pop, input, before);
  })
);

export const updateVacationLive = implement(updateVacation, (input) =>
  Effect.gen(function* update() {
    yield* requirePersonApproval(updateVacation);
    yield* takesAll(updateVacation, input);
    const before = yield* read("vacation", input.account, Vacation);
    return yield* change("vacation", Vacation, input, before);
  })
);

export const turnOffVacationLive = implement(turnOffVacation, (input) =>
  Effect.gen(function* turnOff() {
    yield* takesAll(turnOffVacation, input);
    const { account } = input;
    const before = yield* read("vacation", account, Vacation);
    return yield* change(
      "vacation",
      Vacation,
      { ...before, ...input, enableAutoReply: false },
      before
    );
  })
);

export const preferenceFunctions = [
  thin(getAutoForwarding, get("autoForwarding"), AutoForwarding, asIs),
  thin(getImap, get("imap"), Imap, asIs),
  updateImapLive,
  updateAnyImapLive,
  describing(describeUpdateAnyImap, imapLine),
  thin(getPop, get("pop"), Pop, asIs),
  updatePopLive,
  updateAnyPopLive,
  describing(describeUpdateAnyPop, popLine),
  thin(getLanguage, get("language"), Language, asIs),
  replacing(
    updateLanguage,
    get("language"),
    Language,
    put("language"),
    Language,
    (now, before) => ({ ...now, before })
  ),
  thin(getVacation, get("vacation"), Vacation, asIs),
  updateVacationLive,
  describing(describeUpdateVacation, vacationLine),
  turnOffVacationLive,
  thin(
    listForwardingAddresses,
    get("forwardingAddresses"),
    Schema.Struct({
      forwardingAddresses: Schema.optionalKey(Schema.Array(ForwardingAddress)),
    }),
    (list) => ({ forwardingAddresses: list.forwardingAddresses ?? [] })
  ),
  thin(
    getForwardingAddress,
    ({ forwardingEmail }) => ({
      method: "GET",
      params: { forwardingEmail },
      path: `${SETTINGS}/forwardingAddresses/{forwardingEmail}`,
    }),
    ForwardingAddress,
    asIs
  ),
] as const;
