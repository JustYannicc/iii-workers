import { createConnection } from "node:net";

import { Effect, Schema } from "effect";

import type { notify } from "./contracts.ts";
import type { Payload } from "./store.ts";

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
]);
const permitted = (caller: string, input: Input) =>
  !(
    !PRODUCERS.has(caller) ||
    input.actions !== undefined ||
    !input.title.trim() ||
    !input.body.trim() ||
    Buffer.byteLength(input.body) > 4000 ||
    Buffer.byteLength(input.title) > 240 ||
    /[\r\n]/u.test(input.title) ||
    /(?:[a-z]+:\/\/|www\.)/iu.test(`${input.title} ${input.body}`)
  );

const reminder = "Reminder: approval requested";
const reserved = new Set(
  [
    approval,
    deviceApproval,
    reminder,
    "Approval requested",
    "Your Inbox needs you",
  ].map((value) => value.toLowerCase())
);
const plainNotice = (title: string, message: string): Payload | undefined => {
  if (
    title === reminder &&
    message ===
      "This is a repeat. Open Inbox in the console to review what is waiting."
  ) {
    return { title, message, priority: 5 };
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

// The engine names the caller. Never take an address, topic or sender from the request.
export const prepare = (
  caller: string,
  input: Input,
  origin: string
): Payload | undefined => {
  if (!permitted(caller, input)) {
    return;
  }
  const { title, body: message } = input;
  // Calendar URLs remain in chat only. Never make them device actions.
  const link =
    caller === "luma" &&
    /^https:\/\/luma\.com\/(?:event\/)?[a-z0-9_-]+$/iu.test(input.link ?? "")
      ? undefined
      : input.link;
  if (link !== undefined) {
    if (
      caller !== "inbox" ||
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
  if (reserved.has(title.trim().toLowerCase())) {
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
