// What rules::check looks up before it asks the rules: whether an agent made a web address up, from
// its conversation, and who reads the document it writes into, from Google Drive. A lookup that
// fails says so, and the rule then stops the call for a person: doubt never lets one through.
import { Effect, Predicate } from "effect";
import type { Duration, Schema } from "effect";
import { fileReaders } from "google-drive/contracts";
import { call, functionMatches } from "iii-effect";

import { addressesIn } from "./addresses.ts";
import type { check } from "./contracts.ts";
import { Conversations } from "./conversations.ts";
import { carriedBy } from "./headers.ts";
import { siteOf, tellingOf } from "./ledger.ts";
import { judge, sizeOf, toldBy } from "./made-up.ts";
import type { AddressFinding, DocumentFinding, Looked } from "./rule.ts";
import type { RulesSettings } from "./settings.ts";
import { askedAbout, BLANK, openedBy } from "./transcript.ts";
import { isFields, stringsIn, valuesAt } from "./values.ts";

type Question = typeof check.input.Type;

/** What is known of the call besides its arguments. */
interface Facts {
  readonly account: string | undefined;
  readonly reads: boolean;
}

/** Arguments that send a site more than an address and headers, whatever their form. */
const MORE = [
  "body",
  "cookies",
  "data",
  "extra_flags",
  "json",
  "params",
  "proxies",
  "proxy_auth",
];
const isNothing = (value: Schema.Json | undefined) =>
  value === undefined ||
  value === null ||
  value === "" ||
  (Predicate.isObject(value) && Object.keys(value).length === 0);
const sendsMore = (args: Schema.Json) =>
  isFields(args) &&
  (!MORE.every((each) => isNothing(args[each])) ||
    !(
      isNothing(args.method) ||
      (Predicate.isString(args.method) && /^(?:get|head)$/iu.test(args.method))
    ));

/** What approval-gate and the guard put where a credential stood: nobody here sees what it was. */
const HIDDEN = /<redacted>|\[redacted\]/iu;

/**
 * Whether a call that names no address opens none, such as a new tab: nothing in it looks like
 * one, and it gives nothing along that a session could keep for later requests.
 */
const opensNothing = (args: Schema.Json) =>
  !sendsMore(args) &&
  carriedBy(args) === "" &&
  stringsIn(args).every(
    (each) =>
      each === BLANK ||
      (!/^[a-z][a-z\d+.-]*:/iu.test(each) &&
        !HIDDEN.test(each) &&
        addressesIn(each).length === 0)
  );

/** What there is to say of the addresses a call would open; undefined when it opens none. */
const addressOf = Effect.fn("rules.lookAtAddress")(function* addressOf(
  { args, function_id, session_id }: Question,
  all: RulesSettings,
  fromGate: boolean
) {
  const own = all.rules["made-up-addresses"];
  if (own.mode === "off" || !functionMatches(own.functions, function_id)) {
    return;
  }
  const given = openedBy(args, own.fields);
  if (given.length === 0) {
    // A function that writes into documents too is the other rule's to look at.
    return opensNothing(args) &&
      !functionMatches(all.rules["outside-documents"].functions, function_id)
      ? ("fine" satisfies AddressFinding)
      : undefined;
  }
  if (!fromGate) {
    return "unread" satisfies AddressFinding;
  }
  const addresses = given.filter((each) => each !== undefined);
  if (addresses.length < given.length) {
    return "scheme" satisfies AddressFinding;
  }
  if (stringsIn(args).some((each) => HIDDEN.test(each))) {
    return "hidden" satisfies AddressFinding;
  }
  if (sendsMore(args)) {
    return "body" satisfies AddressFinding;
  }
  const limits = {
    address: own.addressCharacters,
    all: own.chatCharacters,
    site: own.siteCharacters,
  };
  const conversation = yield* (yield* Conversations)
    .of(session_id, {
      afterYes: own.afterYes,
      afterYesInAll: own.chatCharacters,
      fields: own.fields,
      notSources: own.notSources,
      opens: own.functions,
      publicSources: own.publicSources,
      reads: own.reads,
      sources: own.sources,
    })
    .pipe(
      Effect.tapError((failure) =>
        Effect.logWarning("the conversation could not be read", {
          code: failure.code,
        })
      ),
      Effect.orElseSucceed(() => "unread" as const)
    );
  if (conversation === "outside") {
    return own.outsideConversations === "continue" ? "fine" : conversation;
  }
  if (conversation === "unread") {
    return conversation;
  }
  const carried = carriedBy(args);
  let first: AddressFinding = "fine";
  for (const address of addresses) {
    const { consent, ledger } = conversation;
    const found = judge(conversation, address, limits, carried);
    const telling = tellingOf(address, carried);
    // Counted now: the agent may ask about several at once, before the chat shows any of them.
    ledger.add(askedAbout(session_id, telling), {
      characters: sizeOf(toldBy(conversation, address, carried)),
      site: siteOf(address.host),
      telling,
    });
    // Only a rule that stops the call makes its running afterwards a person's yes.
    if (found !== undefined && all.mode === "on" && own.mode === "on") {
      consent.hold(telling, found === "chat" ? "all" : "site");
    }
    first = first === "fine" ? (found ?? first) : first;
  }
  return first;
});

