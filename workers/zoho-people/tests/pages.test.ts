// The other route, against a stand-in for iii's browser worker: a tab per call, the web app at the
// account's data centre, the sign-in left to the person, and the Check-in button when the API
// refuses the person's role.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, implement, serve } from "iii-effect";
import { test } from "vitest";

import {
  BrowserUnavailable,
  checkIn,
  readPage,
  ServiceRefused,
  signIn,
  WebSignInRequired,
} from "../src/contracts.ts";
import {
  act,
  elements,
  handoff,
  navigate,
  startSession,
  stopSession,
} from "../src/web/browser.ts";
import { gated, gateLayer, once } from "./gate.ts";
import { standIn, zoho } from "./stand-in.ts";

/** The browser worker and the gate, both beside the worker. */
const withGate = (layer: ReturnType<typeof browser>["layer"]) => ({
  ...gated,
  others: Layer.mergeAll(layer, gateLayer),
});

const PORTAL = "https://people.zoho.eu/acme/zp";

/** A browser whose profile is signed in to Zoho, or not, and what was asked of it. */
const browser = (options: {
  signedIn: boolean;
  buttons?: string[];
  busyReads?: number;
}) => {
  const calls: { id: string; input: unknown }[] = [];
  let busy = options.busyReads ?? 0;
  // The person signs in during a handoff; the profile keeps it for later tabs.
  let { signedIn } = options;
  let at = "";
  const seen = <A>(id: string, input: unknown, answer: A) => {
    calls.push({ id, input });
    return Effect.succeed(answer);
  };
  const layer = serve(
    implement(startSession, (input) => {
      at = signedIn
        ? `${PORTAL}#home/dashboard`
        : "https://accounts.zoho.eu/signin";
      return seen(startSession.id, input, { session_id: "tab1", url: at });
    }),
    implement(navigate, (input) => {
      at = input.url;
      return seen(navigate.id, input, {
        ok: true,
        title: "Zoho People",
        url: at,
      });
    }),
    implement(elements, (input) => {
      busy -= 1;
      return seen(elements.id, input, {
        busy: busy >= 0,
        elements: (options.buttons ?? []).map((label, index) => ({
          label,
          ref: `n${String(index + 1)}`,
          role: "button",
        })),
        text:
          busy >= 0 ? "" : "Attendance Summary\nMon 05 08:15 - 20:00 11:45 Hrs",
        title: "Zoho People",
        url: at,
      });
    }),
    implement(act, (input) => seen(act.id, input, { ok: true })),
    implement(handoff, (input) => {
      signedIn = true;
      return seen(handoff.id, input, {
        confirmed: true,
        url: `${PORTAL}#home/dashboard`,
        via: "in_page",
      });
    }),
    implement(stopSession, (input) => seen(stopSession.id, input, {}))
  );
  return { calls, layer };
};

test("a page is read only once a sign-in is recorded for the account, at its data centre, and its tab is closed", async () => {
  const fake = browser({ busyReads: 2, signedIn: false });
  const { run } = standIn(zoho({}), withGate(fake.layer));
  const before = await run(call(readPage, { page: "home/dashboard" }));
  assert.ok(
    before._tag === "Failure" && before.failure instanceof WebSignInRequired
  );
  assert.match(before.failure.message, /zoho-people::pages::sign-in/u);
  assert.equal(
    fake.calls.length,
    0,
    "no tab is opened for an account not signed in"
  );

  const result = await run(
    Effect.andThen(
      call(signIn, {}),
      call(readPage, { page: "attendance/entry/summary-mode:list" })
    )
  );
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success, {
    text: "Attendance Summary\nMon 05 08:15 - 20:00 11:45 Hrs",
    title: "Zoho People",
    url: `${PORTAL}#attendance/entry/summary-mode:list`,
  });
  const starts = fake.calls.filter(
    (each) => each.id === "browser::sessions::start"
  );
  assert.deepEqual(
    starts.map((each) => each.input),
    [
      { ttl_ms: 360_000, url: "https://people.zoho.eu/" },
      { ttl_ms: 303_000, url: "https://people.zoho.eu/" },
    ]
  );
  assert.equal(fake.calls.at(-1)?.id, "browser::sessions::stop");
});

test("signing in hands the tab to the person, with a wait as long as the sign-in may take", async () => {
  const fake = browser({ signedIn: false });
  const { run } = standIn(zoho({}), withGate(fake.layer));
  const result = await run(call(signIn, {}));
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, {
    signed_in: true,
    url: `${PORTAL}#home/dashboard`,
  });
  const asked = fake.calls.find((each) => each.id === "browser::handoff");
  assert.deepEqual(asked?.input, {
    confirm_label: "I'm signed in",
    instructions:
      "Sign in to Zoho People as ada@example.com, then press the button.",
    session_id: "tab1",
    timeout_ms: 60_000,
  });
});

test("a browser signed in to Zoho as someone not recorded is asked to sign out first", async () => {
  const fake = browser({ signedIn: true });
  const { run } = standIn(zoho({}), withGate(fake.layer));
  const result = await run(call(signIn, {}));
  assert.ok(result._tag === "Success");
  const asked = fake.calls.find((each) => each.id === "browser::handoff");
  assert.match(
    String(Reflect.get(asked?.input ?? {}, "instructions")),
    /^This browser is signed in to Zoho, but not known to be ada@example.com\. Sign out/u
  );
});

const REFUSED = zoho({
  response: {
    errors: { code: 7038, message: "Permission denied" },
    status: 1,
  },
});

test("check-in uses the API, and only a refusal for the person's role sends it to the page's button", async () => {
  const api = standIn(
    zoho({ message: "Request processed successfully.", status: "success" }),
    gated
  );
  const direct = await api.run(once(checkIn, {}));
  assert.ok(direct._tag === "Success");
  assert.equal(api.sent[0]?.path, "/api/v3/attendance/entries/in");

  const fake = browser({ buttons: ["Settings", "Check-in"], signedIn: false });
  const refused = standIn(REFUSED, withGate(fake.layer));
  const viaPage = await refused.run(
    Effect.andThen(call(signIn, {}), once(checkIn, { note: "Late train" }))
  );
  assert.ok(
    viaPage._tag === "Success",
    String(viaPage._tag === "Failure" && viaPage.failure)
  );
  assert.deepEqual(
    fake.calls.find((each) => each.id === "browser::act")?.input,
    { action: "click", ref: "n2", session_id: "tab1" }
  );
  // The button takes no note, and the answer says so.
  assert.deepEqual(viaPage.success, { note_left_out: true, ok: true });
});

test("check-in never falls back to the page for a refusal that is not about permission", async () => {
  const fake = browser({ buttons: ["Check-in"], signedIn: true });
  const { run } = standIn(
    zoho({
      response: {
        errors: { code: 8008, message: "Cannot log time during Weekend" },
        status: 1,
      },
    }),
    withGate(fake.layer)
  );
  const result = await run(once(checkIn, {}));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof ServiceRefused
  );
  assert.equal(fake.calls.length, 0);
});

test("without the button on the page, check-in fails plainly rather than clicking anything else", async () => {
  const fake = browser({ buttons: ["Check-out"], signedIn: false });
  const { run } = standIn(REFUSED, withGate(fake.layer));
  const result = await run(Effect.andThen(call(signIn, {}), once(checkIn, {})));
  assert.ok(
    result._tag === "Failure" && result.failure instanceof BrowserUnavailable
  );
  assert.equal(
    fake.calls.some((each) => each.id === "browser::act"),
    false
  );
});
