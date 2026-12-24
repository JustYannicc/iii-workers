// The Telegram bridge's provisioning API as far as the worker uses it: mautrix-telegram v0.2612.0
// pkg/connector/login.go, loginqr.go and loginphone.go for the steps, mautrix-go v0.34.0
// bridgev2/matrix/provisioning.go and provisioninglogin.go for the paths. Every name, number and
// code in it is made up.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Schema } from "effect";

import { USER } from "../homeserver.ts";

export interface Identity {
  readonly id: string;
  readonly name: string;
  readonly profile: {
    readonly name?: string;
    readonly phone?: string;
    readonly username?: string;
  };
}

/** What the bridge answers the next wait or submitted field with. */
type Next =
  | "rotate"
  | "ask_password"
  | "wrong"
  | Identity
  | { readonly status: number; readonly errcode: string };

/** A wait or an answer the bridge has not answered yet. */
interface Held {
  readonly id: string;
  readonly at: Pending;
  readonly response: ServerResponse;
}

/** Requests to stop a sign-in that wait while `on`, until the test lets each go. */
interface SlowStop {
  on: boolean;
  readonly waiting: (() => void)[];
}

interface Pending {
  readonly step: string;
  readonly cycle: number;
}

const FLOWS = ["phone", "qr", "bot", "manual"].map((id) => ({
  description: `Log in with ${id}`,
  id,
  name: id,
}));

const PREFIX = "fi.mau.telegram.login.";

/** What each of its fields is, by the step that asks it (loginphone.go:75-91,152-164, login.go:266). */
const FIELDS = new Map([
  ["code", { name: "Code", type: "2fa_code" }],
  ["password", { name: "Password", type: "password" }],
  ["phone_number", { name: "Phone number", type: "phone_number" }],
]);

/** The step that asks again, and its instructions (l10n.go:53-57). */
const WRONG = new Map([
  ["code", { said: "Incorrect code", step: "code.incorrect" }],
  [
    "password",
    {
      said: "Incorrect password, please try again. Use the official Telegram app to reset your password if you've forgotten it.",
      step: "password.incorrect",
    },
  ],
  [
    "phone_number",
    {
      said: "Invalid phone number, please try again",
      step: "phone_number.invalid",
    },
  ],
]);

/** qrlogin/token.go:71-73. No real token: it changes with each code. */
export const qrData = (cycle: number) =>
  `tg://login?token=${Buffer.from(`made-up-${cycle}`).toString("base64url")}`;

const Body = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));

const reply = (response: ServerResponse, body: Schema.Json, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
};

