// The rules of check:public about how the work was organised rather than what it is: who looks
// after a filing, agent threads, review talk, plans, where and when something was checked, and
// backlog rows. A few apply only to text (a commit message, a pull request's title or
// description), where the same words are about the work and not about a product.
import { matches } from "./public-rule.ts";
import type { Rule } from "./public-rule.ts";

// Words before "thread" that name a product's own thread, not an agent's.
const THREADS_OF_A_PRODUCT = new Set([
  "background",
  "chat",
  "comment",
  "conversation",
  "current",
  "discussion",
  "email",
  "mail",
  "main",
  "message",
  "parent",
  "reply",
  "same",
  "slack",
  "whole",
  "worker",
]);

export const PROCESS_RULES: readonly Rule[] = [
  {
    // Who looks after an upstream filing, and when the next one goes out, are private notes.
    test: matches(/;\s*thread: |\blooked after by\b|\bledger dispatcher\b/iu),
    why: "who looks after a filing (private)",
  },
  {
    // An agent thread is somebody's working session; a link to one means nothing to a reader.
    // check-public: allow-next-line the rule's own pattern
    test: matches(/t3-thread:\/\//iu),
    why: "a link to an agent thread (private)",
  },
  {
    // How the work was organised (who reviewed, which round, what comes later) is not what the
    // code or the docs say; it belongs in the pull request's own conversation, if anywhere.
    // check-public: allow-next-line the rule's own pattern
    test: matches(/\bround \d+\b|\bthe coordinator\b/iu),
    why: "how the work was organised (private)",
  },
  {
    // Who reviewed the work, how often, and what that turned up: in words, not in code that
    // reads a service's reviews.
    test: matches(
      // check-public: allow-next-line the rule's own pattern
      /\breview(?:s|ed|er|ers)? (?:[\w'-]+ ){0,8}found\b|\breview rounds?\b|\b(?:fresh|rounds? of)(?: [A-Za-z]+){0,3} review|\bfrom (?:[\w-]+ ){0,3}reviews?:/iu
    ),
    why: "review talk (private)",
  },
  {
    // The model that wrote or reviewed the work. In files a model id is often data (a gateway's
    // catalog); the attribution trailer is allowed (see attribution).
    test: matches(
      // check-public: allow-next-line the rule's own pattern
      /\b(?:Opus|Sonnet|Haiku)\b|\bFable \d|\bGPT-\d|\bclaude-(?:opus|sonnet|haiku|fable)/u
    ),
    textOnly: true,
    why: "a model's name (private)",
  },
  {
    // What comes later or waits on what: a plan, which goes stale the day it merges.
    test: matches(
      // check-public: allow-next-line the rule's own pattern
      /\bfollow-?ups? (?:pull requests?|PRs?|changes?|commits?|branch(?:es)?)\b|\b(?:in|as) a follow-?up\b|\bstacked on\b|\bwaits? (?:on|for) #\d|\bthe next (?:PR\b|pull request\b)|\bconnection day\b|\bbeing built\b/iu
    ),
    why: "a plan (private)",
  },
  {
    // Where one person ran it: their laptop, their Mac, their dev machine.
    test: matches(
      // check-public: allow-next-line the rule's own pattern
      /\b(?:ran|run|runs|tested|checked|measured|proven|proved|called)\b[^.\n]{0,40}\b(?:from|on) (?:a|my|the|his|her|their) (?:laptop|Mac(?:Book)?|dev(?:elopment)? machine|workstation)\b/iu
    ),
    why: "where it ran (private)",
  },
  {
    // When it was checked: a date that only says when someone looked.
    test: matches(
      // check-public: allow-next-line the rule's own pattern
      /\b(?:checked|verified|tested|seen|as of)\s+(?:on\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\b|(?:January|February|March|April|May|June|July|August|September|October|November|December) \d)|\((?:January|February|March|April|May|June|July|August|September|October|November|December) 20\d\d\)/iu
    ),
    why: "when it was checked (private)",
  },
  {
    // In a description or a commit message, "the follow-up" is the next change. A product's
    // follow-up questions, emails or calls are not, and in files the word is usually a product's.
    test: matches(
      /\bthe follow-?up\b(?! (?:questions?|emails?|messages?|calls?|reminders?|tasks?)\b)/iu
    ),
    textOnly: true,
    why: "a plan (private)",
  },
  {
    // A row of somebody's backlog, named by its letter and number.
    test: matches(/\b[Bb]acklog\b[^.\n]{0,20}\b[A-Z]\d{1,2}\b/u),
    why: "a backlog row (private)",
  },
  {
    // In a description or a commit message, a backlog id on its own in brackets: "(A8)". Not in
    // files, and not the ids of things (S3, H1, A4).
    test: matches(/\((?!S3\)|H[1-6]\)|A4\))[A-Z]\d{1,2}\)/u),
    textOnly: true,
    why: "a backlog row (private)",
  },
  {
    // In a description or a commit message, an agent thread as who did something: "the
    // web-sessions thread", "the UI thread". A chat product's own threads (the same thread, an
    // email thread) are not that, and in files a thread is usually the product's.
    test: (line) =>
      [...line.matchAll(/\bthe (?<name>[\w-]+) thread\b/giu)].find(
        (match) =>
          !THREADS_OF_A_PRODUCT.has((match.groups?.name ?? "").toLowerCase())
      )?.[0],
    textOnly: true,
    why: "an agent thread (private)",
  },
  {
    // In a description or a commit message "not built yet" is a plan. In a worker it is a
    // function that refuses with NotOffered and names its planned route, which is public.
    test: matches(/\bnot (?:yet built|built yet)\b/iu),
    textOnly: true,
    why: "a plan (private)",
  },
];
