// What a coding agent's key may use, as a person says it on connect's own page (agent-key-page.ts):
// read from the form that makes a key, and changed afterwards for a key held to a list. Whoever asks
// here has been checked there. It is never a function: one would let an agent widen its own key.
import { randomBytes } from "node:crypto";

import { Effect, Option, Schema } from "effect";
import { EvlogLogger } from "iii-effect";

import { changeListPage } from "./agent-key-edit-view.ts";
import { answer, refusedPage, saved } from "./agent-key-view.ts";
import { ClientFunctions } from "./contracts.ts";
import { changeFunctions, heldClient } from "./mcp-clients.ts";
import { pageTokens } from "./page-tokens.ts";

export const RELOAD = "This page is too old to use. Reload it and try again.";

/** This page's own tokens: one given to make a key changes no list, nor the other way round. */
const tokens = pageTokens();

const decodeFunctions = Schema.decodeUnknownOption(ClientFunctions);

/**
 * What the key may use, from the form: everything, or the functions named one per line. Which of
 * the two is always said, and a list that names nothing or cannot be read is no list: neither ever
 * stands for everything.
 */
export const limitOf = (form: Readonly<Record<string, string>>) => {
  if (form.limit === "all") {
    return (form.functions ?? "").trim() === ""
      ? { functions: undefined }
      : {
          why: "You named functions but chose everything. Choose one of the two.",
        };
  }
  if (form.limit !== "only") {
    return { why: "Choose what the key may use." };
  }
  const named = (form.functions ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  if (named.length === 0) {
    return {
      why: "Tick at least one box, or name a function under Exact list.",
    };
  }
  const functions = decodeFunctions(named);
  return Option.isSome(functions)
    ? { functions: functions.value }
    : {
        why: "Name each function once, by its full id such as swiss-open-data::holidays::list, one per line, at most 256.",
      };
};

const GONE = "This key is no longer here. It may have been revoked.";

/** The page that changes the list `client` is held to. */
export const listPageOf = Effect.fn("connect.agentKeyListPage")(
  function* listPageOf(client: string, login: string) {
    const held = yield* heldClient(client);
    if ("why" in held) {
      return held.why === "gone"
        ? refusedPage(404, GONE)
        : refusedPage(
            409,
            "This key may use everything, and that can’t be narrowed. Make a new key with a list, then revoke this one."
          );
    }
    return changeListPage(
      held,
      yield* tokens.give(login),
      randomBytes(16).toString("base64")
    );
  }
);

/** Holds the client the page's form names to the list it carries. */
export const changeList = Effect.fn("connect.changeAgentKeyList")(
  function* changeList(form: Readonly<Record<string, string>>, login: string) {
    const token = form.token ?? "";
    if (!(yield* tokens.holds(token, login))) {
      return answer(403, RELOAD);
    }
    const limit = limitOf(form);
    if (limit.functions === undefined) {
      return answer(400, limit.why ?? RELOAD);
    }
    if (!(yield* tokens.take(token, login))) {
      return answer(403, RELOAD);
    }
    const id = form.client ?? "";
    const changed = yield* changeFunctions(id, form.was ?? "", limit.functions);
    if ("why" in changed) {
      return changed.why === "gone"
        ? answer(404, GONE)
        : answer(
            409,
            "This list was changed somewhere else meanwhile, so nothing was saved. Reload this page to see it."
          );
    }
    const now = limit.functions.length;
    const log = yield* EvlogLogger;
    log.set({
      connect: {
        mcp_client: id,
        mcp_client_functions: now,
        mcp_client_functions_before: changed.before,
      },
    });
    return saved(
      `Saved. ${changed.label} may use ${now === 1 ? "1 function" : `${now} functions`} from its next request on. You can close this tab.`
    );
  }
);
