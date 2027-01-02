import { createConnection } from "node:net";

import { Effect, Schema } from "effect";

import {
  CHAT_NEEDS_YOU,
  isChatTitle,
  STILL_WAITS,
  WAITS,
} from "./chat-words.ts";
import type { notify } from "./contracts.ts";
import type { Notice, Payload } from "./store.ts";

type Input = typeof notify.input.Type;
const approval = "An agent asks for your approval";
const deviceApproval = "An agent is waiting for your answer";
export const decisionOrigin = (given: string) => {
  const value = given.trim();
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.origin === value.replace(/\/$/u, "")
    ? url.origin
    : undefined;
};

const decision = (link: string, given: string) => {
  const origin = decisionOrigin(given);
  if (origin === undefined) {
    return false;
  }
  const prefix = `${origin}/decide/`;
  return (
    link.startsWith(prefix) && /^[0-9a-f]{32}$/u.test(link.slice(prefix.length))
  );
};

const PRODUCERS = new Set([
  "inbox",
  "disk-warning",
  "certificate-renewal",
  "luma",
  "gateway",
  "connect",
  "google-cloud",
  "gmail",
  "onepassword",
  "apps",
  "capture",
  "cloakbrowser",
]);
const TITLE_BYTES = 240;
const BODY_BYTES = 4000;
const permitted = (caller: string, { actions, body, title }: Input) =>
  !(
    !PRODUCERS.has(caller) ||
    actions !== undefined ||
    !title.trim() ||
    !body.trim() ||
    Buffer.byteLength(body) > BODY_BYTES ||
    Buffer.byteLength(title) > TITLE_BYTES ||
    /[\r\n]/u.test(title) ||
    /(?:[a-z]+:\/\/|www\.)/iu.test(`${title} ${body}`)
  );

/** `text` in at most `bytes`, cut between characters and seen to be cut. */
const within = (text: string, bytes: number) => {
  if (Buffer.byteLength(text) <= bytes) {
    return text;
  }
  const end = "…";
  let kept = "";
  let size = Buffer.byteLength(end);
  for (const character of text) {
    size += Buffer.byteLength(character);
    if (size > bytes) {
      break;
    }
    kept += character;
  }
  return `${kept.trimEnd()}${end}`;
};

const isAddress = (word: string) =>
  word.includes("://") || word.toLowerCase().includes("www.");
/** Also a name such as `example.org/a` or a mail address, which a device may make a link of. */
const mayBeAddress = (written: string) => {
  // Wide letters and digits read as the plain ones.
  const word = written.normalize("NFKC");
  return (
    isAddress(word) ||
    word.includes("@") ||
    /[\p{L}\p{M}\p{N}]\.\p{L}{2}/u.test(word) ||
    // Dots of other scripts lead to the same place, and end a sentence between their own letters.
    /[a-z\d][\u3002\uFF0E\uFF61][a-z]{2}/iu.test(word) ||
    /\d{1,3}(?:\.\d{1,3}){3}/u.test(word)
  );
};

/** A warning is worth more than an address in it, which the person finds in iii. */
const withoutAddresses = (caller: string, text: string) => {
  // An agent may have written what an automation says.
  const isKept = caller === "apps" ? mayBeAddress : isAddress;
  return text.replaceAll(/\S+/gu, (word) =>
    isKept(word) ? "(address in iii)" : word
  );
};
const oneLine = (text: string) => text.replaceAll(/\s+/gu, " ").trim();

/** How `apps` begins the title of what a run tells, with the automation's name. */
const NAMED = 'Automation "';

/** Whoever wrote it, an agent for an automation, its title says where it comes from. */
const titleFrom = (caller: string, title: string) => {
  if (caller !== "apps") {
    return title;
  }
  // Nothing that is not seen may stand before what says so.
  const seen = oneLine(title.replaceAll(/\p{C}+/gu, " "));
  return seen === "" || seen.startsWith(NAMED) ? seen : `Automation: ${seen}`;
};

/** Workers whose notices name a website the person has a login for: a device says only whose notice it is. */
const NAMELESS: ReadonlyMap<string, string> = new Map([
  ["onepassword", "1Password"],
]);

/** What a device gets of a notice that is not Inbox's: words alone, short enough, no address. */
const forDevice = (caller: string, { body, title, urgency }: Input): Input => {
  const name = NAMELESS.get(caller);
  if (name !== undefined) {
    return {
      body: "Look in iii's Inbox, soon if you didn't expect anything.",
      title: `${name} has something for you`,
      ...(urgency !== undefined && { urgency }),
    };
  }
  const line = oneLine(withoutAddresses(caller, title));
  return {
    body: within(withoutAddresses(caller, body).trim(), BODY_BYTES),
    title: line === "" ? "" : within(titleFrom(caller, line), TITLE_BYTES),
    ...(urgency !== undefined && { urgency }),
  };
};

const isWebAddress = (link: string) => URL.parse(link)?.protocol === "https:";

const MOST_LINKS = 5;
const LABEL_BYTES = 120;
const LINK_BYTES = 2000;

