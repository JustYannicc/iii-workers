import { createHash, createHmac, randomBytes } from "node:crypto";

import type { Principal } from "access/client";
import { Schema } from "effect";
import type { Delivery, Seal, Turn } from "ledger/contracts";

export interface DirectoryEvidence {
  readonly directoryRevision: Principal["directoryRevision"];
  readonly directoryHistory: Principal["directoryHistory"];
}

const validCaller = Schema.is(Schema.NonEmptyString.check(Schema.isTrimmed()));
const validHistory = Schema.is(
  Schema.String.check(
    Schema.isBetweenLength(64, 64),
    Schema.isPattern(/^[a-f0-9]{64}$/u)
  )
);

// Keep only the minimum witnesses needed to certify a group. Clear at three or
// discard at the end of the window. No witness crosses the process boundary.
const group = () => {
  const people = new Set<string>();
  let enough = false;
  return {
    get enough() {
      return enough;
    },
    add(caller: string) {
      if (enough || people.has(caller)) {
        return;
      }
      // The third distinct owner proves the threshold without joining the set.
      if (people.size === 2) {
        enough = true;
        people.clear();
        return;
      }
      people.add(caller);
    },
  };
};
type Witnesses = ReturnType<typeof group>;

// One comparison per outbox. A frozen quarter carries only a local symbol.
// Keep no caller, directory contents or raw evidence in this comparison.
export const directoryMarker = () => {
  let previous: string | undefined;
  let marker = Symbol("directory");
  return ({ directoryRevision, directoryHistory }: DirectoryEvidence) => {
    const current = createHash("sha256")
      .update(JSON.stringify([directoryRevision, directoryHistory]))
      .digest("hex");
    if (current !== previous) {
      previous = current;
      marker = Symbol("directory");
    }
    return marker;
  };
};

// One pool in one writer process. Up to two owner IDs can now survive a
// quarter close. Drop them at three, on inconsistent evidence or at the first
// database clock observation of the next local day, even if sealing lags.
export const dayContributions = (range: { from: number; to: number }) => {
  const mark = directoryMarker();
  let directory: symbol | undefined;
  let pool: Witnesses | undefined = group();
  return {
    ...range,
    observe(checked: DirectoryEvidence | undefined) {
      const current = checked && mark(checked);
      if (!current || (directory && current !== directory)) {
        pool = undefined;
        return;
      }
      directory = current;
    },
    add(caller: string) {
      pool?.add(caller);
    },
    get enough() {
      return pool?.enough === true;
    },
  };
};

// Bind each settlement to its admission without retaining a caller per
// delivery. Even two admissions by the same owner have unrelated tags.
const binding = (
  key: Uint8Array,
  { deliveryId, turn }: Delivery,
  caller: string
) =>
  createHmac("sha256", key)
    .update(
      JSON.stringify([
        deliveryId.toLowerCase(),
        turn.bucket,
        turn.team,
        turn.provider,
        turn.model,
        caller,
      ])
    )
    .digest("hex");

const cellKey = ({ team, provider, model }: Turn) =>
  JSON.stringify([team, provider, model]);
export class Contributions {
  #interval: (DirectoryEvidence & { readonly bucket: number }) | undefined;
  readonly #key = randomBytes(32);
  readonly #pending = new Map<string, string>();
  private withheld = false;
  private readonly pool = group();
  private readonly teams = new Map<string, Witnesses>();
  private readonly cells = new Map<
    string,
    { target: Pick<Turn, "team" | "provider" | "model">; members: Witnesses }
  >();

  admit(delivery: Delivery, caller: string, evidence?: DirectoryEvidence) {
    const { turn, deliveryId } = delivery;
    // Re-enrollment can assign a new owner ID to the same person. Never
    // combine witnesses across directory changes, even after reaching three.
    const { bucket, team, provider, model } = turn;
    const revision = evidence?.directoryRevision;
    const history = evidence?.directoryHistory;
    if (
      this.withheld ||
      !validCaller(caller) ||
      revision === undefined ||
      !Number.isSafeInteger(revision) ||
      revision < 0 ||
      !validHistory(history) ||
      (this.#interval !== undefined &&
        (this.#interval.bucket !== bucket ||
          this.#interval.directoryRevision !== revision ||
          this.#interval.directoryHistory !== history))
    ) {
      this.withheld = true;
      return false;
    }
    this.#interval ??= {
      bucket,
      directoryRevision: revision,
      directoryHistory: history,
    };
    // A cell containing only denials or retries still needs coverage.
    this.#pending.set(
      deliveryId.toLowerCase(),
      binding(this.#key, delivery, caller)
    );
    const members = this.teams.get(team) ?? group();
    this.teams.set(team, members);
    const key = cellKey(turn);
    const cell = this.cells.get(key) ?? {
      target: { team, provider, model },
      members: group(),
    };
    this.cells.set(key, cell);
    return true;
  }

  complete(delivery: Delivery, caller: string) {
    const id = delivery.deliveryId.toLowerCase();
    const tag = this.#pending.get(id);
    this.#pending.delete(id);
    const { turn } = delivery;
    if (
      this.withheld ||
      tag === undefined ||
      !validCaller(caller) ||
      tag !== binding(this.#key, delivery, caller) ||
      !turn.final ||
      turn.status === "denied" ||
      turn.input === null ||
      turn.output === null ||
      turn.input + turn.output <= 0
    ) {
      return false;
    }
    this.pool.add(caller);
    this.teams.get(turn.team)?.add(caller);
    this.cells.get(cellKey(turn))?.members.add(caller);
    return true;
  }

  snapshot(bucket: number, mark: ReturnType<typeof directoryMarker>) {
    return {
      certificate: this.certificate(bucket),
      directory:
        this.withheld || this.#interval?.bucket !== bucket
          ? undefined
          : mark(this.#interval),
    };
  }

  certificate(bucket: number): Seal {
    if (this.withheld || (this.#interval && this.#interval.bucket !== bucket)) {
      return {
        bucket,
        witnessVersion: 1,
        poolSafe: false,
        teams: [],
        segments: false,
        cells: [],
      };
    }
    return {
      bucket,
      witnessVersion: 1,
      cells: [...this.cells.values()].flatMap(({ target, members }) =>
        members.enough ? [{ ...target }] : []
      ),
      poolSafe: this.pool.enough,
      teams: [...this.teams].flatMap(([name, members]) =>
        members.enough ? [name] : []
      ),
      // An observed idle quarter has no uncertified cells. A gap must
      // remain unsealed, and a failed admission witness withholds above.
      segments: [...this.cells.values()].every((cell) => cell.members.enough),
    };
  }
}
