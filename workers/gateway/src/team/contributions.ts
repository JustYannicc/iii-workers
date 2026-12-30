import { createHash, createHmac, randomBytes } from "node:crypto";

import type { Principal } from "access/client";
import { Schema } from "effect";
import type { Delivery, Seal, Turn } from "ledger/contracts";

export interface DirectoryEvidence {
  readonly directoryRevision: Principal["directoryRevision"];
  readonly directoryHistory: Principal["directoryHistory"];
}

const validCaller = Schema.is(Schema.NonEmptyString.check(Schema.isTrimmed()));
const validRevision = Schema.is(
  Schema.Int.check(
    Schema.isBetween({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  )
);
const validHistory = Schema.is(
  Schema.String.check(
    Schema.isBetweenLength(64, 64),
    Schema.isPattern(/^[a-f0-9]{64}$/u)
  )
);

// Bound directory churn independently for every quarter group and for the day.
// Only positive settlements take slots. Once full, keep counting the tracked
// directories without evicting their witnesses or pooling IDs across directories.
const directoryLimit = 8;
const group = () => {
  const directories = new Map<string, Set<string>>();
  let enough = false;
  return {
    get enough() {
      return enough;
    },
    add(directory: string, owner: string) {
      if (enough) {
        return;
      }
      let people = directories.get(directory);
      if (!people) {
        if (directories.size >= directoryLimit) {
          return;
        }
        people = new Set();
        directories.set(directory, people);
      }
      people.add(owner);
      if (people.size === 3) {
        enough = true;
        directories.clear();
      }
    },
  };
};
type Witnesses = ReturnType<typeof group>;

// Re-enrollment can assign another owner ID to the same person. Compare tags
// only within one directory, with a fresh key for each quarter and day.
const ownerTag = (key: Uint8Array, directory: string, caller: string) =>
  createHmac("sha256", key)
    .update(JSON.stringify([directory, caller]))
    .digest("hex");

export const dayContributions = (range: { from: number; to: number }) => {
  const key = randomBytes(32);
  const pool = group();
  return {
    ...range,
    add(directory: string, caller: string) {
      pool.add(directory, ownerTag(key, directory, caller));
    },
    get enough() {
      return pool.enough;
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

const cellKey = ({
  team,
  provider,
  model,
}: Pick<Turn, "model" | "provider" | "team">) =>
  JSON.stringify([team, provider, model]);
export class Contributions {
  readonly #bucket: number;
  readonly #key = randomBytes(32);
  readonly #pending = new Map<string, { tag: string; directory: string }>();
  private readonly pool = group();
  private readonly teams = new Map<string, Witnesses>();
  private readonly cells = new Map<
    string,
    { target: Pick<Turn, "team" | "provider" | "model">; members: Witnesses }
  >();

  constructor(bucket: number) {
    this.#bucket = bucket;
  }

  populate(turn: Pick<Turn, "bucket" | "model" | "provider" | "team">) {
    const { bucket, team, provider, model } = turn;
    if (bucket !== this.#bucket) {
      return false;
    }
    // Every populated cell needs coverage, even without usable witnesses.
    const key = cellKey(turn);
    if (!this.cells.has(key)) {
      this.teams.set(team, this.teams.get(team) ?? group());
      this.cells.set(key, {
        target: { team, provider, model },
        members: group(),
      });
    }
    return true;
  }

  admit(delivery: Delivery, caller: string, evidence?: DirectoryEvidence) {
    if (!this.populate(delivery.turn)) {
      return false;
    }
    const revision = evidence?.directoryRevision;
    const history = evidence?.directoryHistory;
    if (
      !validCaller(caller) ||
      !validRevision(revision) ||
      !validHistory(history)
    ) {
      return false;
    }
    const directory = createHash("sha256")
      .update(JSON.stringify([revision, history]))
      .digest("hex");
    this.#pending.set(delivery.deliveryId.toLowerCase(), {
      tag: binding(this.#key, delivery, caller),
      directory,
    });
    return true;
  }

  complete(
    delivery: Delivery,
    caller: string,
    day?: ReturnType<typeof dayContributions>
  ) {
    const id = delivery.deliveryId.toLowerCase();
    const pending = this.#pending.get(id);
    this.#pending.delete(id);
    const { turn } = delivery;
    if (
      !pending ||
      pending.tag !== binding(this.#key, delivery, caller) ||
      !turn.final ||
      turn.status === "denied" ||
      turn.input === null ||
      turn.output === null ||
      turn.input + turn.output <= 0
    ) {
      return false;
    }
    const { directory } = pending;
    const owner = ownerTag(this.#key, directory, caller);
    this.pool.add(directory, owner);
    this.teams.get(turn.team)?.add(directory, owner);
    this.cells.get(cellKey(turn))?.members.add(directory, owner);
    day?.add(directory, caller);
    return true;
  }

  certificate(bucket: number): Seal {
    if (bucket !== this.#bucket) {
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
      // An observed idle quarter has no uncertified cells.
      segments: [...this.cells.values()].every((cell) => cell.members.enough),
    };
  }
}
