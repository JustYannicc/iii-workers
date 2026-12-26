// The decision page on a real socket, in front of a stand-in for approval-gate that
// behaves as the gate does: it takes a decision only with this page's signature over its own
// single-use challenge, and only for the call it holds.
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";
import type { KeyObject } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import type { IncomingMessage, OutgoingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { Effect, Exit, Layer, Schema, Scope } from "effect";
import { withLogger } from "evlog/effect";
import { CallFailed, implement, serve, testLayer } from "iii-effect";
import type { EvlogLogger, IIIWorker } from "iii-effect";
import { notify } from "notify/contracts";
import { argumentsDigest, canonicalJson } from "person-approval/canonical";

import { listAlways, sessionTitle } from "../src/decide/always.ts";
import type { Always } from "../src/decide/always.ts";
import { waitingOutcome } from "../src/decide/ended.ts";
import {
  challenge,
  isOutside,
  listPending,
  readHeld,
  resolve,
  takeBack,
} from "../src/decide/gate.ts";
import type { HeldCall } from "../src/decide/gate.ts";
import { makeListener } from "../src/decide/listener.ts";
import { invite } from "../src/decide/passkeys.ts";
import { heldId } from "../src/decide/place.ts";
import type { Place } from "../src/decide/place.ts";
import { listen } from "../src/decide/socket.ts";
import { askedBy, phone } from "./phone.ts";
import type { Lies } from "./phone.ts";

const HOST = "page.example.org:8765";
export const ORIGIN = `https://${HOST}`;

export const held: HeldCall = {
  account: "Work",
  arguments: { text: "Hello <b>there</b>", to: "#team" },
  asked_by: "Plan the week",
  function_call_id: "c_1",
  function_id: "chat::send",
  held_by_gate: true,
  kind: "function",
  pending_at: 1000,
  session_id: "s_1",
  summary: "Send a message to #team",
};
export const link = `/decide/${heldId(held.session_id, held.function_call_id)}`;

/** What the server that ends HTTPS passes on to the socket. */
export const fromPhone = { host: HOST, "x-forwarded-proto": "https" };
/** What a browser adds to this page's own form. */
export const fromPage = {
  "content-type": "application/x-www-form-urlencoded",
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
};
export const fromBoth = { ...fromPhone, ...fromPage };

export const tokenOf = (html: string) =>
  /name="token" value="(?<token>[\w.-]+)"/u.exec(html)?.groups?.token ?? "";

/** SSH's framing: each field is its length and its bytes. */
const fieldsOf = (bytes: Buffer): readonly Buffer[] => {
  if (bytes.length === 0) {
    return [];
  }
  const end = 4 + bytes.readUInt32BE(0);
  return [bytes.subarray(4, end), ...fieldsOf(bytes.subarray(end))];
};
const framed = (value: Buffer | string) => {
  const bytes = Buffer.from(value);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  return Buffer.concat([size, bytes]);
};
const MAGIC = Buffer.from("SSHSIG");

interface GateState {
  /** The calls it holds now. */
  calls: readonly HeldCall[];
  /** Rows of its list that this page does not know. */
  strange?: readonly Readonly<Record<string, boolean | string>>[];
  /** What it lets through for the rest of a chat. */
  always: readonly Omit<Always, "chat">[];
  /** Whether this page's Allow may cover the function's later calls. */
  mayAlways?: boolean;
  /** The title of the first chat. */
  title?: string;
  /** Functions that do not answer. */
  readonly silent: Set<string>;
  /** How many it lists at a time; all of them when undefined. */
  pageSize?: number;
  /** Told each time it was asked to end one. */
  onTakenBack?: () => void;
  /** A session whose approvals it fails to end. */
  stuck?: string;
  /** Nothing answers, as while it restarts. */
  down?: boolean;
  /** What the next call it settles asks for under the same id. */
  followUp?: readonly HeldCall[] | undefined;
  /** Keeps a decision it took from being answered until this ends. */
  answersAfter?: Promise<unknown>;
  /** How it ends a decision it took; as the gate does when undefined. */
  ends?: "lost" | "refused" | "refused_late";
  /** What became of calls that are gone, by their call id. A gate that can't say it when undefined. */
  outcomes?: Readonly<
    Record<
      string,
      | CallFailed
      | typeof waitingOutcome.output.Type
      /** No answer at all. */
      | "never"
      /** An answer the page can't read. */
      | { readonly state: number }
    >
  >;
  /** The outcome it names instead of its own. */
  says?: string;
  readonly released: string[];
  readonly told: string[];
  /** What the person was sent. */
  readonly notices: (typeof notify.input.Type)[];
}

/** In its list the gate says nothing of what a call from outside holds. */
const listed = (call: HeldCall): HeldCall => {
  if (!isOutside(call)) {
    return call;
  }
  const { account: _in, arguments: _values, summary: _line, ...rest } = call;
  return rest;
};

interface Options {
  /** Whether the device counts its uses, as one that keeps its key does. */
  readonly counts?: boolean;
  /** Whether its passkey may be copied to other devices. */
  readonly syncs?: boolean;
  /** Without a passkey made and a session opened first. */
  readonly signedIn?: boolean;
}

export const decideWorld = async (
  first: HeldCall = held,
  options: Options = {}
) => {
  const { privateKey } = generateKeyPairSync("ed25519");
  const publicKey = createPublicKey(privateKey);
  const gate: GateState = {
    always: [],
    calls: [first],
    notices: [],
    released: [],
    silent: new Set(),
    told: [],
  };
  const open = new Map<string, string>();
  let issued = 0;
  const isSigned = (signature: string, message: string) => {
    const blob = Buffer.from(
      signature.replaceAll(/-----[A-Z ]+-----|\s/gu, ""),
      "base64"
    );
    const fields = fieldsOf(blob.subarray(10));
    const namespace = fields.at(1);
    const raw = fieldsOf(fields.at(4) ?? Buffer.alloc(0)).at(1);
    return (
      namespace?.toString() === "approval" &&
      raw !== undefined &&
      verify(
        null,
        Buffer.concat([
          MAGIC,
          framed("approval"),
          framed(""),
          framed("sha512"),
          framed(createHash("sha512").update(message).digest()),
        ]),
        publicKey,
        raw
      )
    );
  };
  const standin = serve(
    implement(notify, (notice) =>
      Effect.sync(() => {
        gate.notices.push(notice);
        return { chat: "own", message: "1" };
      })
    ),
    implement(listPending, ({ cursor }) =>
      Effect.sync(() => {
        const from = Number(cursor ?? 0);
        const to = from + (gate.pageSize ?? gate.calls.length);
        return {
          pending: [
            ...(from === 0 ? (gate.strange ?? []) : []),
            ...gate.calls.slice(from, to).map(listed),
          ],
          ...(to < gate.calls.length && { next_cursor: String(to) }),
        };
      })
    ),
    implement(readHeld, ({ function_call_id: id, nonce, signature }) =>
      Effect.sync(() => {
        const message = open.get(nonce);
        open.delete(nonce);
        if (message === undefined || !isSigned(signature, message)) {
          return null;
        }
        const found = gate.calls.find((each) => each.function_call_id === id);
        return found === undefined
          ? null
          : {
              pending: found,
              ...(gate.mayAlways === true && { may_approve_always: true }),
            };
      })
    ),
    implement(challenge, ({ function_id: asked, request: decision }) =>
      Effect.sync(() => {
        issued += 1;
        const nonce = `nonce-${issued}`;
        const now =
          "function_call_id" in decision
            ? gate.calls.find(
                (each) => each.function_call_id === decision.function_call_id
              )
            : undefined;
        const message = canonicalJson({
          decision: asked,
          // As the gate: nothing at all once it holds no such call.
          held:
            now === undefined
              ? null
              : {
                  arguments_digest:
                    now.arguments === undefined
                      ? null
                      : argumentsDigest(now.arguments),
                },
          nonce,
          request: Schema.decodeUnknownSync(Schema.Json)(decision),
          v: 2,
        });
        open.set(nonce, message);
        return { message, nonce };
      })
    ),
    implement(resolve, ({ nonce, signature, ...decision }) =>
      Effect.promise(async () => {
        const message = open.get(nonce);
        open.delete(nonce);
        if (message === undefined || !isSigned(signature, message)) {
          return { outcome: "badly signed", resolved: false };
        }
        gate.told.push(decision.decision);
        const now = gate.calls.find(
          (each) =>
            each.function_call_id === decision.function_call_id &&
            // One from outside that runs takes no second decision.
            !(isOutside(each) && each.approved === true) &&
            // Only an allow is tied to what was shown.
            (decision.decision === "deny" ||
              each.pending_at === decision.expected.pending_at)
        );
        if (now === undefined) {
          return { outcome: "already_settled", resolved: false };
        }
        // As the gate: an allowed call can come back with a request of its own; a deny ends it.
        // One from outside stays, marked, while the gate runs it.
        const running = isOutside(now) ? [{ ...now, approved: true }] : [];
        const next =
          decision.decision === "allow" ? (gate.followUp ?? running) : [];
        gate.followUp = undefined;
        gate.calls = gate.calls.flatMap((each) =>
          each === now ? next : [each]
        );
        if (decision.decision === "allow") {
          gate.released.push(now.function_call_id);
        }
        const isAlways =
          decision.approve_always === true && gate.mayAlways === true;
        if (isAlways) {
          gate.always = [
            {
              function_id: now.function_id,
              granted_at: Date.now(),
              session_id: now.session_id,
            },
          ];
        }
        await gate.answersAfter;
        return {
          outcome:
            next.length === 0 || next === running ? "settled" : "waiting",
          resolved: true,
          ...(isAlways && { approved_always: true }),
        };
      })
    ),
    implement(listAlways, () =>
      Effect.sync(() => ({ granted: [...gate.always] }))
    ),
    implement(takeBack, ({ nonce, signature, ...named }) =>
      Effect.sync(() => {
        if (named.session_id === gate.stuck) {
          throw new Error("stuck");
        }
        const message = open.get(nonce);
        open.delete(nonce);
        const left = gate.always.filter(
          (each) =>
            message === undefined ||
            !isSigned(signature, message) ||
            each.session_id !== named.session_id ||
            each.function_id !== named.function_id ||
            each.namespace !== named.namespace
        );
        const revoked = left.length < gate.always.length;
        gate.always = left;
        gate.onTakenBack?.();
        return { revoked };
      })
    ),
    implement(sessionTitle, ({ session_id: session }) =>
      Effect.succeed(
        session === "s_1"
          ? { meta: { title: gate.title ?? "Plan <the> week" } }
          : null
      )
    )
  );
  const scope = Effect.runSync(Scope.make());
  const context = await Effect.runPromise(
    Layer.buildWithScope(
      standin.pipe(
        Layer.provideMerge(
          testLayer({
            intercept: ({ functionId, payload }, proceed) => {
              if (functionId === waitingOutcome.id && gate.down !== true) {
                const { function_call_id: id } = Schema.decodeUnknownSync(
                  waitingOutcome.input
                )(payload);
                const outcome = gate.outcomes?.[id];
                if (outcome === "never") {
                  return Effect.never;
                }
                if (outcome instanceof CallFailed) {
                  return Effect.fail(outcome);
                }
                return outcome === undefined
                  ? Effect.fail(
                      new CallFailed({
                        code:
                          gate.outcomes === undefined
                            ? "function_not_found"
                            : "invocation_failed",
                        functionId,
                        message:
                          gate.outcomes === undefined
                            ? "no such function"
                            : "handler error: approval/not_found: not known",
                      })
                    )
                  : Effect.succeed(outcome);
              }
              if (gate.down === true || gate.silent.has(functionId)) {
                return Effect.fail(
                  new CallFailed({
                    code: "function_not_found",
                    functionId,
                    message: "no such function",
                  })
                );
              }
              if (
                functionId !== resolve.id ||
                (gate.ends === undefined && gate.says === undefined)
              ) {
                return proceed;
              }
              if (gate.ends === "refused") {
                return Effect.fail(
                  new CallFailed({
                    code: "invocation_failed",
                    functionId,
                    message:
                      "handler error: approval/invalid_payload: the call changed since it was shown",
                  })
                );
              }
              return proceed.pipe(
                Effect.andThen(
                  gate.says === undefined
                    ? Effect.fail(
                        new CallFailed({
                          code:
                            gate.ends === "lost"
                              ? "TIMEOUT"
                              : "invocation_failed",
                          functionId,
                          message:
                            gate.ends === "lost"
                              ? "invocation timed out"
                              : "handler error: approval/harness_unavailable: approval/invalid_payload",
                        })
                      )
                    : Effect.succeed({ outcome: gate.says, resolved: true })
                )
              );
            },
            name: "inbox",
          })
        )
      ),
      scope
    )
  );
  const folder = mkdtempSync(path.join(tmpdir(), "inbox-"));
  const socket = path.join(folder, "page.sock");
  const place: Place = {
    folder,
    key: privateKey,
    origin: ORIGIN,
    rpId: "page.example.org",
    socket,
  };
  const server = await Effect.runPromise(
    makeListener(place).pipe(Effect.provide(context))
  );
  await Effect.runPromise(listen(server, socket).pipe(Scope.provide(scope)));

  // Not fetch: it sets Host, Origin and Sec-Fetch-Site itself.
  let cookie = "";
  /** What each showing asks the device to sign, by its token. */
  const asked = new Map<string, string>();
  const send = async (
    method: string,
    to: string,
    headers: OutgoingHttpHeaders,
    body = ""
  ) => {
    const answered = Promise.withResolvers<IncomingMessage>();
    request(
      {
        headers: {
          cookie,
          ...headers,
          "content-length": Buffer.byteLength(body),
        },
        method,
        path: to,
        socketPath: socket,
      },
      answered.resolve
    ).end(body);
    const response = await answered.promise;
    const html = await text(response);
    for (const answer of ["allow", "always"]) {
      const challenged = askedBy(html, answer);
      if (challenged !== undefined) {
        asked.set(`${tokenOf(html)} ${answer}`, challenged);
      }
    }
    return { headers: response.headers, html, status: response.statusCode };
  };
  /** Sends an answer's headers, does something, and only then sends its form. */
  const answerSlowly = async (
    token: string,
    decision: string,
    meanwhile: () => void
  ) => {
    const body = new URLSearchParams({ decision, token }).toString();
    const answered = Promise.withResolvers<IncomingMessage>();
    const arrived = once(server, "request");
    const sent = request(
      {
        headers: {
          cookie,
          ...fromBoth,
          "content-length": Buffer.byteLength(body),
        },
        method: "POST",
        path: "/decide",
        socketPath: socket,
      },
      answered.resolve
    );
    sent.flushHeaders();
    await arrived;
    meanwhile();
    sent.end(body);
    const response = await answered.promise;
    return { html: await text(response), status: response.statusCode };
  };
  const post = async (
    to: string,
    fields: Readonly<Record<string, string>>,
    headers: OutgoingHttpHeaders = fromBoth
  ) => await send("POST", to, headers, new URLSearchParams(fields).toString());

  const device = phone(ORIGIN, options);
  /** Makes a passkey on a device from a link, as the person does. */
  const register = async (
    invited = invite(folder, Date.now()),
    made = device,
    lies: Lies = {}
  ) => {
    const started = await post("/decide/register", {
      link: invited,
      step: "start",
    });
    const challenged = askedBy(started.html, "make");
    return challenged === undefined
      ? started
      : await post("/decide/register", {
          proof: made.make(challenged, lies),
          step: "make",
          token: tokenOf(started.html),
        });
  };
  /** Signs in with a passkey and keeps the session, when it gets one. */
  const signIn = async (
    to = "/decide",
    made = device,
    lies: Lies = {},
    headers: OutgoingHttpHeaders = fromBoth
  ) => {
    const shown = await send("GET", to, { ...fromPhone, cookie: "" });
    const entered = await post(
      "/decide/sign-in",
      {
        proof: made.sign(askedBy(shown.html, "sign-in") ?? "", lies),
        to,
        token: tokenOf(shown.html),
      },
      headers
    );
    const [given] = entered.headers["set-cookie"] ?? [];
    cookie = given?.split(";")[0] ?? cookie;
    return entered;
  };
  if (options.signedIn !== false) {
    await register();
    await signIn();
  }
  return {
    answer: async (
      token: string,
      decision: string,
      headers: OutgoingHttpHeaders = fromBoth,
      proof = device.sign(asked.get(`${token} ${decision}`) ?? "")
    ) =>
      await post(
        "/decide",
        { decision, token, ...(decision !== "deny" && { proof }) },
        headers
      ),
    close: async () => {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      rmSync(folder, { force: true, recursive: true });
    },
    answerSlowly,
    /** The challenge a showing asks the device to sign for one answer. */
    challengeFor: (token: string, decision: string) =>
      asked.get(`${token} ${decision}`) ?? "",
    device,
    folder,
    gate,
    post,
    /** Runs what the worker does by itself, with the page's key. */
    runInside: async <A, E>(
      work: (key: KeyObject) => Effect.Effect<A, E, IIIWorker | EvlogLogger>
    ) =>
      await Effect.runPromise(
        work(privateKey).pipe(withLogger("test"), Effect.provide(context))
      ),
    place,
    register,
    signIn,
    /** Posts a "Take back", as the list's button does. */
    takeBack: async (id: string, headers: OutgoingHttpHeaders = fromBoth) =>
      await post("/decide/always", { always: id }, headers),
    open: async (to = link) => await send("GET", to, fromPhone),
    send,
  };
};
