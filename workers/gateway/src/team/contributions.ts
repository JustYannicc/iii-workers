import { createHash } from "node:crypto";

import type { Principal } from "access/client";
import { Schema } from "effect";
import type { Seal, Turn } from "ledger/contracts";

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
    add(caller: string, checked: DirectoryEvidence | undefined) {
      const current = checked && mark(checked);
      if (!current || (directory && current !== directory)) {
        pool = undefined;
        return;
      }
      directory = current;
      pool?.add(caller);
    },
    get enough() {
      return pool?.enough === true;
    },
  };
};

// Count committed admissions from checked turns, independently of their
// eventual outcome. Keep one instance per quarter and discard it at close.
export class Contributions {
  #interval: (DirectoryEvidence & { readonly bucket: number }) | undefined;
  private withheld = false;
  private readonly pool = group();
  private readonly teams = new Map<string, Witnesses>();
  private readonly cells = new Map<
    string,
    { target: Pick<Turn, "team" | "provider" | "model">; members: Witnesses }
  >();

  add(turn: Turn, caller: string, evidence?: DirectoryEvidence) {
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
    this.pool.add(caller);
    const members = this.teams.get(team) ?? group();
    members.add(caller);
    this.teams.set(team, members);
    const key = JSON.stringify([team, provider, model]);
    const cell = this.cells.get(key) ?? {
      target: { team, provider, model },
      members: group(),
    };
    cell.members.add(caller);
    this.cells.set(key, cell);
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
      return { bucket, poolSafe: false, teams: [], segments: false, cells: [] };
    }
    return {
      bucket,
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
