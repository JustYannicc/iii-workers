// The files a merge request changes, a part at a time, with the threads on them.
import { given } from "connect/service";
import { Effect } from "effect";
import { implement } from "iii-effect";
import { invalid, keeping, offeredIn, refreshAfter, stamp } from "item-pages";
import { ItemsFailed } from "item-pages/format";
import type { Problem } from "item-pages/format";

import { itemFiles } from "../contracts/items-files.ts";
import type { Change } from "../contracts/items-files.ts";
import type { Talk } from "../contracts/items-read.ts";
import { note } from "../service.ts";
import { settings } from "../settings.ts";
import type { Account } from "./accounts.ts";
import { throughClick } from "./actions.ts";
import type { Address } from "./address.ts";
import { asked } from "./asked.ts";
import { changesOf, commitOf, headMoved, newestFor } from "./diffs.ts";
import type { Changes, Version } from "./diffs.ts";
import { asPage } from "./problems.ts";
import { roomFor } from "./read.ts";
import { talkOf } from "./talk-query.ts";
import type { Discussion } from "./talk-query.ts";
import { isLongUnsaid, talkIn } from "./talk.ts";

type Input = typeof itemFiles.input.Type;

const PART = 100;
/** Characters of patches in one answer. */
const PATCHES = 600_000;
const AGE = 25_000;
const REFRESH = 300_000;
/** Of a longer conversation the rest is not looked through for threads on the code. */
const MOST_TALK = 500;

const threads = keeping<{
  readonly isCut: boolean;
  readonly nodes: readonly Discussion[];
}>();

/** Every thread on the code. GitLab gives them only among all of the conversation. */
const threadsOf = (
  who: Account,
  address: Address,
  { head, id }: Version,
  fresh: boolean | undefined
) =>
  Effect.gen(function* readThreads() {
    const { at, value } = yield* threads(
      who,
      `${address.scope.toLowerCase()}!${address.iid}`,
      { age: AGE, fresh },
      Effect.gen(function* readPages() {
        const nodes: Discussion[] = [];
        let after: string | undefined;
        let isPartial = false;
        do {
          const part = yield* talkOf(who, address, { after });
          nodes.push(...part.nodes);
          isPartial ||= part.isPartial;
          after =
            part.page.hasNextPage === true
              ? (part.page.endCursor ?? undefined)
              : undefined;
        } while (after !== undefined && nodes.length < MOST_TALK);
        return { isCut: after !== undefined || isPartial, nodes };
      }).pipe(
        asPage(who, {
          place: address.scope,
          what: `the threads of ${address.scope}!${address.iid}`,
        })
      )
    );
    const room = yield* roomFor(who, address);
    const talk = talkIn("pull_request", value.nodes, room).flatMap(
      (entry): Talk[] => {
        const { on } = entry;
        if (on === undefined) {
          return [];
        }
        // Of the newest diff, or left behind on one before: the item may be older than this diff.
        const { outdated: _, ...line } = on;
        return [
          on.head_sha === head
            ? { ...entry, on: { ...line, version: String(id) } }
            : { ...entry, on: { ...line, outdated: true } },
        ];
      }
    );
    const { console_changes: isOn } = yield* settings.get;
    return {
      at,
      isCut: value.isCut,
      isLong: isLongUnsaid(value.nodes),
      talk: isOn
        ? talk.map((entry) => offeredIn(entry, throughClick(room)))
        : talk,
    };
  });

const AFTER = /^(?<head>[0-9a-f]+)\.(?<id>\d+)\.(?<from>\d+)$/u;

/** From which file on, or why the diff that was begun with is no longer there. */
const fromIn = ({ after }: Input, { head, id }: Version, address: Address) => {
  if (after === undefined) {
    return 0;
  }
  const parts = AFTER.exec(after)?.groups;
  if (parts === undefined) {
    return invalid("after is the next of the answer before.");
  }
  if (parts.head !== head) {
    return headMoved(address, head);
  }
  return parts.id === String(id)
    ? Number(parts.from)
    : new ItemsFailed({
        code: "base_moved",
        place: address.scope,
        said: `${address.scope}!${address.iid} is compared with something else by now. Read it again.`,
      });
};

/** The files of one part, with the patches that were asked for as far as they fit. */
const shown = (
  { files }: Changes,
  { patches, path }: Input,
  from: number,
  talk: readonly Talk[]
) => {
  let room = PATCHES;
  const part =
    path === undefined
      ? files.slice(from, from + PART)
      : files.filter((file) => file.path === path);
  return part.map(({ text, ...file }): Change => {
    const open = talk.filter(
      ({ on, resolved }) =>
        resolved === false && on?.outdated !== true && on?.path === file.path
    ).length;
    const base = open > 0 ? { ...file, open_threads: open } : file;
    if (path === undefined && patches !== true) {
      return base;
    }
    if (text === "") {
      return { ...base, no_patch: "none" };
    }
    if (path === undefined && text.length > room) {
      return { ...base, no_patch: "too_big" };
    }
    room -= text.length;
    return { ...base, patch: text };
  });
};

const cut = ({ iid, scope }: Address, what: string): Problem => ({
  code: "unsupported",
  message: `Not all of ${what} of ${scope}!${iid} is here: look at them on GitLab.`,
  place: scope,
});

const filesOf = (who: Account, address: Address, input: Input) =>
  Effect.gen(function* readFiles() {
    const { commit, fresh, head_sha, path } = input;
    const {
      at,
      late,
      value: version,
    } = yield* newestFor(
      who,
      address,
      head_sha ?? AFTER.exec(input.after ?? "")?.groups?.head,
      fresh
    );
    if (head_sha !== undefined && head_sha !== version.head) {
      return yield* headMoved(address, version.head);
    }
    const from = fromIn(input, version, address);
    if (from instanceof ItemsFailed) {
      return yield* from;
    }
    const isWhole = commit === undefined;
    const [changes, said] = yield* Effect.all(
      [
        isWhole
          ? changesOf(who, address, version)
          : commitOf(who, address, commit),
        isWhole && from === 0
          ? threadsOf(who, address, version, fresh).pipe(
              // The files are worth having without them.
              Effect.orElseSucceed(() => ({
                at,
                isCut: true,
                isLong: false,
                talk: [],
              }))
            )
          : Effect.succeed({ at, isCut: false, isLong: false, talk: [] }),
      ],
      { concurrency: 2 }
    );
    const files = shown(changes, input, from, said.talk);
    const total = changes.files.length;
    const next = from + PART;
    yield* note({ files: files.length, threads: said.talk.length });
    return {
      ...given({
        late,
        next:
          path === undefined && next < total
            ? `${version.head}.${version.id}.${next}`
            : undefined,
        version: isWhole ? String(version.id) : undefined,
      }),
      files,
      head_sha: commit ?? version.head,
      problems: [
        ...(changes.isCut ? [cut(address, "the files")] : []),
        ...(said.isCut ? [cut(address, "the conversation")] : []),
        ...(said.isLong ? [cut(address, "the longest threads")] : []),
      ],
      read_at: stamp(Math.min(at, said.at)),
      refresh_after_ms: yield* refreshAfter([who], REFRESH, false),
      threads:
        path === undefined
          ? said.talk
          : said.talk.filter(({ on }) => on?.path === path),
      total,
    };
  });

export const itemFilesLive = implement(itemFiles, (input) =>
  asked(input.id, undefined, (who, address) =>
    address.kind === "issue"
      ? Effect.fail(invalid("An issue has no files."))
      : filesOf(who, address, input)
  )
);
