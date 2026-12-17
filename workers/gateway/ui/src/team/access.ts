import * as Atom from "effect/reactivity/Atom";
import * as Schema from "effect/Schema";

import { Challenge, Poll, Session } from "../../../src/pool-contracts.ts";

export type Result<A> = { ok: true; value: A } | { ok: false; status: number };
export const post = async <A>(
  path: string,
  schema: Schema.Decoder<A>,
  signal: AbortSignal,
  body: Schema.JsonObject = {}
): Promise<Result<A>> => {
  try {
    const response = await fetch(`/pool/v1/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      mode: "same-origin",
      redirect: "error",
      cache: "no-store",
      referrerPolicy: "origin",
      signal: AbortSignal.any([signal, AbortSignal.timeout(25_000)]),
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      return { ok: false, status: response.status };
    }
    return {
      ok: true,
      value: Schema.decodeUnknownSync(schema)(await response.json()),
    };
  } catch {
    return { ok: false, status: 503 };
  }
};

type Phase =
  | { kind: "checking" | "signed-out" | "unavailable" | "logout-failed" }
  | { kind: "challenge"; challenge: typeof Challenge.Type }
  | { kind: "active"; session: typeof Session.Type };
interface Login {
  phase: Phase;
  start: () => void;
  check: () => void;
  logout: () => void;
}
export const sessionState = Atom.make((get): Login => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current = new AbortController();
  const reset = () => {
    clearTimeout(timer);
    current.abort();
    current = new AbortController();
    return current.signal;
  };
  const run = (path: "start" | "session" | "logout") => {
    const signal = reset();
    show({ kind: "checking" });
    const advance = async () => {
      if (path === "logout") {
        const result = await post(path, Schema.Struct({}), signal);
        if (!signal.aborted) {
          show({ kind: result.ok ? "signed-out" : "logout-failed" });
        }
      } else if (path === "start") {
        const result = await post(path, Challenge, signal);
        if (signal.aborted) {
          return;
        }
        if (result.ok) {
          show({ kind: "challenge", challenge: result.value });
          schedule(result.value.interval, signal);
        } else {
          show({ kind: "unavailable" });
        }
      } else {
        await checkSession(signal);
      }
    };
    void advance();
  };
  const actions = {
    check: () => {
      run("session");
    },
    start: () => {
      run("start");
    },
    logout: () => {
      run("logout");
    },
  };
  const show = (phase: Phase) => {
    get.setSelf({ ...actions, phase });
  };
  const active = (session: typeof Session.Type, signal: AbortSignal) => {
    const remaining = session.expiresAt - Date.now();
    if (remaining <= 0) {
      actions.logout();
      return;
    }
    show({ kind: "active", session });
    timer = setTimeout(
      () => {
        void checkSession(signal);
      },
      Math.min(30_000, remaining)
    );
  };
  const fail = (status: number) => {
    show({ kind: status === 401 ? "signed-out" : "unavailable" });
  };
  const checkSession = async (signal: AbortSignal) => {
    const result = await post("session", Session, signal);
    if (signal.aborted) {
      return;
    }
    if (result.ok) {
      active(result.value, signal);
    } else {
      fail(result.status);
    }
  };
  const schedule = (seconds: number, signal: AbortSignal) => {
    const poll = async () => {
      const result = await post("poll", Poll, signal);
      if (signal.aborted) {
        return;
      }
      if (!result.ok) {
        fail(result.status);
      } else if ("pending" in result.value) {
        schedule(
          seconds + (result.value.pending === "slow_down" ? 5 : 0),
          signal
        );
      } else {
        active(result.value, signal);
      }
    };
    timer = setTimeout(() => {
      void poll();
    }, seconds * 1000);
  };
  get.addFinalizer(() => {
    clearTimeout(timer);
    current.abort();
  });
  void checkSession(current.signal);
  return { ...actions, phase: { kind: "checking" } };
});
