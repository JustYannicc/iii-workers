// Where a person makes the key a coding agent signs in to iii's MCP door with. The page makes the
// key in their browser and sends it here once. Connect saves it in the secret store, then lets it
// work, and answers where it is saved, never the key; only then does the page show it.
//
// It is a page of connect's own and not of iii's console, because a key can open everything the
// door offers and only a person may make one: a person the operator named asks and answers here
// (allowed-person.ts), through the http worker, and only this page can post. The same page, asked for
// a key held to a list (`?client=<id>`), changes that list, for the same reason: a function that did
// would let an agent widen its own key.
import { randomBytes } from "node:crypto";

import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { changeList, limitOf, listPageOf, RELOAD } from "./agent-key-list.ts";
import * as keyPages from "./agent-key-view.ts";
import { allowedLogin, loginUntrusted } from "./allowed-person.ts";
import {
  agentKeyMadePage,
  agentKeyPage,
  MOST_FIELD_LENGTH,
} from "./contracts.ts";
import { keeperOfNew, onePasswordAvailability } from "./keeper.ts";
import { addClient } from "./mcp-clients.ts";
import { Operator } from "./operator.ts";
import { formOf, postedHere } from "./own-form.ts";
import { notThroughHttp } from "./page-caller.ts";
import { pageTokens } from "./page-tokens.ts";
import { allowPlace } from "./place.ts";

const KEY = /^[0-9a-f]{64}$/u;
const tokens = pageTokens();

/** How long the page waits to learn where keys are saved, which it only says. */
const KEEPER_WAIT = "3 seconds";

type Keeper = Effect.Success<typeof keeperOfNew>;

const WHERE: Readonly<Record<Keeper, string>> = {
  onepassword: "1Password",
  other: "this server's secret keeper",
  server: "this server's secret store",
  unknown: "the place this server keeps new secrets",
};

const LOST = "If you lose it, make another key and revoke this one.";
/** What to do when the key is needed again: only 1Password is a place the person can look. */
const AGAIN: Readonly<Record<Keeper, string>> = {
  onepassword: "If you need it again, look it up in 1Password.",
  other: LOST,
  server: LOST,
  unknown: LOST,
};

/** The longest form this page sends: 256 ids of 128 characters, encoded, and its short fields. */
const MOST_FORM = 98_304;

/** Why a key was not saved, and so opens nothing. */
const notSaved = (keeper: Keeper) =>
  Effect.gen(function* whyNotSaved() {
    const said =
      keeper === "onepassword"
        ? yield* onePasswordAvailability(false)
        : undefined;
    return said?.reason === "rate_limited"
      ? "1Password takes no more requests for now, so the key was not saved and opens nothing. Try again later."
      : `The key could not be saved in ${WHERE[keeper]}, so it opens nothing. Check it on the Connections page, then try again.`;
  });

type NotAdded = Extract<
  Effect.Success<ReturnType<typeof addClient>>,
  { readonly why: unknown }
>["why"];

/** What the page says when no key was added, and a new token when the person can try again on it. */
const notAdded = (why: NotAdded, keeper: Keeper, login: string) =>
  Effect.gen(function* whyNotAdded() {
    if (why === "unclear") {
      return keyPages.mayWork(
        "The server lost track of this key, so it may or may not work. Look for it on the Coding agents page, revoke it there if it is listed, then reload this page."
      );
    }
    if (why === "known") {
      return keyPages.answer(409, RELOAD);
    }
    return keyPages.answer(
      503,
      why === "not_saved"
        ? yield* notSaved(keeper)
        : "The key was not added, and nobody was shown it. A copy may still be saved. If it turns up on the Coding agents page, revoke it there. Then try again.",
      yield* tokens.give(login)
    );
  });

const refuse = (status: number, reason: string) => ({
  refused: { reason, status },
});

/** Whose request this is and where this page is, or why it may neither make nor change a key. */
const personOf = Effect.fn("connect.agentKeyPerson")(function* personOf(
  headers: Readonly<Record<string, string>>
) {
  const { base, onTailnet } = yield* allowPlace;
  const login = yield* allowedLogin(headers);
  if (!onTailnet || Option.isNone(login)) {
    return refuse(
      403,
      "Only whoever runs this server can make or change a key, from their own device on the tailnet."
    );
  }
  // Checked only for someone allowed on the page, so a stranger's request starts no check.
  const untrusted = yield* loginUntrusted;
  if (Option.isSome(untrusted)) {
    const { code, reason } = untrusted.value;
    return refuse(503, `Making and changing keys is off (${code}). ${reason}`);
  }
  return { base, login: login.value };
});