export const telegramBridge = (secret: string) => {
  const logins = new Map<string, Identity>();
  const next: Next[] = [];
  const pending = new Map<string, Pending>();
  const started: string[] = [];
  const submitted: Readonly<Record<string, string>>[] = [];
  const cancelled: string[] = [];
  /** The logins signed out, by id, in the order the bridge was asked. */
  const ended: string[] = [];
  /** The sessions open at Telegram, by the sign-in that opened each, with whose they are. One the
   * bridge no longer knows of stays open. */
  const sessions = new Map<string, string>();
  /** The session each login at the bridge runs on. */
  const runsOn = new Map<string, string>();
  /** While `on`, a logout gets no answer the worker can use. */
  const slowLogout = { on: false };
  /** While `on`, a request to stop a sign-in waits until the test lets it go. */
  const slowStop: SlowStop = { on: false, waiting: [] };
  /** What the bridge holds while nothing is scripted. */
  let held: Held | undefined;
  /** The state each login reports, in place of connected. */
  const states = new Map<string, Schema.Json>();

  const qr = (id: string, cycle: number): Schema.Json => {
    pending.set(id, { cycle, step: "show_qr" });
    return {
      display_and_wait: { data: qrData(cycle), type: "qr" },
      instructions: "Scan the QR code on your phone to log in",
      login_id: id,
      step_id: `${PREFIX}show_qr`,
      type: "display_and_wait",
    };
  };
  const ask = (
    id: string,
    field: string,
    step = field,
    instructions = ""
  ): Schema.Json => {
    pending.set(id, { cycle: 0, step });
    return {
      instructions,
      login_id: id,
      step_id: `${PREFIX}${step}`,
      type: "user_input",
      user_input: {
        fields: [
          {
            id: `${PREFIX}${field}`,
            name: FIELDS.get(field)?.name ?? field,
            type: FIELDS.get(field)?.type ?? field,
          },
        ],
      },
    };
  };
  const goOn = (id: string, at: Pending, response: ServerResponse) => {
    const [field = ""] = at.step.split(".", 1);
    const answer = next.shift();
    if (answer === undefined) {
      held = { at, id, response };
      return;
    }
    pending.delete(id);
    if (answer === "rotate") {
      reply(response, qr(id, at.cycle + 1));
    } else if (answer === "ask_password") {
      reply(
        response,
        ask(
          id,
          "password",
          "password",
          "You have two-factor authentication enabled."
        )
      );
    } else if (answer === "wrong") {
      const wrong = WRONG.get(field);
      reply(response, ask(id, field, wrong?.step, wrong?.said));
    } else if ("errcode" in answer) {
      reply(
        response,
        { errcode: answer.errcode, error: "Telegram refused" },
        answer.status
      );
    } else {
      sessions.set(id, answer.id);
      runsOn.set(answer.id, id);
      logins.set(answer.id, answer);
      reply(response, {
        complete: { user_login_id: answer.id },
        instructions: `Successfully logged in as ${answer.name}`,
        login_id: id,
        step_id: `${PREFIX}complete`,
        type: "complete",
      });
    }
  };
  const step = (id: string, path: string, raw: Buffer, to: ServerResponse) => {
    const at = pending.get(id);
    const kind = at?.step === "show_qr" ? "display_and_wait" : "user_input";
    if (
      at === undefined ||
      path !== `/login/step/${id}/${PREFIX}${at.step}/${kind}`
    ) {
      reply(to, { errcode: "M_NOT_FOUND", error: "Login not found" }, 404);
      return;
    }
    if (kind === "display_and_wait") {
      goOn(id, at, to);
      return;
    }
    const given = Schema.decodeUnknownSync(Body)(raw.toString("utf-8"));
    submitted.push(given);
    // A number the bridge took is followed by the code (loginphone.go:93-101,196-236).
    if (at.step.startsWith("phone_number") && next.length === 0) {
      reply(
        to,
        ask(id, "code", "code", "Enter the login code Telegram sent you")
      );
      return;
    }
    goOn(id, at, to);
  };
  const stopped = (id: string, response: ServerResponse) => {
    pending.delete(id);
    cancelled.push(id);
    // What it was answering ends as stopped. A session Telegram has opened meanwhile stays open
    // (provisioninglogin.go:849-862, login.go:212-216).
    if (held?.id === id) {
      reply(held.response, { errcode: "FI.MAU.BRIDGE.LOGIN_CANCELLED" }, 410);
      held = undefined;
    }
    reply(response, {});
  };
  const post = (path: string, raw: Buffer, response: ServerResponse) => {
    const [, section, verb, id = ""] = path.split("/");
    if (section === "logout" && slowLogout.on) {
      reply(response, { errcode: "M_UNKNOWN" }, 503);
    } else if (
      section === "logout" &&
      verb !== undefined &&
      logins.delete(verb)
    ) {
      sessions.delete(runsOn.get(verb) ?? "");
      ended.push(verb);
      reply(response, {});
    } else if (verb === "start") {
      started.push(id);
      const process = `made-up-${started.length}`;
      reply(
        response,
        id === "qr" ? qr(process, 1) : ask(process, "phone_number")
      );
    } else if (verb === "cancel" && pending.has(id)) {
      const stop = () => {
        stopped(id, response);
      };
      if (slowStop.on) {
        slowStop.waiting.push(stop);
      } else {
        stop();
      }
    } else {
      step(id, path, raw, response);
    }
  };
  const handle = (
    request: IncomingMessage,
    raw: Buffer,
    response: ServerResponse
  ) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (
      request.headers.authorization !== `Bearer ${secret}` ||
      url.searchParams.get("user_id") !== USER
    ) {
      reply(response, { errcode: "M_FORBIDDEN" }, 403);
      return;
    }
    const path = url.pathname.replace(/^\/_matrix\/provision\/v3/u, "");
    if (request.method === "POST") {
      post(path, raw, response);
    } else if (path === "/login/flows") {
      reply(response, { flows: FLOWS });
    } else {
      reply(response, {
        login_flows: FLOWS,
        logins: [...logins.values()].map((login) => ({
          id: login.id,
          name: login.name,
          profile: { ...login.profile },
          state: states.get(login.id) ?? { state_event: "CONNECTED" },
        })),
      });
    }
  };
  return {
    cancelled,
    /** The phone confirmed: Telegram has opened the session, the bridge has not said so yet. */
    confirm: (identity: Identity) => {
      if (held === undefined) {
        throw new Error("nothing is shown to confirm");
      }
      sessions.set(held.id, identity.id);
    },
    ended,
    handle,
    /** Whether the bridge is still answering a wait or a submitted field. */
    holds: () => held !== undefined,
    logins,
    next,
    /** Answers what is held with `answer`. */
    release: (answer: Next) => {
      const now = held;
      held = undefined;
      next.push(answer);
      if (now !== undefined) {
        goOn(now.id, now.at, now.response);
      }
    },
    sessions,
    slowLogout,
    slowStop,
    started,
    states,
    submitted,
  };
};
