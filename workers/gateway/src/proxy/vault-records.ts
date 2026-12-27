// secrets 0.2.6. Configuring a backend changes only new records. Inspect
// each existing record independently, without keeping hints or fingerprints.
import { Clock, Effect, Exit, Redacted, Schema } from "effect";
import { call, defineFunction } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import { resolveSecret } from "iii-effect-adapters/secrets";
import { payloadsOffTraces } from "iii-effect/private";

import { RecordUnread, stampOf } from "./vault-marks.ts";
import type { RecordKind, RecordMarks } from "./vault-marks.ts";

export class VaultRefused extends Schema.TaggedError<VaultRefused>()(
  "VaultRefused",
  {}
) {}
export const denied = () => new VaultRefused();

// Something between here and the record's metadata did not answer. That says
// nothing about the record, so the caller may keep what it has and ask again.
const unanswered = Effect.fail("unanswered" as const);

export const isEnvelope = (text: string) =>
  text.length >= 40 && text.length <= 65_536 && /^[A-Za-z0-9_-]+$/u.test(text);

// Only the managed writer can mint an empty version. The proxy may
// supply one as the expected version for sign-in, never as a replacement.
export const emptyMarker = (raw: string) =>
  /^pool-v1\.empty\.[a-f0-9]{64}$/u.test(raw);

export const kindOf = (raw: string): RecordKind => {
  if (emptyMarker(raw)) {
    return "marker";
  }
  return raw === "empty" || isEnvelope(raw) ? "record" : "other";
};

const record = defineFunction({
  id: "secrets::get",
  description: "Check the vault record's storage worker and allowed readers.",
  input: Schema.Struct({ name: Schema.String, store: Schema.Literal("vault") }),
  output: Schema.NullOr(
    Schema.Struct({
      name: Schema.String,
      ref: Schema.String,
      store: Schema.String,
      backend: Schema.optionalKey(Schema.String),
      consumers: Schema.Array(Schema.String),
      fingerprint: Schema.optionalKey(Schema.NullOr(Schema.String)),
      created_at: Schema.optionalKey(Schema.String),
      updated_at: Schema.optionalKey(Schema.String),
    })
  ),
});

const status = defineFunction({
  id: "secrets::status",
  description: "Check that the master key matches the vault.",
  input: Schema.Struct({}),
  output: Schema.Struct({ key: Schema.Struct({ ok: Schema.Boolean }) }),
});

export interface VaultPolicy {
  readonly consumer?: "pools" | "gateway";
  readonly expectedBackend: string;
  readonly accounts: readonly string[];
  readonly serviceAccounts?: readonly string[];
  readonly inactiveAccounts?: readonly string[];
  /** Absent for a personal Gateway: every read then asks the store. */
  readonly marks?: RecordMarks;
}

const slot = /^[a-z][a-z0-9-]{0,47}$/u;
export const validPolicy = (options: VaultPolicy) => {
  const {
    accounts,
    serviceAccounts = [],
    inactiveAccounts = [],
    expectedBackend,
    consumer = "gateway",
  } = options;
  const services = [...serviceAccounts, ...inactiveAccounts];
  return (
    (consumer === "gateway" || consumer === "pools") &&
    Schema.is(Schema.String)(expectedBackend) &&
    slot.test(expectedBackend) &&
    accounts.length > 0 &&
    accounts.every((name) => slot.test(name)) &&
    new Set(accounts).size === accounts.length &&
    new Set(services).size === services.length &&
    services.every((name) => accounts.includes(name))
  );
};

const matches = (name: string, policy: VaultPolicy) =>
  Effect.gen(function* checkRecord() {
    // validPolicy has already refused any other consumer.
    const consumer = policy.consumer ?? "gateway";
    const meta = yield* call(record, { name, store: "vault" }).pipe(
      Effect.catch(() => unanswered)
    );
    if (
      !meta ||
      meta.name !== name ||
      meta.ref !== `secret://${name}` ||
      meta.store !== "vault" ||
      meta.backend !== policy.expectedBackend ||
      meta.consumers.length !== 1 ||
      meta.consumers[0] !== consumer
    ) {
      return yield* Effect.fail(denied());
    }
    // Any change made through the secrets worker shows here. A worker that
    // leaves one out gives nothing to compare, so its records are always read.
    return meta.fingerprint !== undefined &&
      meta.fingerprint !== null &&
      meta.created_at !== undefined &&
      meta.updated_at !== undefined
      ? stampOf(meta.fingerprint, meta.created_at, meta.updated_at)
      : undefined;
  });

