// What a device's plugin calls. A push is one operation: committed on the revision the device
// edited and recorded under its id before anything lands, then merged into the vault, so a retry
// returns the first result and never applies the edits twice. Wide events carry the device, the
// operation, paths counted and commits, never bytes.
import { Effect } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { current, deviceAuthor, vaultIo } from "./context.ts";
import {
  BadPath,
  fetch,
  FileTooLarge,
  hello,
  OperationReused,
  pull,
  push,
  RevisionNotFound,
  status,
} from "./contracts.ts";
import {
  announce,
  announcingLanded,
  deviceName,
  sawDevice,
} from "./devices.ts";
import { blobId, erasedOf } from "./erased.ts";
import { land } from "./folder.ts";
import { gitText } from "./git.ts";
import { changesOf } from "./history.ts";
import { same } from "./links.ts";
import {
  blobAt,
  commitEdits,
  conflictId,
  conflictRef,
  emptyStart,
  exclusively,
  fileAt,
  fingerprint,
  headOf,
  isAncestor,
  landedBase,
  mergeOf,
  pathsAt,
  receiptOf,
  waitedOf,
} from "./repository.ts";
import type { Edit, Landing } from "./repository.ts";
import { devicePath, staysInside } from "./vault.ts";

const revisionOf = (dir: string, revision: string) =>
  vaultIo(gitText(dir, ["cat-file", "-t", revision], { accept: [128] })).pipe(
    Effect.flatMap((kind) =>
      kind === "commit"
        ? Effect.void
        : Effect.fail(new RevisionNotFound({ revision }))
    )
  );

const answer = (landing: Landing) =>
  landing.status === "landed"
    ? {
        commit: landing.commit,
        conflict: null,
        head: landing.head,
        status: "landed" as const,
      }
    : {
        commit: landing.commit,
        conflict: { conflict: landing.conflict, paths: landing.paths },
        head: landing.head,
        status: "conflict" as const,
      };

export const helloLive = implement(hello, ({ device, name }) =>
  Effect.gen(function* helloHandler() {
    const log = yield* EvlogLogger;
    const { dir, head } = yield* current;
    yield* sawDevice(dir, device, { name });
    log.set({ obsidian: { device, head } });
    return { head: head ?? null };
  })
);

export const pullLive = implement(
  pull,
  ({ cursor = 0, device, limit = 200, since, to }) =>
    Effect.gen(function* pullHandler() {
      const log = yield* EvlogLogger;
      const { dir, head: now } = yield* current;
      if (since !== null) {
        yield* revisionOf(dir, since);
      }
      // Every page of one pull is against the same revision: the first page's, passed back as `to`.
      const head = to ?? now;
      if (to !== undefined) {
        yield* revisionOf(dir, to);
      }
      if (head === undefined) {
        return { changes: [], head: null, next: null };
      }
      const all =
        since === head
          ? []
          : yield* vaultIo(changesOf(dir, since ?? undefined, head));
      const page = all.slice(cursor, cursor + limit);
      const next = cursor + limit < all.length ? cursor + limit : null;
      // The device holds `head` once it has this last page.
      yield* sawDevice(dir, device, next === null ? { revision: head } : {});
      log.set({
        obsidian: {
          changes: all.length,
          device,
          head,
          page: page.length,
          since,
        },
      });
      return { changes: page, head, next };
    })
);

/**
 * The edits with each path spelled as the vault already has it, in any case or Unicode form: a
 * phone or laptop disk treats `Note.md` and `note.md` as one file, so the vault must too.
 */
const spellAsVault = (dir: string, edits: readonly Edit[]) =>
  Effect.gen(function* spellAsVaultEffect() {
    const head = yield* headOf(dir);
    const known = new Map(
      (head === undefined ? [] : yield* pathsAt(dir, head)).map((path) => [
        same(path),
        path,
      ])
    );
    const seen = new Set<string>();
    const spelled: Edit[] = [];
    for (const edit of edits) {
      const key = same(edit.path);
      if (seen.has(key)) {
        return yield* new BadPath({
          path: edit.path,
          reason: "two edits of one file",
        });
      }
      seen.add(key);
      spelled.push({ ...edit, path: known.get(key) ?? edit.path });
    }
    return spelled;
  });

const isText = (bytes: Buffer) => {
  if (bytes.includes(0)) {
    return false;
  }
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
};

export const fetchLive = implement(
  fetch,
  ({ length = 4_194_304, offset = 0, path: given, revision }) =>
    Effect.gen(function* fetchHandler() {
      const log = yield* EvlogLogger;
      const { dir } = yield* current;
      const path = yield* devicePath(given);
      yield* revisionOf(dir, revision);
      const bytes = yield* vaultIo(fileAt(dir, revision, path));
      const blob = yield* vaultIo(blobAt(dir, revision, path));
      if (bytes === undefined || blob === undefined) {
        return yield* new BadPath({
          path: given,
          reason: "no such file at that revision",
        });
      }
      const whole = offset === 0 && bytes.length <= length;
      const part = bytes.subarray(offset, offset + length);
      const next = offset + length < bytes.length ? offset + length : null;
      log.set({
        obsidian: { bytes: part.length, path, revision, size: bytes.length },
      });
      return whole && isText(bytes)
        ? {
            blob,
            data: bytes.toString("utf-8"),
            encoding: "utf-8" as const,
            next: null,
            size: bytes.length,
          }
        : {
            blob,
            data: part.toString("base64"),
            encoding: "base64" as const,
            next,
            size: bytes.length,
          };
    })
);

