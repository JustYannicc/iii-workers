// Where a person makes the key a coding agent signs in to iii's MCP door with. The page makes the
// key in their browser and sends it here once. Connect saves it in the secret store, then lets it
// work, and answers where it is saved, never the key; only then does the page show it.
//
// It is a page of connect's own and not of iii's console, because a key can open everything the
// door offers and only a person may make one: a person the operator named asks and answers here
// (allowed-person.ts), through the http worker, and only this page can post.
import { randomBytes } from "node:crypto";

import { Effect, Option, Redacted } from "effect";
import { EvlogLogger, implement } from "iii-effect";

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
import { allowPlace } from "./place.ts";

const KEY = /^[0-9a-f]{64}$/u;

type Keeper = Effect.Success<typeof keeperOfNew>;

const WHERE: Readonly<Record<Keeper, string>> = {
  onepassword: "1Password",
  other: "this server's secret keeper",
  server: "this server's secret store",
  unknown: "this server's secret store",
};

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

/** Why this request may not make a key, if it may not, and the page's own address. */
const refusalFor = Effect.fn("connect.agentKeyRefusal")(function* refusalFor(
  headers: Readonly<Record<string, string>>
) {
  const { base, onTailnet } = yield* allowPlace;
  const refuse = (status: number, reason: string) => ({
    base,
    refused: Option.some({ reason, status }),
  });
  if (!onTailnet || Option.isNone(yield* allowedLogin(headers))) {
    return refuse(
      403,
      "Only whoever runs this server can make a key, from their own device on the tailnet."
    );
  }
  // Checked only for someone allowed on the page, so a stranger's request starts no check.
  const untrusted = yield* loginUntrusted;
  if (Option.isSome(untrusted)) {
    const { code, reason } = untrusted.value;
    return refuse(503, `Making keys is off (${code}). ${reason}`);
  }
  return { base, refused: Option.none<{ reason: string; status: number }>() };
});

export const agentKeyPageLive = implement(agentKeyPage, ({ headers }) =>
  Effect.gen(function* agentKey() {
    const notABrowser = yield* notThroughHttp;
    if (Option.isSome(notABrowser)) {
      return notABrowser.value;
    }
    const { refused } = yield* refusalFor(headers);
    if (Option.isSome(refused)) {
      return keyPages.noKeyPage(refused.value.status, refused.value.reason);
    }
    const { mcpEndpoint } = yield* Operator;
    if (mcpEndpoint === undefined || !("url" in mcpEndpoint)) {
      return keyPages.noKeyPage(
        404,
        "This server has no address for coding agents yet, so a key would open nothing."
      );
    }
    return keyPages.makeKeyPage(
      mcpEndpoint.url,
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
    const { base, refused } = yield* refusalFor(request.headers);
    if (Option.isSome(refused)) {
      return keyPages.answer(refused.value.status, refused.value.reason);
    }
    if (!postedHere({ headers: request.headers, method: "POST" }, base)) {
      return keyPages.answer(403, "Use the Create key button on this page.");
    }
    const form = yield* formOf({ ...request, method: "POST" });
    const label = (form.label ?? "").trim();
    const key = form.key ?? "";
    if (label === "" || label.length > MOST_FIELD_LENGTH) {
      return keyPages.answer(
        400,
        `Give the key a label of at most ${MOST_FIELD_LENGTH} characters.`
      );
    }
    if (!KEY.test(key)) {
      return keyPages.answer(400, "Reload this page and try again.");
    }
    const added = yield* addClient(label, Redacted.make(key));
    const keeper = yield* keeperOfNew;
    if ("why" in added) {
      const why =
        added.why === "not_saved"
          ? yield* notSaved(keeper)
          : "The key was not added. Reload this page and try again.";
      return keyPages.answer(added.why === "not_saved" ? 503 : 409, why);
    }
    const log = yield* EvlogLogger;
    log.set({ connect: { mcp_client: added.id, saved_in: keeper } });
    return keyPages.saved(
      `Saved in ${WHERE[keeper]} as ${added.name}. Agents can't read it there.`
    );
  })
);