export const verifySlot = (policy: VaultPolicy, account: string) =>
  Effect.gen(function* verifyVaultSlot() {
    if (
      !payloadsOffTraces() ||
      !validPolicy(policy) ||
      !policy.accounts.includes(account)
    ) {
      return yield* Effect.fail(denied());
    }
    const { key } = yield* call(status, {}).pipe(
      Effect.catch(() => unanswered)
    );
    if (!key.ok) {
      return yield* Effect.fail(denied());
    }
    const envelope = yield* matches(`pool.${account}`, policy);
    const service =
      policy.serviceAccounts?.includes(account) === true
        ? yield* matches(`pool-key.${account}`, policy)
        : undefined;
    return { envelope, service };
  }).pipe(Effect.withTracerEnabled(false));

const noSettle = Effect.undefined;

const nameOf = (account: string, service: boolean) =>
  `${service ? "pool-key" : "pool"}.${account}`;

const allowed = (policy: VaultPolicy, account: string, service: boolean) =>
  !service || policy.serviceAccounts?.includes(account) === true;

// A caller waits five seconds for a plain read or a readiness check. With an
// answer to fall back on, end the store's part earlier, so a store that hangs
// leaves time for it. Without one the store has the whole time.
const readMs = 3500;
const lookMs = 1000;
// Nobody waits for a due record that is read beside. The secrets worker gives
// its store eight seconds, and fourteen records take a slow one several rounds.
const besideMs = 10_000;

/** Reads the record from its store, whatever is known of it. However it ends,
 * `settle` is told whether it brought a record a slot can hold: a refusal, a
 * timeout, a caller that left and unusable content all count as a failure. */
export const readRecord = (
  policy: VaultPolicy,
  account: string,
  service = false,
  begun?: (good: boolean) => Effect.Effect<void>
) =>
  Effect.gen(function* readGrantedRecord() {
    if (!allowed(policy, account, service)) {
      return yield* Effect.fail(denied());
    }
    const name = nameOf(account, service);
    const { marks } = policy;
    const at = yield* Clock.monotonicTimeNanos;
    const wall = yield* Clock.currentTimeMillis;
    const before = yield* verifySlot(policy, account).pipe(
      Effect.onError(() => begun?.(false) ?? Effect.void)
    );
    const stamp = service ? before.service : before.envelope;
    const settle =
      begun ?? (yield* marks?.begin(name, stamp, true) ?? noSettle);
    let good = false;
    return yield* Effect.gen(function* askStore() {
      const value = yield* resolveSecret(`secret://${name}`).pipe(
        Effect.tapError(({ code }) =>
          Effect.sync(() => {
            // The secrets worker itself refused: no such record, or not ours.
            if (code === "SECRET_NOT_FOUND" || code === "SECRET_FORBIDDEN") {
              marks?.drop(name, at);
            }
          })
        )
      );
      marks?.answered(at);
      const after = yield* verifySlot(policy, account);
      // The adapter labels a redacted value with its reference, which here
      // includes the private slot name. Drop the label before returning it.
      const granted = Redacted.make(Redacted.value(value));
      const raw = Redacted.value(granted);
      const kind = kindOf(raw);
      good = service || kind !== "other";
      const shown = service ? after.service : after.envelope;
      if (good && stamp !== undefined && stamp === shown) {
        marks?.confirm(name, { value: raw, kind }, stamp, at, wall);
      } else if (
        stamp === undefined ||
        shown === undefined ||
        stamp === shown
      ) {
        marks?.drop(name, at);
      }
      // Replaced meanwhile: the old mark vouches for nothing any more, and still
      // tells a live answer that its record was replaced.
      return granted;
    }).pipe(
      Effect.onExit((exit) =>
        settle === undefined
          ? Effect.void
          : settle(Exit.isSuccess(exit) && good)
      )
    );
  }).pipe(Effect.mapError(denied), Effect.withTracerEnabled(false));

/** What a read found. Without `value`, the caller's record is still the slot's. */
interface Found {
  readonly kind: RecordKind;
  readonly value?: Redacted.Redacted;
}

const vouched = (
  mark: { readonly digest: string; readonly kind: RecordKind } | undefined,
  known: string | undefined
): Found | undefined =>
  mark !== undefined && mark.digest === known ? { kind: mark.kind } : undefined;

