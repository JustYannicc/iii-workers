// One whole file of a merge request, before or after the change.
import { AnswerTooLarge, ServiceRefused } from "connect/service";
import { Effect, Schema } from "effect";
import { implement } from "iii-effect";
import { invalid } from "item-pages";

import { maybe } from "../contracts.ts";
import { itemFile } from "../contracts/items-files.ts";
import type { WholeFile } from "../contracts/items-files.ts";
import { fileAt } from "../item-places.ts";
import { get } from "../requests.ts";
import type { Account } from "./accounts.ts";
import type { Address } from "./address.ts";
import { asked } from "./asked.ts";
import { changesOf, headMoved, newestFor } from "./diffs.ts";
import { asPage } from "./problems.ts";

const MOST = 1_000_000;
const NOT_FOUND = 404;

const File = Schema.Struct({
  content: Schema.String,
  execute_filemode: maybe(Schema.Boolean),
  size: Schema.Int,
});

/** https://github.com/git-lfs/git-lfs/blob/main/docs/spec.md */
const POINTER =
  /^version https:\/\/git-lfs\.github\.com\/spec\/v1\n(?:.*\n)*?oid sha256:(?<sha256>[0-9a-f]{64})\nsize (?<size>\d+)\n?$/u;
const utf8 = new TextDecoder("utf-8", { fatal: true });

const textIn = (bytes: Buffer): string | undefined => {
  try {
    return utf8.decode(bytes);
  } catch {
    return undefined;
  }
};

const kindOf = ({
  content,
  execute_filemode,
  size,
}: typeof File.Type): WholeFile => {
  const file = { executable: execute_filemode === true, size };
  if (size > MOST) {
    return { ...file, kind: "too_big" };
  }
  const bytes = Buffer.from(content, "base64");
  if (bytes.includes(0)) {
    return { ...file, kind: "binary" };
  }
  const text = textIn(bytes);
  if (text === undefined) {
    return { ...file, kind: "other_encoding" };
  }
  const { sha256, size: kept } = POINTER.exec(text)?.groups ?? {};
  return sha256 === undefined
    ? { ...file, kind: "text", text }
    : { ...file, kind: "lfs", lfs: { sha256, size: Number(kept) } };
};

const MISSING: WholeFile = { executable: false, kind: "missing" };

const readAt = (who: Account, { scope }: Address, path: string, ref: string) =>
  get(who.account, fileAt(scope, path), File, { ref }).pipe(
    Effect.matchEffect({
      onFailure: (failure) => {
        if (failure instanceof ServiceRefused && failure.status === NOT_FOUND) {
          return Effect.succeed(MISSING);
        }
        return failure instanceof AnswerTooLarge
          ? Effect.succeed<WholeFile>({ executable: false, kind: "too_big" })
          : Effect.fail(failure);
      },
      onSuccess: (file) => Effect.succeed(kindOf(file)),
    }),
    asPage(who, { place: scope, what: `${path} in ${scope}` })
  );

export const itemFileLive = implement(
  itemFile,
  ({ head_sha, id, path, side }) =>
    asked(id, undefined, (who, address) =>
      Effect.gen(function* readSide() {
        if (address.kind === "issue") {
          return yield* invalid("An issue has no files.");
        }
        if (side !== "old") {
          return yield* readAt(who, address, path, head_sha);
        }
        // Only the diff knows what it was called, and where the branch began.
        const { value: version } = yield* newestFor(
          who,
          address,
          head_sha,
          undefined
        );
        if (version.head !== head_sha) {
          return yield* headMoved(address, version.head);
        }
        const { files } = yield* changesOf(who, address, version);
        const file = files.find((one) => one.path === path);
        return file?.status === "added"
          ? MISSING
          : yield* readAt(who, address, file?.was ?? path, version.base);
      })
    )
);
