// The Drive fake's memory, per account: sharing, approvals, comments and versions, and the
// shared drives. Each fake-*.ts answers one area from it.
import type { Answer } from "signalbox-connect/testing";

import { notFound, NOW, ok } from "./fake-kit.ts";

export type Row = Record<string, unknown> & { id: string };

export interface Account {
  readonly permissions: Map<string, Row[]>;
  readonly comments: Map<string, Row[]>;
  readonly approvals: Map<string, Row[]>;
  readonly revisions: Map<string, Row[]>;
  readonly drives: Row[];
  next: number;
}

const accounts = new Map<string, Account>();
export const stateOf = (name: string): Account => {
  const found = accounts.get(name);
  if (found !== undefined) {
    return found;
  }
  const made: Account = {
    approvals: new Map(),
    comments: new Map(),
    drives: [
      {
        createdTime: "2026-01-02T03:04:05.000Z",
        hidden: false,
        id: `0A${name}TeamDrive`,
        kind: "drive#drive",
        name: "Team",
      },
    ],
    next: 1,
    permissions: new Map(),
    revisions: new Map(),
  };
  accounts.set(name, made);
  return made;
};

export const listOf = (map: Map<string, Row[]>, key: string): Row[] => {
  const found = map.get(key);
  if (found !== undefined) {
    return found;
  }
  const made: Row[] = [];
  map.set(key, made);
  return made;
};

export const fresh = (state: Account, prefix: string) => {
  state.next += 1;
  return `${prefix}${state.next}`;
};

export const ID = "([A-Za-z0-9_-]+)";
export const at = (rest: string) => new RegExp(`^/drive/v3/${rest}$`, "u");

export const one = (
  rows: readonly Row[],
  id: string | undefined,
  what: string
) => {
  const found = rows.find((row) => row.id === id);
  return found === undefined ? notFound(what) : ok(found);
};

export const patch = (
  rows: Row[],
  id: string | undefined,
  what: string,
  changes: Record<string, unknown>
) => {
  const found = rows.find((row) => row.id === id);
  if (found === undefined) {
    return notFound(what);
  }
  Object.assign(found, changes, { modifiedTime: NOW });
  return ok(found);
};

export const remove = (
  rows: Row[],
  id: string | undefined,
  what: string
): Answer => {
  const index = rows.findIndex((row) => row.id === id);
  if (index === -1) {
    return notFound(what);
  }
  rows.splice(index, 1);
  return { body: null, status: 204 };
};

/** Seed a file's versions, so a proof can list, keep and delete one. */
