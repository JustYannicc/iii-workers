// A post on X with its thread, through FxTwitter's public JSON API (https://docs.fxembed.com/api).
// It needs no account. It is unofficial for this use and may change or vanish; when it does, the
// read fails and says so. Profiles and searches are not read.
import { Effect } from "effect";

import { fetchLink } from "./fetch.ts";
import { isRecord, parseObject } from "./json.ts";
import { stage, step } from "./progress.ts";
import { plainReading } from "./reading.ts";
import type { Reading } from "./reading.ts";
import { settings } from "./settings.ts";
import { clock } from "./transcript.ts";
import { Trouble } from "./trouble.ts";

const API = "https://api.fxtwitter.com/2/thread";

type Json = Record<string, unknown>;

const record = (value: unknown): Json | undefined =>
  isRecord(value) ? value : undefined;
const string = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;
const list = (value: unknown): Json[] =>
  Array.isArray(value) ? value.filter(isRecord) : [];

const who = (author: Json | undefined): string => {
  const handle = string(author?.screen_name);
  return `${string(author?.name) ?? "someone"}${handle === undefined ? "" : ` (@${handle})`}`;
};

const when = (post: Json): string | undefined =>
  typeof post.created_timestamp === "number"
    ? new Date(post.created_timestamp * 1000).toISOString()
    : string(post.created_at);

const inset = (text: string) =>
  text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");

/** What a post carries beside its words, as far as it can be said in text. */
const carries = (post: Json): string[] => {
  const said: string[] = [];
  const media = record(post.media);
  for (const photo of list(media?.photos)) {
    const alt = string(photo.altText);
    said.push(
      alt === undefined
        ? "[picture, not described]"
        : `[picture, described by its author: ${alt}]`
    );
  }
  for (const video of list(media?.videos)) {
    said.push(
      video.type === "gif"
        ? "[animation]"
        : `[video${typeof video.duration === "number" ? `, ${clock(video.duration)}` : ""}: what is said in it is not read here]`
    );
  }
  const poll = record(post.poll);
  if (poll !== undefined) {
    const choices = list(poll.choices)
      .map((choice) => `${String(choice.label)} ${String(choice.percentage)}%`)
      .join("; ");
    said.push(`[poll: ${choices}]`);
  }
  const article = record(post.article);
  if (article !== undefined) {
    const body = list(record(article.content)?.blocks)
      .map(
        (block) =>
          `${string(block.type)?.startsWith("header") === true ? "## " : ""}${string(block.text) ?? ""}`
      )
      .filter((line) => line.trim() !== "")
      .join("\n\n");
    said.push(
      `[article on X: ${string(article.title) ?? "untitled"}]\n\n${body === "" ? (string(article.preview_text) ?? "") : body}`
    );
  }
  const note = string(record(post.community_note)?.text);
  if (note !== undefined) {
    said.push(`[readers' note under it: ${note}]`);
  }
  return said;
};

/** One post as text: who, when, what it says and carries, and the post it quotes. */
const postText = (post: Json): string => {
  const words = string(post.text);
  if (
    post.type === "tombstone" ||
    (words === undefined && carries(post).length === 0)
  ) {
    return `(a post that cannot be shown: ${string(post.reason) ?? string(post.message) ?? "unavailable"})`;
  }
  const answering = string(record(post.replying_to)?.screen_name);
  const head = [
    `**${who(record(post.author))}**`,
    when(post)?.slice(0, 16).replace("T", " "),
    answering === undefined ? undefined : `answering @${answering}`,
  ]
    .filter((part) => part !== undefined)
    .join(", ");
  const quoted = record(post.quote);
  return [
    head,
    words ?? "(no words)",
    ...carries(post),
    ...(quoted === undefined
      ? []
      : ["Quotes this post:", inset(postText(quoted))]),
  ].join("\n\n");
};

const counts = (post: Json): string =>
  ["likes", "reposts", "replies", "views"]
    .flatMap((name) =>
      typeof post[name] === "number"
        ? [`${post[name].toLocaleString("en")} ${name}`]
        : []
    )
    .join(", ");

export const readPost = (id: string) =>
  Effect.gen(function* readXPost() {
    const current = yield* settings.get;
    yield* stage("asking FxTwitter for the post", current.fetchTimeoutSeconds);
    const body = yield* step(
      "FxTwitter",
      fetchLink(new URL(`${API}/${id}`), {
        accept: "application/json",
        maxBytes: 4 * 1024 * 1024,
        seconds: current.fetchTimeoutSeconds,
      }).pipe(
        Effect.flatMap((fetched) => {
          const answer = parseObject(fetched.bytes.toString("utf-8"));
          const focal = record(answer?.status);
          if (
            fetched.status === 200 &&
            answer !== undefined &&
            focal !== undefined
          ) {
            return Effect.succeed({ focal, thread: list(answer.thread) });
          }
          const missing = fetched.status === 404 || focal?.type === "tombstone";
          return Effect.fail(
            new Trouble({
              message: `X did not give this post: FxTwitter answered ${fetched.status}${string(answer?.message) === undefined ? "" : ` (${string(answer?.message)})`}.`,
              reason: missing ? "not_found" : "failed",
            })
          );
        })
      ),
      ({ thread }) =>
        thread.length > 1
          ? `the post and its thread of ${thread.length}`
          : "the post; it stands alone"
    );
    const { focal, thread } = body;
    if (focal.type === "tombstone") {
      return yield* new Trouble({
        message: `The post cannot be shown: ${string(focal.reason) ?? "unavailable"}.`,
        reason: "not_found",
      });
    }
    const author = record(focal.author);
    const at = thread.findIndex((each) => each.id === focal.id);
    const whole = thread.length > 1;
    const text = [
      postText(focal),
      ...(whole
        ? [
            `## The thread it belongs to (${thread.length} posts in order; the post above is number ${at + 1})`,
            ...thread.map((each, index) =>
              index === at
                ? `${index + 1}. (the post above)`
                : `${index + 1}. ${postText(each)}`
            ),
          ]
        : []),
    ].join("\n\n");
    return {
      ...plainReading(
        "post",
        string(focal.url) ?? `https://x.com/i/status/${id}`,
        text
      ),
      author: who(author),
      language: string(focal.lang) ?? null,
      notes: [
        whole
          ? `Post ${at + 1} of a thread of ${thread.length}.`
          : "It stands alone: its author wrote nothing before or after it in the same thread.",
        "Read through FxTwitter.",
        ...(counts(focal) === "" ? [] : [counts(focal)]),
      ],
      published: when(focal) ?? null,
      site: "X",
      title: `Post on X by ${who(author)}`,
    } satisfies Reading;
  });
