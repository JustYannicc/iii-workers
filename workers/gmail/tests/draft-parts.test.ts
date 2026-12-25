// Whatever a draft is made of, a change of it loses nothing in silence: every part is in the new
// message, or in what is handed back, or is named to the person, or nothing changes.
import assert from "node:assert/strict";

import { Schema } from "effect";
import { test } from "vitest";

import {
  AsksFirst,
  NotHandedBack,
  updateAnyDraft,
  updateDraft,
} from "../src/contracts.ts";
import { allowed, runs } from "./approvals.ts";
import {
  draftOf,
  gmailWith,
  goingOf,
  HEADERS,
  lines,
  Put,
} from "./written-drafts.ts";
import type { Json } from "./written-drafts.ts";

/** Numbers that look random and are the same in every run. */
const numbers = (seed: number) => {
  let state = seed;
  return (below: number) => {
    // The multiplier and the step of a well-known generator, of 32 bits.
    // oxlint-disable-next-line no-bitwise -- the plain way to a number of 32 bits without a sign.
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
};
type Pick = ReturnType<typeof numbers>;
const oneOf = <A>(pick: Pick, first: A, ...others: readonly A[]) =>
  others[pick(others.length + 1)] ?? first;

const HOLDING = [
  "mixed",
  "alternative",
  "related",
  "signed",
  "report",
  "x-own",
] as const;
const KINDS = [
  "text/html; charset=utf-8",
  "text/plain; charset=us-ascii",
  "text/plain; charset=x-nobody-knows",
  "text/calendar; method=REQUEST",
  "text/x-amp-html",
  "text/enriched",
  "application/pdf",
  "image/png",
  "message/rfc822",
  "message/delivery-status",
] as const;

/** A word in a part, and the names it can be known to go by: its file's, and of what holds that. */
interface Word {
  readonly names: readonly string[];
  readonly word: string;
}

/** A part as it is written, and as Gmail gives it: made side by side, neither read from the other. */
interface Made {
  readonly said: {
    readonly [field: string]: Json;
    readonly headers: readonly Json[];
  };
  readonly source: string;
}

const headed = (heads: readonly (readonly [string, string])[]) => ({
  headers: heads.map(([name, value]) => ({ name, value })),
  written: heads.map(([name, value]) => `${name}: ${value}`),
});

/** Parts as Gmail gives them, now and then not as they are written: one left out, or one it took for a file. */
const givenOf = (pick: Pick, parts: readonly Made[]) => {
  const all = parts.map(({ said }) => said);
  const at = pick(all.length);
  switch (pick(12)) {
    case 0: {
      return all.toSpliced(at, 1);
    }
    case 1: {
      return all.map((each, place) =>
        place === at ? { ...each, filename: "taken.bin" } : each
      );
    }
    default: {
      return all;
    }
  }
};

const drafted = (pick: Pick) => {
  const words: Word[] = [];
  const kinds = new Set<string>();
  let made = 0;
  const holding = (at: string, parts: readonly Made[], name?: string): Made => {
    const type = `multipart/${oneOf(pick, "mixed", ...HOLDING)}`;
    const { headers, written } = headed([
      ...(name === undefined
        ? []
        : [["Content-Disposition", `attachment; filename="${name}"`] as const]),
      ["Content-Type", `${type}; boundary="${at}"`],
    ]);
    return {
      said: {
        body: { size: 0 },
        filename: name ?? "",
        headers,
        mimeType: type,
        parts: givenOf(pick, parts),
      },
      source: lines(
        ...written,
        "",
        ...parts.flatMap(({ source }) => [`--${at}`, source]),
        `--${at}--`,
        ""
      ),
    };
  };
  const part = (depth: number, within: readonly string[]): Made => {
    made += 1;
    const at = made;
    const name = pick(3) === 0 ? `n${at}` : undefined;
    const names = name === undefined ? within : [...within, name];
    if (depth < 3 && pick(3) === 0) {
      const inside = Array.from({ length: 1 + pick(3) }, () =>
        part(depth + 1, names)
      );
      return holding(`b${at}`, inside, name);
    }
    const word = `word${at}x`;
    const type = oneOf(pick, "text/plain", ...KINDS);
    kinds.add(type);
    const mimeType = type.split(";")[0] ?? "";
    words.push({ names: [...names, mimeType, "taken.bin"], word });
    const [how, body] = oneOf(
      pick,
      ["7bit", word],
      ["base64", Buffer.from(word).toString("base64")],
      ["x-own", word]
    );
    const { headers, written } = headed([
      ["Content-Type", type],
      ["Content-ID", `<c${at}>`],
      ["Content-Transfer-Encoding", how],
      ...(name === undefined
        ? []
        : [
            [
              "Content-Disposition",
              `${oneOf(pick, "attachment", "inline")}; filename="${name}"`,
            ] as const,
          ]),
    ]);
    return {
      said: {
        body: {
          data: Buffer.from(word).toString("base64url"),
          size: word.length,
        },
        filename: name ?? "",
        headers,
        mimeType,
      },
      source: lines(...written, "", body),
    };
  };
  const inside = Array.from({ length: 1 + pick(3) }, () => part(1, []));
  const [first] = inside;
  const isAlone = first !== undefined && inside.length === 1 && pick(2) === 0;
  const { said, source } = isAlone ? first : holding("root", inside);
  return {
    content: source,
    kinds,
    payload: { ...said, headers: [...HEADERS, ...said.headers] },
    words,
  };
};

const FILE = { data: "aGk=", filename: "b.txt", mime_type: "text/plain" };
type Change = Omit<typeof updateDraft.input.Type, "id">;
const CHANGES: readonly Change[] = [
  { body: "New" },
  { body: "New", drop_formatting: true },
  { html: "<p>New</p>" },
  { html: '<p>New</p><img src="cid:c2">' },
  { attachments: [] },
  { attachments: [FILE] },
  { attachments: [], body: "New", drop_formatting: true },
  { attachments: [], html: '<p>New</p><img src="cid:c2">' },
  { subject: "New" },
];

/** Whether a word is in a message, written as it is or in base64, whatever holds it. */
const holds = (message: string, word: string) =>
  message.includes(word) ||
  message.includes(Buffer.from(word).toString("base64"));

/** Whether the person can be asked about a call: one that names too much for a line is refused. */
const hasRoom = Schema.is(updateAnyDraft.input);

/** A change of a draft: how it ends. The test fails when a part is lost that nobody was told of. */
const endOf = async (pick: Pick, tried: Set<string>) => {
  const { content, kinds, payload, words } = drafted(pick);
  const gmail = gmailWith(draftOf(content), payload);
  const change = CHANGES[pick(CHANGES.length)] ?? {};
  for (const each of [...kinds, JSON.stringify(change)]) {
    tried.add(each);
  }
  const input = { ...change, id: "r1" };
  const alone = await runs(updateDraft, input, gmail);
  const { failure } = alone;
  if (failure !== undefined && !(failure instanceof AsksFirst)) {
    assert.deepEqual(alone.changes, []);
    return failure._tag;
  }
  const named =
    failure === undefined ? undefined : await goingOf(gmail, failure);
  const asked = { ...input, ...named };
  if (named !== undefined && !hasRoom(asked)) {
    return "too much for a line";
  }
  const { changes, result } = hasRoom(asked)
    ? await allowed(updateAnyDraft, asked, gmail)
    : alone;
  assert.ok(result._tag === "Success", JSON.stringify(result));
  const { raw } = Schema.decodeUnknownSync(Put)(changes[0]?.body).message;
  const next = Buffer.from(raw, "base64url").toString("latin1");
  const { html, text } = result.success.before;
  const going = [...(named?.files_gone ?? []), ...(named?.pictures_gone ?? [])];
  for (const { names, word } of words) {
    assert.ok(
      holds(next, word) ||
        `${text}${html ?? ""}`.includes(word) ||
        names.some((name) => going.some((each) => each.includes(name))),
      `${word} is lost with ${JSON.stringify(input)} from:\n${content}`
    );
  }
  return named === undefined ? "changed" : "changed when asked";
};

const ROUNDS = 90;
test("no part of any draft is lost in silence, whatever kinds it is made of and whatever Gmail makes of it", async () => {
  const pick = numbers(1225);
  const tried = new Set<string>();
  const ends: string[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    ends.push(await endOf(pick, tried));
  }
  // Every kind of part, every change and each way it can end was gone through.
  for (const each of [
    "text/plain",
    ...KINDS,
    ...CHANGES.map((change) => JSON.stringify(change)),
  ]) {
    assert.ok(tried.has(each), each);
  }
  for (const end of [
    "changed",
    "changed when asked",
    "NotHandedBack",
    "NotKept",
  ]) {
    assert.ok(ends.filter((each) => each === end).length >= 4, ends.join(", "));
  }
});

test("a text that cannot be read to the letter is not said to be handed back", async () => {
  for (const [type, body, isRead] of [
    ["text/plain; charset=UTF-8", "caf\u00C3\u00A9", true],
    ["text/plain; charset=iso-8859-1", "caf\u00E9", true],
    ["text/plain; charset=UTF-8", "caf\u00E9", false],
    ["text/plain; charset=x-nobody-knows", "cafe", false],
  ] as const) {
    const gmail = gmailWith(draftOf(lines(`Content-Type: ${type}`, "", body)));
    // oxlint-disable-next-line no-await-in-loop -- one draft after the other.
    const { changes, failure } = await runs(
      updateDraft,
      { body: "New", id: "r1" },
      gmail
    );
    assert.equal(failure instanceof NotHandedBack, !isRead, type);
    assert.equal(changes.length, isRead ? 1 : 0);
  }
});
