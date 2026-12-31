// What of the keeper's state a person should hear now, and what they were told that is over. It only
// decides: news.ts looks at the keeper, sends, and calls `noted` for what notify took.
import { createHash } from "node:crypto";

import type { Status, Went } from "./keeper.ts";

export const MINUTE = 60_000;
/** While logins move in, their number grows: it's said once it has stayed the same for this long. */
const SAME_FOR = 30 * MINUTE;
const MOST_NAMED = 5;

export interface Notice {
  readonly body: string;
  readonly details: string;
  readonly title: string;
  readonly urgency: "normal" | "urgent";
}

/** In memory: a worker that starts again judges what goes from then on, and says anew what lasts. */
export interface Memory {
  awaySince: number | undefined;
  held: { readonly count: number; readonly since: number } | undefined;
  /** What is told of as long as it lasts, by its key: when it began, and whether it was said. */
  readonly lasting: Map<string, { readonly id: string; said: boolean }>;
  lookedAt: number;
  readonly startedAt: number;
  /** What was said for good. */
  readonly told: Set<string>;
}

const idOf = (...parts: readonly (number | string)[]) =>
  `keeper-${createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32)}`;

/** A notice to send, and what to note once notify has it. */
export interface Due {
  readonly id: string;
  readonly noted: () => void;
  readonly notice: Notice;
}
/** A notice to take back. */
export interface Over {
  readonly id: string;
  readonly noted: () => void;
}

const isOwn = (line: Status["lines"][number], went: readonly Went[]) =>
  went.some(
    ({ from, host, to }) =>
      host === line.host && line.at >= from && line.at <= to
  );

const some = (names: readonly string[]) =>
  names.length > MOST_NAMED
    ? `${names.slice(0, MOST_NAMED).join(", ")} and ${names.length - MOST_NAMED} more`
    : names.join(", ");

/** Logins the keeper gave, which this worker did not ask for. */
export const strangers = (
  { startedAt, told }: Memory,
  status: Status,
  went: readonly Went[]
): Due[] => {
  const lines = status.lines
    .filter((line) => line.at >= startedAt && !isOwn(line, went))
    .map((line) => ({ ...line, id: idOf("line", line.at, line.host) }))
    .filter(({ id }) => !told.has(id));
  const [first] = lines;
  if (first === undefined) {
    return [];
  }
  return [
    {
      id: first.id,
      noted: () => {
        for (const { id } of lines) {
          told.add(id);
        }
      },
      notice: {
        body: `For ${some([...new Set(lines.map(({ host }) => host))])}. iii's browser didn't ask for it, so another program on your server did. Change that password, and look at what runs there.`,
        details: lines
          .map(({ host, title }) => `\u201C${title}\u201D for ${host}`)
          .join("\n"),
        title: "A login left 1Password, and not for iii's browser",
        urgency: "urgent",
      },
    },
  ];
};

const once = ({ told }: Memory, id: string, notice: Notice): Due[] =>
  told.has(id)
    ? []
    : [
        {
          id,
          noted: () => {
            told.add(id);
          },
          notice,
        },
      ];

/** What holds now and wasn't said. */
export const begun = (
  { lasting }: Memory,
  now: number,
  holding: ReadonlyMap<string, Notice>
): Due[] =>
  [...holding].flatMap(([key, notice]) => {
    const one = lasting.get(key) ?? { id: idOf(key, now), said: false };
    lasting.set(key, one);
    return one.said
      ? []
      : [
          {
            id: one.id,
            noted: () => {
              one.said = true;
            },
            notice,
          },
        ];
  });

/** What was said and holds no more, among `known` when only that much is known. */
export const ended = (
  { lasting }: Memory,
  holding: ReadonlyMap<string, Notice>,
  known: readonly string[] | undefined
): Over[] =>
  [...lasting].flatMap(([key, { id }]) =>
    !holding.has(key) && (known?.includes(key) ?? true)
      ? [
          {
            id,
            noted: () => {
              lasting.delete(key);
            },
          },
        ]
      : []
  );

export const AWAY: Notice = {
  body: "It can't reach 1Password, or the key it has for your logins was deleted there. Your logins are safe in 1Password. iii tries again by itself.",
  details: "",
  title: "iii can't fill in your logins at the moment",
  urgency: "normal",
};

export const notLogins = (status: Status) =>
  status.vaults.flatMap(({ others, title: vault }) =>
    others.map(
      ({ category, title }) =>
        [
          JSON.stringify(["other", vault, category, title]),
          {
            body: `iii can read everything in \u201C${vault}\u201D, and only logins belong there. Take it out. If it is a key, make a new one: this one could have been read.`,
            details: `\u201C${title}\u201D (${category})`,
            title: `Something in \u201C${vault}\u201D is no login`,
            urgency: "urgent",
          } satisfies Notice,
        ] as const
    )
  );

/** Which logins are held back: once, and again at 2, 4, 8 and so on, which a restart doesn't repeat. */
export const heldBack = (
  memory: Memory,
  status: Status,
  now: number
): Due[] => {
  const count = status.held.length;
  if (memory.held?.count !== count) {
    memory.held = { count, since: now };
  }
  // One nobody looked at yet may turn out to be free.
  const isSettled =
    now - memory.held.since >= SAME_FOR &&
    !status.held.some(({ why }) => why === "unread");
  if (count === 0 || !isSettled) {
    return [];
  }
  return once(memory, idOf("held", Math.floor(Math.log2(count))), {
    body: "Such as your email, your bank and what opens other accounts. You type those yourself for now. To release one, give it the tag iii-release in 1Password; to hold another one back, iii-hold.",
    details: status.held.map(({ title }) => title).join("\n"),
    title: `iii doesn't fill in ${count} of your logins yet`,
    urgency: "normal",
  });
};

/** What the keeper did or met once. */
export const happened = (
  memory: Memory,
  { foreign_key_at: foreign }: Status,
  stopped: number | undefined
): Due[] => [
  ...(foreign === undefined
    ? []
    : once(memory, idOf("foreign", foreign), {
        body: "It was turned away, and nothing of yours was given out. If that wasn't you, a program on your server tried it.",
        details: "",
        title: "Somebody gave iii a key for another vault",
        urgency: "urgent",
      })),
  ...(stopped === undefined
    ? []
    : once(memory, idOf("stopped", Math.floor(stopped / (60 * MINUTE))), {
        body: "Logins for very many different sites were asked for within an hour. It goes on by itself within the next one. If you didn't open that many sign-in pages, a program on your server did.",
        details: "",
        title: "iii holds back your logins for a while",
        urgency: "urgent",
      })),
];