/** Why a device that was away cannot bring an erased text back. */
const ERASED = "this text was erased from the vault for good";

export const pushLive = implement(
  push,
  ({ base, device, edits: given, operation }) =>
    Effect.gen(function* pushHandler() {
      const log = yield* EvlogLogger;
      const { dir, folder, values } = yield* current;
      log.set({
        obsidian: {
          base,
          device,
          edits: given.length,
          effect: "write",
          operation,
        },
      });
      const edits: Edit[] = [];
      for (const edit of given) {
        const path = yield* devicePath(edit.path);
        yield* staysInside(folder, path, edit.path);
        const content =
          edit.content === null
            ? null
            : Buffer.from(
                edit.content,
                edit.encoding === "base64" ? "base64" : "utf-8"
              );
        if (content !== null && content.length > values.maxFileBytes) {
          return yield* new FileTooLarge({
            limit: values.maxFileBytes,
            path,
            size: content.length,
          });
        }
        edits.push({ content, path });
      }
      if (base !== null) {
        yield* revisionOf(dir, base);
      }
      const name = yield* deviceName(dir, device);
      const author = deviceAuthor(device, name);
      const landing = yield* vaultIo(
        exclusively(
          Effect.gen(function* landPush() {
            // Looked at only now: what is erased before this push has its turn cannot come back by it.
            const erased = yield* erasedOf(dir);
            const back = edits.find(
              ({ content }) => content !== null && erased.has(blobId(content))
            );
            if (back !== undefined) {
              return yield* new BadPath({ path: back.path, reason: ERASED });
            }
            // A device with nothing yet edits on an empty start that shares no history with main,
            // so the same path on both sides meets as a conflict, never an overwrite.
            const from = base ?? (yield* emptyStart(dir));
            // The request as the device sent it: the vault's spelling of a path may change before
            // a retry (another device adds it in other case), and the retry is still the same.
            const request = fingerprint(from, edits);
            const spelled = yield* spellAsVault(dir, edits);
            const earlier = yield* receiptOf(dir, operation);
            if (
              earlier !== undefined &&
              earlier.fingerprint !== "" &&
              earlier.fingerprint !== request
            ) {
              return yield* new OperationReused({ operation });
            }
            const now = yield* headOf(dir);
            const waited =
              earlier === undefined || now === undefined
                ? undefined
                : yield* waitedOf(dir, now, earlier.commit);
            if (waited !== undefined) {
              return waited;
            }
            const commit =
              earlier?.commit ??
              (yield* commitEdits(dir, {
                author,
                base: yield* landedBase(dir, from),
                edits: spelled,
                message: `Sync from ${name}`,
                operation,
                request,
              }));
            return yield* land(dir, commit, author, true);
          })
        )
      ).pipe((landed) => announcingLanded(landed, dir, device));
      // A retried operation lands nothing new: only a push that moved the vault is announced.
      if (landing.status === "landed" && landing.moved) {
        yield* announce(dir, landing.head, device);
      }
      log.set({
        obsidian: {
          conflict:
            landing.status === "conflict" ? landing.conflict : undefined,
          head: landing.head,
          status: landing.status,
        },
      });
      return answer(landing);
    })
);

export const statusLive = implement(status, ({ operation }) =>
  Effect.gen(function* statusHandler() {
    const log = yield* EvlogLogger;
    const { dir } = yield* current;
    const head = yield* vaultIo(headOf(dir));
    const earlier = yield* vaultIo(receiptOf(dir, operation));
    log.set({ obsidian: { found: earlier !== undefined, operation } });
    if (earlier === undefined || head === undefined) {
      return { landing: null };
    }
    if (yield* vaultIo(isAncestor(dir, earlier.commit, head))) {
      return {
        landing: {
          commit: earlier.commit,
          conflict: null,
          head,
          status: "landed" as const,
        },
      };
    }
    const waited = yield* vaultIo(waitedOf(dir, head, earlier.commit));
    if (waited !== undefined) {
      return { landing: answer(waited) };
    }
    // One kept whole, by a version of the worker before it kept only what clashes.
    const conflict = conflictId(earlier.commit);
    const kept = yield* vaultIo(
      gitText(dir, ["rev-parse", "--verify", "-q", conflictRef(conflict)], {
        accept: [1],
      })
    );
    if (kept === "") {
      return { landing: null };
    }
    const { paths } = yield* vaultIo(mergeOf(dir, head, earlier.commit));
    return {
      landing: {
        commit: earlier.commit,
        conflict: { conflict, paths },
        head,
        status: "conflict" as const,
      },
    };
  })
);

export const sync = [
  helloLive,
  pullLive,
  fetchLive,
  pushLive,
  statusLive,
] as const;