interface Seen {
  readonly finding: DocumentFinding;
  readonly name: string | undefined;
}

const UNSAID: Seen = { finding: "unsaid", name: undefined };

const findingOf = (seen: typeof fileReaders.output.Type): DocumentFinding => {
  if (seen.anyone === null) {
    return "unsaid";
  }
  if (seen.anyone) {
    return "anyone";
  }
  // A shared drive proves nothing by itself: anybody can add an account to one of theirs.
  return seen.owned_by_me || seen.edited_by_me ? "fine" : "stranger";
};

/** Who reads a document right now. Never remembered: it can be opened up between two edits. */
const seenNow = (account: string | undefined, id: string) =>
  call(fileReaders, account === undefined ? { id } : { account, id }, {
    timeout: "5 seconds",
  }).pipe(
    Effect.map((seen): Seen => ({ finding: findingOf(seen), name: seen.name })),
    Effect.tapError(() =>
      Effect.logWarning("Google Drive did not say who reads the document")
    ),
    Effect.orElseSucceed(() => UNSAID)
  );

/** Doubt first: the finding a person would want to know of when a call names several documents. */
const STRICTEST = ["anyone", "stranger", "unsaid", "fine"] as const;

const documentOf = Effect.fn("rules.lookAtDocument")(function* documentOf(
  { args, function_id }: Question,
  all: RulesSettings,
  facts: Facts,
  fromGate: boolean
) {
  const own = all.rules["outside-documents"];
  // Reading a document tells its other readers nothing.
  if (
    facts.reads ||
    own.mode === "off" ||
    !functionMatches(own.functions, function_id)
  ) {
    return;
  }
  const ids = [...new Set(valuesAt(args, own.fields))];
  if (ids.length === 0) {
    return;
  }
  if (!fromGate) {
    return UNSAID;
  }
  const seen = yield* Effect.forEach(ids, (id) => seenNow(facts.account, id), {
    concurrency: 4,
  });
  return seen.toSorted(
    (a, b) => STRICTEST.indexOf(a.finding) - STRICTEST.indexOf(b.finding)
  )[0];
});

/** Both lookups, side by side, and the document's name for the person's eyes alone. */
export const lookAt = Effect.fn("rules.lookAt")(function* lookAt(
  question: Question,
  all: RulesSettings,
  facts: Facts,
  { fromGate, within }: { fromGate: boolean; within: Duration.Duration }
) {
  // Doubt has to reach the gate before the gate stops waiting, or it refuses instead of asking.
  const [address, document] = yield* Effect.all(
    [
      addressOf(question, all, fromGate).pipe(
        Effect.timeoutOrElse({
          duration: within,
          orElse: () => Effect.succeed("unread" as const),
        })
      ),
      documentOf(question, all, facts, fromGate).pipe(
        Effect.timeoutOrElse({
          duration: within,
          orElse: () => Effect.succeed(UNSAID),
        })
      ),
    ],
    { concurrency: 2 }
  );
  const looked: { -readonly [K in keyof Looked]: Looked[K] } = {};
  if (address !== undefined) {
    looked.address = address;
  }
  if (document !== undefined) {
    looked.document = document.finding;
  }
  return { looked, name: document?.name };
});
