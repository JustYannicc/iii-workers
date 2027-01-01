// Only public calendar facts cross into notify. Interests are compared here and never copied.
import { createHash } from "node:crypto";

import { Schema } from "effect";

import type { Change, Seen } from "./contracts.ts";
import { PublicFeedId } from "./contracts/shapes.ts";
import type { Alerts } from "./settings.ts";

// A feed's name or location can itself contain a meeting link.
const plain = (text: string) =>
  text
    .replaceAll(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+/giu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

const words = (text: string) =>
  text
    .normalize("NFC")
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu)
    ?.join(" ") ?? "";

const matches = (event: Seen, interests: readonly string[]) => {
  // Padding makes both ends word boundaries. A phrase cannot straddle the two fields.
  const fields = [event.name, event.place ?? ""].map(
    (field) => ` ${words(plain(field))} `
  );
  return interests.some((interest) => {
    const phrase = words(interest);
    return (
      phrase !== "" && fields.some((field) => field.includes(` ${phrase} `))
    );
  });
};

const isFeed = Schema.is(PublicFeedId);
const moved = ({ before, event, fields }: Change) =>
  before !== null &&
  ((fields.includes("time") &&
    (before.start_at !== event.start_at || before.end_at !== event.end_at)) ||
    (fields.includes("place") && before.place !== event.place));

export const alertsEnabled = (alerts: Alerts) =>
  alerts.on && alerts.interests.some((interest) => words(interest) !== "");

export const qualifies = (change: Change, alerts: Alerts) =>
  alertsEnabled(alerts) &&
  change.account === null &&
  change.source.kind === "calendar" &&
  isFeed(change.source.id) &&
  (alerts.sources.length === 0 || alerts.sources.includes(change.source.id)) &&
  (change.kind === "event.added"
    ? matches(change.event, alerts.interests)
    : change.kind === "event.changed" && alerts.updates && moved(change));

// Public event pages use a slug or /event/evt-… . Never forward query strings or fragments.
const page =
  /^https:\/\/(?:luma\.com|lu\.ma)\/(?<path>event\/evt-[a-z0-9]+|[a-z0-9][a-z0-9_-]*)\/?(?:[?#][^\s]*)?$/iu;
const reserved =
  /^(?:calendar|calendars|discover|explore|event|events|home|login|logout|signin|signout|signup|settings|user|usr-.+|manage|create|pay|api|cal-.+|discplace-.+)$/iu;
const eventLink = (url: string | null) => {
  const path = page.exec(url ?? "")?.groups?.path;
  return path === undefined || reserved.test(path)
    ? undefined
    : `https://luma.com/${path}`;
};

const digest = (...parts: readonly (string | null)[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export const identity = ({ event, source, kind }: Change) => {
  const link = eventLink(event.url);
  const id =
    /^(?<id>evt-[a-zA-Z0-9]+)(?:@events\.lu\.ma)?$/u.exec(event.id)?.groups
      ?.id ?? /\/(?<id>evt-[a-zA-Z0-9]+)$/u.exec(link ?? "")?.groups?.id;
  const fallback = link === undefined ? digest(source.id, event.id) : null;
  return {
    event: id === undefined ? fallback : digest(id),
    link: link === undefined ? null : digest(link),
    revision:
      kind === "event.added"
        ? "added"
        : digest(event.start_at, event.end_at, event.place),
  };
};

export const message = ({ event, kind }: Change) => {
  const link = eventLink(event.url);
  const facts = {
    title: `${kind === "event.added" ? "Luma" : "Luma update"} · ${plain(event.name)}`,
    body: [event.start_at, plain(event.place ?? "")]
      .filter(Boolean)
      .join(" · "),
  };
  return link === undefined ? facts : { ...facts, link };
};