/** The address a new key is for: without one it would open nothing. */
const doorAddress = Effect.gen(function* doorAddress() {
  const { mcpEndpoint } = yield* Operator;
  return mcpEndpoint !== undefined && "url" in mcpEndpoint
    ? { endpoint: mcpEndpoint.url }
    : refuse(
        404,
        "This server has no address for coding agents yet, so a key would open nothing."
      );
});

export const agentKeyPageLive = implement(agentKeyPage, (request) =>
  Effect.gen(function* agentKey() {
    const { headers, query_params: query } = request;
    const notABrowser = yield* notThroughHttp;
    if (Option.isSome(notABrowser)) {
      return notABrowser.value;
    }
    const person = yield* personOf(headers);
    if ("refused" in person) {
      return keyPages.refusedPage(person.refused.status, person.refused.reason);
    }
    if (query.client !== undefined) {
      return yield* listPageOf(query.client, person.login);
    }
    const door = yield* doorAddress;
    if ("refused" in door) {
      return keyPages.refusedPage(door.refused.status, door.refused.reason);
    }
    return keyPages.makeKeyPage(
      door.endpoint,
      yield* tokens.give(person.login),
      randomBytes(16).toString("base64")
    );
  })
);

export const agentKeyMadePageLive = implement(agentKeyMadePage, (request) =>
  Effect.gen(function* agentKeyMade() {
    const notABrowser = yield* notThroughHttp;
    if (Option.isSome(notABrowser)) {
      return notABrowser.value;
    }
    const person = yield* personOf(request.headers);
    if ("refused" in person) {
      return keyPages.answer(person.refused.status, person.refused.reason);
    }
    const { base, login } = person;
    if (!postedHere({ headers: request.headers, method: "POST" }, base)) {
      return keyPages.answer(403, "Use the button on this page.");
    }
    if (Number(request.headers["content-length"]) > MOST_FORM) {
      return keyPages.answer(
        413,
        "That list is too long. Name at most 256 functions, one per line."
      );
    }
    // From the body alone: an address can be sent by what cannot send a body of its choosing.
    const form = yield* formOf(
      { ...request, method: "POST", query_params: {} },
      MOST_FORM
    );
    if (form.client !== undefined) {
      return yield* changeList(form, login);
    }
    const door = yield* doorAddress;
    if ("refused" in door) {
      return keyPages.answer(door.refused.status, door.refused.reason);
    }
    const token = form.token ?? "";
    if (!(yield* tokens.holds(token, login))) {
      return keyPages.answer(403, RELOAD);
    }
    const label = (form.label ?? "").trim();
    const key = form.key ?? "";
    if (label === "" || label.length > MOST_FIELD_LENGTH) {
      return keyPages.answer(
        400,
        `Give the key a label of at most ${MOST_FIELD_LENGTH} characters.`
      );
    }
    if (!KEY.test(key)) {
      return keyPages.answer(400, RELOAD);
    }
    const limit = limitOf(form);
    if ("why" in limit) {
      return keyPages.answer(400, limit.why ?? "Choose what the key may use.");
    }
    // Used up only by an answer that could make a key, so a mistake above can be corrected.
    if (!(yield* tokens.take(token, login))) {
      return keyPages.answer(403, RELOAD);
    }
    // Asked before the save, so nothing slow comes between a key that works and its answer.
    const keeper = yield* keeperOfNew.pipe(
      Effect.timeoutOrElse({
        duration: KEEPER_WAIT,
        orElse: () => Effect.succeed("unknown" as const),
      })
    );
    const added = yield* addClient(label, Redacted.make(key), limit.functions);
    if ("why" in added) {
      return yield* notAdded(added.why, keeper, login);
    }
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        mcp_client: added.id,
        mcp_client_functions: limit.functions?.length ?? "all",
        saved_in: keeper,
      },
    });
    return keyPages.saved(
      `Saved in ${WHERE[keeper]} as ${added.name}. Agents can't read it there. ${AGAIN[keeper]}`
    );
  })
);