/** The notice for iii's own page: its words as they were written, and the links a device does not get. */
export const noticeFor = (caller: string, input: Input): Notice => {
  const { actions = [], body, details, link, title } = input;
  return {
    body: within(body.trim(), BODY_BYTES),
    from: caller,
    links: [
      ...(link === undefined ? [] : [{ label: "Open", link }]),
      ...actions,
    ]
      .filter(
        (each) =>
          isWebAddress(each.link) && Buffer.byteLength(each.link) <= LINK_BYTES
      )
      .slice(0, MOST_LINKS)
      .map((each) => ({
        label: within(oneLine(each.label), LABEL_BYTES),
        link: each.link,
      })),
    title: within(titleFrom(caller, oneLine(title)), TITLE_BYTES),
    ...(details !== undefined && { details: within(details, BODY_BYTES) }),
  };
};

const reminder = "Reminder: approval requested";
const secondDevice = "A second device can decide in Inbox";
/** A title as it reads: its letters and digits, whatever stands between or around them. */
const asRead = (title: string) =>
  title
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
const reserved = new Set(
  [
    approval,
    deviceApproval,
    reminder,
    secondDevice,
    "Approval requested",
    "Your Inbox needs you",
  ].map(asRead)
);
const plainNotice = (title: string, message: string): Payload | undefined => {
  if (
    title === reminder &&
    message ===
      "This is a repeat. Open Inbox in the console to review what is waiting."
  ) {
    return { title, message, priority: 5 };
  }
  if (
    title === secondDevice &&
    message ===
      "If this wasn't you, remove it on the computer that manages this installation."
  ) {
    return { title, message, priority: 4 };
  }
  if (message !== "Open Inbox in the console to review what is waiting.") {
    return;
  }
  if (title === "Approval requested") {
    return { title, message, priority: 5 };
  }
  return title === "Your Inbox needs you"
    ? { title, message, priority: 4 }
    : undefined;
};

/** Inbox's own words for what is answered in the console, with a link to that chat there or to the console. */
const inConsole = (
  { body, link, title }: Input,
  given: string
): Payload | undefined => {
  const origin = decisionOrigin(given);
  if (
    origin === undefined ||
    link === undefined ||
    (body !== WAITS && body !== STILL_WAITS)
  ) {
    return;
  }
  const start = `${origin}/#/chat/`;
  const isChat =
    title === CHAT_NEEDS_YOU &&
    link.startsWith(start) &&
    /^(?:[\w.~!*'()-]|%[\dA-F]{2}){1,1536}$/u.test(link.slice(start.length));
  const isConsole = title === "Your Inbox needs you" && link === `${origin}/`;
  // As loud as what the harness says in the same words.
  return isChat || isConsole
    ? { click: link, message: body, priority: 4, title }
    : undefined;
};

// The engine names the caller. Never take an address, topic or sender from the request.
export const prepare = (
  caller: string,
  input: Input,
  origin: string,
  consoleOrigin = ""
): Payload | undefined => {
  // Another worker's links stay in iii and in the chat. Never make them device actions.
  const shown = caller === "inbox" ? input : forDevice(caller, input);
  if (!permitted(caller, shown)) {
    return;
  }
  const { link, title, body: message } = shown;
  if (link !== undefined) {
    const opened = inConsole(shown, consoleOrigin);
    if (opened !== undefined) {
      return opened;
    }
    if (
      title !== approval ||
      message !== "Open the link to see it and allow or deny it." ||
      !decision(link, origin)
    ) {
      return;
    }
    return { title: deviceApproval, message, click: link, priority: 5 };
  }
  if (caller === "inbox") {
    return plainNotice(title, message);
  }
  if (reserved.has(asRead(title)) || isChatTitle(asRead(title))) {
    return;
  }
  if (input.urgency === "urgent") {
    return { title, message, priority: 4 };
  }
  return {
    title,
    message,
    priority: caller === "disk-warning" || input.urgency === "low" ? 2 : 3,
  };
};

const receipt = Schema.is(
  Schema.Struct({
    kind: Schema.Literal("accepted"),
    receipt: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9]{12}$/u)),
  })
);
const refusal = Schema.is(Schema.Struct({ kind: Schema.Literal("refused") }));
export type Outcome =
  | { kind: "accepted"; receipt: string }
  | { kind: "refused" | "unknown" };

// The operator's publisher owns the topic and all credentials. Write exactly one
// JSON line, once. A disconnect after writing may have delivered the notice.
export const publish = (
  path: string,
  payload: Payload | { readonly withdraw: string }
) =>
  Effect.callback<Outcome>((resume) => {
    if (
      !path.startsWith("/") ||
      path.includes("\0") ||
      Buffer.byteLength(path) > 103
    ) {
      resume(Effect.succeed({ kind: "refused" }));
      return;
    }
    let submitted = false;
    const socket = createConnection({ path });
    const finish = (result: Outcome) => {
      clearTimeout(timer);
      socket.destroy();
      resume(Effect.succeed(result));
    };
    const unavailable = () => {
      finish({ kind: submitted ? "unknown" : "refused" });
    };
    const timer = setTimeout(unavailable, 5000);
    socket.once("error", unavailable);
    socket.once("close", unavailable);
    socket.once("connect", () => {
      submitted = true;
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    let reply = "";
    socket.setEncoding("utf-8");
    socket.on("data", (chunk: string) => {
      reply += chunk;
      if (reply.length > 512) {
        unavailable();
        return;
      }
      if (!reply.endsWith("\n")) {
        return;
      }
      try {
        const result: unknown = JSON.parse(reply);
        if (receipt(result) || refusal(result)) {
          finish(result);
          return;
        }
      } catch {
        unavailable();
        return;
      }
      unavailable();
    });
    return Effect.sync(() => {
      clearTimeout(timer);
      socket.destroy();
    });
  });
