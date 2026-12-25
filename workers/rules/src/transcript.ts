// The conversation an agent's call comes from, as far as web addresses go: read from iii's session
// manager, kept in memory per session and read on from where the last question stopped. What
// counts is who wrote a text. The person's messages are sources, and so is what a function read;
// what the agent wrote is not, nor is what may only hand the agent's words back: a sub-agent's
// task, a child's report, the output of code it ran, or anything read back once the agent wrote
// something down somewhere.
import { Schema } from "effect";
import { functionMatches } from "iii-effect";

import { parseAddress } from "./addresses.ts";
import type { Address } from "./addresses.ts";
import { Asked } from "./asked.ts";
import type { Consent } from "./consent.ts";
import { carriedBy } from "./headers.ts";
import { isPublic, siteOf, tellingOf } from "./ledger.ts";
import type { Ledger } from "./ledger.ts";
import { Conversation, sizeOf, toldBy } from "./made-up.ts";
import { linksIn, stringsIn, valuesAt, writtenBeside } from "./values.ts";

const Block = Schema.Struct({
  arguments: Schema.optional(Schema.Json),
  function_id: Schema.optional(Schema.String),
  id: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  type: Schema.String,
});

const Message = Schema.Struct({
  content: Schema.Array(Block),
  details: Schema.optional(Schema.NullOr(Schema.Json)),
  function_call_id: Schema.optional(Schema.String),
  function_id: Schema.optional(Schema.String),
  is_error: Schema.optional(Schema.Boolean),
  role: Schema.String,
  streaming: Schema.optional(Schema.Boolean),
});

export const EntrySchema = Schema.Struct({
  entry_id: Schema.String,
  message: Schema.optional(Schema.NullOr(Message)),
  origin: Schema.optional(
    Schema.NullOr(Schema.Record(Schema.String, Schema.Json))
  ),
});
export type Entry = typeof EntrySchema.Type;

/** Which calls open an address, where they carry it, and whose answers prove what. */
export interface Reading {
  readonly fields: readonly string[];
  /** Characters more on one site once a person let an address of it through. */
  readonly afterYes: number;
  /** Characters more on all sites together once a person let the chat go on. */
  readonly afterYesInAll: number;
  /** Read what others wrote. */
  readonly sources: readonly string[];
  /** Those of them that only reshape what they are given. */
  readonly notSources: readonly string[];
  readonly opens: readonly string[];
  /** Read only what is public: nothing the agent wrote down elsewhere comes back from them. */
  readonly publicSources: readonly string[];
  /** Keep nothing the agent gives them, beside those that say so themselves. */
  readonly reads: readonly string[];
}

export const BLANK = "about:blank";
/** What a link in a text may lead to besides a page: it waits for a click. */
const CONTACT = /^(?:mailto|tel):/iu;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;

/**
 * The addresses a call's arguments name under `fields`, one written without a scheme as https;
 * undefined for each that is no web address.
 */
export const openedBy = (
  args: Schema.Json | undefined,
  fields: readonly string[]
): readonly (Address | undefined)[] => {
  const contacts = new Set(linksIn(args).filter((each) => CONTACT.test(each)));
  return valuesAt(args, fields)
    .filter((each) => each !== BLANK && !contacts.has(each))
    .map((each) => parseAddress(SCHEME.test(each) ? each : `https://${each}`));
};

/**
 * The harness may offer one tool that names the function in its arguments, stored under either
 * name.
 */
const WRAPPERS = new Set(["agent_call", "agent_trigger"]);
const isWrapped = Schema.is(
  Schema.Struct({
    function: Schema.String,
    payload: Schema.optional(Schema.Json),
  })
);
const unwrapped = (block: typeof Block.Type) => {
  const args = block.arguments;
  if (WRAPPERS.has(block.function_id ?? "") && isWrapped(args)) {
    return {
      args: args.payload,
      id: args.function,
    };
  }
  return { args, id: block.function_id ?? "" };
};

const wordsOf = ({ content }: typeof Message.Type) =>
  content.flatMap(({ text }) => stringsIn(text));

/** The functions a message calls, so that what they do can be looked up before it is read. */
export const calledIn = ({ message }: Entry): string[] =>
  message?.role === "assistant"
    ? message.content
        .filter(({ type }) => type === "function_call")
        .map((block) => unwrapped(block).id)
    : [];

/**
 * An Exa search of these types has a model write its answer from the pages it found. The type may
 * be the worker's own setting, and then only the answer shows it.
 */
const isDeep = Schema.is(
  Schema.Struct({ type: Schema.Literals(["deep", "deep-lite"]) })
);
/** The name of its text in the answer, whose quotes are escaped once for each JSON around it. */
const SYNTHESIS = /\\*"synthesis\\*"\s*:/u;
const isWrittenByModel = (
  { args, id }: Call,
  { content, details }: typeof Message.Type
) =>
  id === "exa::web::search" &&
  (isDeep(args) || SYNTHESIS.test(JSON.stringify([content, details])));

/** What the harness writes for a call nobody ran: the gate or its own policy refused it. */
const isRefused = Schema.is(
  Schema.Struct({
    error: Schema.Literals(["hook_denied", "policy_denied"]),
  })
);

/**
 * Where the ledger has an address that was asked about before the chat showed its call: several
 * asked about at once count together.
 */
export const askedAbout = (session: string, telling: string) =>
  `${session}?${telling}`;

interface Opened {
  readonly address: Address;
  readonly size: number;
  /** Where the ledger has it. */
  readonly spent: string;
  readonly telling: string;
}

interface Call {
  readonly args: Schema.Json | undefined;
  /** Another call was open by the same id, so whose answer comes is not known. */
  readonly isDoubtful: boolean;
  readonly id: string;
  readonly opened: readonly Opened[];
  readonly reads: boolean;
}