/** Reads the slot's record unless the caller's, known by its mark, is still
 * the one there. The mark only asks: what vouches is this writer's own read of
 * the same record, and every check of `verifySlot` runs either way.
 * A record that is due while its last read still counts is read beside the
 * caller, who has the answer of that last read. All accounts are due together,
 * and a store that needs a second for each would hold everybody up.
 * `heldEmpty`: the slot was signed out, so only an empty marker may answer.
 * `probe`: a readiness check asks, which needs to know of a limit. */
export const readUnlessKnown = (
  policy: VaultPolicy,
  account: string,
  service: boolean,
  known: string | undefined,
  asked: { readonly heldEmpty?: boolean; readonly probe?: boolean } = {}
): Effect.Effect<
  Found,
  VaultRefused | RecordUnread | "unanswered",
  IIIWorker
> =>
  Effect.gen(function* readOrConfirm() {
    const { heldEmpty = false, probe = false } = asked;
    const { marks } = policy;
    if (!marks) {
      const value = yield* readRecord(policy, account, service);
      return { value, kind: kindOf(Redacted.value(value)) };
    }
    if (!allowed(policy, account, service)) {
      return yield* Effect.fail(denied());
    }
    const name = nameOf(account, service);
    const stampNow = verifySlot(policy, account).pipe(
      Effect.map((stamps) => (service ? stamps.service : stamps.envelope))
    );
    const vouch = (stamp: string | undefined) =>
      marks
        .fresh(name, stamp)
        .pipe(
          Effect.flatMap((mark) =>
            heldEmpty && mark !== undefined && mark.kind !== "marker"
              ? Effect.fail(denied())
              : Effect.succeed(vouched(mark, known))
          )
        );
    const shown = yield* stampNow;
    const sure = yield* vouch(shown);
    if (sure) {
      return sure;
    }
    const lastRead = yield* marks.held(name, shown);
    // A signed-out slot goes on with its empty marker, and with nothing else.
    const counts =
      heldEmpty && lastRead?.kind !== "marker"
        ? undefined
        : vouched(lastRead, known);
    if (counts) {
      const read = Effect.gen(function* readDue() {
        // Another caller's read may have ended since this one looked.
        if (yield* marks.fresh(name, shown)) {
          return;
        }
        const settle = yield* marks.beginRead(name, shown);
        if (settle) {
          yield* readRecord(policy, account, service, settle).pipe(
            Effect.timeout(besideMs)
          );
        }
      });
      yield* marks.readBeside(name, read);
      return counts;
    }
    const joined = yield* Clock.monotonicTimeNanos;
    return yield* Effect.gen(function* takeTurn() {
      const stamp = yield* stampNow;
      const made = yield* vouch(stamp);
      if (made) {
        return made;
      }
      const since = yield* Clock.monotonicTimeNanos;
      const settle = yield* marks.beginRead(name, stamp);
      if (settle) {
        const reading = readRecord(policy, account, service, settle);
        const read = yield* Effect.option(
          marks.names(name, known)
            ? reading.pipe(Effect.timeout(readMs))
            : reading
        );
        if (read._tag === "Some") {
          const kind = kindOf(Redacted.value(read.value));
          if (!service && kind === "other") {
            // Nothing a slot can hold. That puts only this one out.
            return yield* new RecordUnread({
              limited: false,
              replaced: false,
              intact: false,
            });
          }
          return marks.digest(Redacted.value(read.value)) === known
            ? { kind }
            : { kind, value: read.value };
        }
      }
      // The read failed or may not be made. The record may have changed while
      // the store was asked, so compare it once more.
      const held = vouched(yield* marks.held(name, yield* stampNow), known);
      if (held) {
        return held;
      }
      const last = yield* stampNow;
      const replaced = last !== undefined && marks.replaced(name, known, last);
      // Only the store's own word that it is over its limit counts for more. A
      // live answer on a replaced record has to end, whatever that word is.
      // Overlapping readiness checks wait for each other here. A look that began
      // since this one joined them serves it too, or a slow store cuts them all.
      yield* marks.lookFor(
        probe ? joined : since,
        replaced && !probe ? 0 : lookMs
      );
      const limited = marks.limited();
      const kept = limited
        ? vouched(yield* marks.held(name, last), known)
        : undefined;
      if (kept) {
        return kept;
      }
      // Still the same record, only that nobody may vouch for it now. The
      // store may be unable to send it again, so say so. Never for a slot that
      // was signed out.
      const intact =
        !heldEmpty && last !== undefined && marks.matches(name, known, last);
      return yield* new RecordUnread({ limited, replaced, intact });
    }).pipe(marks.turn(name));
  }).pipe(Effect.withTracerEnabled(false));