/** One conversation, built up message by message in the order they were written. */
export class Transcript {
  readonly conversation: Conversation;
  /** Each call, until its answer says how it went. */
  readonly #calls = new Map<string, Call>();
  readonly #from: {
    /** Nobody's words in it are the person's: an agent or an automation started it. */
    readonly byAgent: boolean;
    readonly session: string;
    /** The agent that started it may have written something down before it did. */
    readonly startedByAgent: boolean;
  };
  readonly #reading: Reading;
  /** From here on, what a function reads may be what the agent wrote down. */
  #hasWritten: boolean;

  constructor(
    from: {
      readonly byAgent: boolean;
      readonly session: string;
      readonly startedByAgent: boolean;
    },
    reading: Reading,
    { consent, ledger }: { consent: Consent; ledger: Ledger }
  ) {
    this.#from = from;
    this.#hasWritten = from.startedByAgent;
    this.#reading = reading;
    this.conversation = new Conversation(ledger, consent);
  }

  /** `reads` says whether a function only reads, for every one `calledIn` names. */
  add(entry: Entry, reads: (function_id: string) => boolean): void {
    const { message, origin } = entry;
    if (message === undefined || message === null) {
      return;
    }
    if (message.role === "assistant") {
      for (const [at, block] of message.content.entries()) {
        if (block.type === "function_call") {
          this.#called(block, `${entry.entry_id}/${at}`, reads);
        }
      }
    } else if (message.role === "function_result") {
      this.#answered(message);
    } else if (
      // The harness puts an origin on every message but the person's own: a child's report, an
      // event an agent asked for, another agent's message.
      message.role === "user" &&
      !this.#from.byAgent &&
      (origin === undefined || origin === null)
    ) {
      for (const text of wordsOf(message)) {
        this.conversation.wrote(text);
      }
    }
  }

  #called(
    block: typeof Block.Type,
    place: string,
    readsOf: (function_id: string) => boolean
  ): void {
    const { args, id } = unwrapped(block);
    const reads = readsOf(id);
    if (!reads) {
      this.#hasWritten = true;
      this.conversation.ledger.wrote(this.#from.session);
    }
    const opened = functionMatches(this.#reading.opens, id)
      ? this.#opened(args, `${this.#from.session}/${place}`)
      : [];
    const key = block.id ?? place;
    const open = this.#calls.get(key);
    if (open !== undefined) {
      this.#calls.set(`${key} before ${place}`, open);
    }
    this.#calls.set(key, {
      isDoubtful: open !== undefined,
      args,
      id,
      opened,
      reads,
    });
  }

  #opened(args: Schema.Json | undefined, call: string): readonly Opened[] {
    const carried = carriedBy(args);
    return openedBy(args, this.#reading.fields).flatMap((address, at) => {
      if (address === undefined) {
        return [];
      }
      const size = sizeOf(toldBy(this.conversation, address, carried));
      const telling = tellingOf(address, carried);
      const spent = `${call}/${at}`;
      this.conversation.ledger.drop(askedAbout(this.#from.session, telling));
      this.conversation.ledger.add(spent, {
        characters: size,
        site: siteOf(address.host),
        telling,
      });
      return [{ address, size, spent, telling }];
    });
  }

  #answered(message: typeof Message.Type): void {
    const call = this.#calls.get(message.function_call_id ?? "");
    this.#calls.delete(message.function_call_id ?? "");
    // One that answers no call there is comes from nowhere.
    if (call === undefined) {
      return;
    }
    const { consent, ledger } = this.conversation;
    // An error may quote what it was given. The site may have been told all the same, unless
    // the call was refused before it ran.
    if (message.is_error === true) {
      if (isRefused(message.details)) {
        for (const { spent, telling } of call.opened) {
          ledger.drop(spent);
          ledger.drop(askedAbout(this.#from.session, telling));
          consent.refused(telling);
        }
      }
      return;
    }
    for (const { address, size, telling } of call.opened) {
      // With the same address still open in another call, it may be that one which was stopped.
      if (!call.isDoubtful && !this.#isOpen(telling)) {
        consent.ran(address, telling, {
          inAll: this.#reading.afterYesInAll,
          ledger,
          onSite: this.#reading.afterYes,
          size,
        });
      }
      // What a site was already told, it can be told again.
      this.conversation.reached(address);
    }
    if (this.#isSource(call, message)) {
      const [first] = call.opened;
      // The addresses it opened were counted when it opened them; what else it was given was not.
      const asked = new Asked(
        writtenBeside(
          call.args,
          first === undefined ? [] : this.#reading.fields
        ).join(" ")
      );
      const base =
        first === undefined
          ? undefined
          : `https://${first.address.host}${first.address.path}`;
      for (const text of [...wordsOf(message), ...stringsIn(message.details)]) {
        this.conversation.heard(text, { asked, base });
      }
    }
  }

  #isOpen(telling: string): boolean {
    return [...this.#calls.values()].some(({ opened }) =>
      opened.some((each) => each.telling === telling)
    );
  }

  /**
   * Whether what a call answered with was there before the agent. The call's own record names the
   * function: a result could name another.
   */
  #isSource(call: Call, answer: typeof Message.Type): boolean {
    const { id, opened, reads } = call;
    return (
      reads &&
      functionMatches(this.#reading.sources, id) &&
      !functionMatches(this.#reading.notSources, id) &&
      !isWrittenByModel(call, answer) &&
      ((!this.#hasWritten &&
        !this.conversation.ledger.isWrittenBeside(this.#from.session)) ||
        (functionMatches(this.#reading.publicSources, id) &&
          opened.every(({ address }) => isPublic(address.host))))
    );
  }
}
