// A new picture of a tab's page, and a file that was downloaded in a tab. Both only from a tab the
// chat's own agent opened, asked before and again after: a person can take a tab over at any moment.
import { Clock, Effect } from "effect";
import { call } from "iii-effect";

import type { Chat } from "./chat.ts";
import { NotPut } from "./contracts.ts";
import type { File, Room } from "./file.ts";
import { pageOf } from "./note.ts";
import { MB } from "./settings.ts";
import { listDownloads, readDownload, takeScreenshot } from "./stock.ts";
import { browserFailed, openTab, ownTab } from "./tab.ts";

const noPage = () =>
  new NotPut({
    explanation:
      "It comes from no web page with an address, and the person has to see where a file comes from.",
    reason: "no_page",
  });

const moved = () =>
  new NotPut({
    explanation:
      "The tab went to another page or was replaced meanwhile, so nothing was handed on. Wait until the page stays, then call again.",
    reason: "changed",
  });

/** The tab is still the one that was looked at, and still the agents'. */
const stillOpen = (tab: {
  readonly created_ms: number;
  readonly session_id: string;
}) =>
  Effect.gen(function* again() {
    const now = yield* openTab(tab.session_id);
    if (now.created_ms !== tab.created_ms) {
      return yield* moved();
    }
    return now;
  });

/** The largest download the browser hands out. */
const BROWSER_MOST_MB = 25;

const KINDS = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
]);

export const pictureOf = (chat: Chat, id: string, room: Room) =>
  Effect.gen(function* picturing() {
    const tab = yield* ownTab(chat, id);
    const at = yield* Clock.currentTimeMillis;
    const { content, details } = yield* call(takeScreenshot, {
      session_id: id,
    }).pipe(Effect.mapError(browserFailed));
    const after = yield* stillOpen(tab);
    // The browser reads the address after it took the picture. Only where all three are one page
    // is it the address of what the picture shows.
    const page = pageOf(details.url);
    if (page === undefined) {
      return yield* noPage();
    }
    if (pageOf(tab.url) !== page || pageOf(after.url) !== page) {
      return yield* moved();
    }
    const image = content.find(({ type }) => type === "image");
    const mime = image?.mime ?? "";
    const kind = KINDS.get(mime);
    if (image?.data === undefined || kind === undefined) {
      return yield* new NotPut({
        explanation:
          "iii's browser answered with no picture this version of outgoing knows. outgoing needs an update.",
        reason: "unavailable",
      });
    }
    const bytes = Buffer.from(image.data, "base64");
    yield* room(bytes.byteLength);
    const [host] = page.split(/[/:]/u);
    const time = new Date(at).toISOString().slice(0, 19).replaceAll(":", "-");
    const file: File = {
      at,
      bytes,
      mime,
      name: `${host} ${time}Z.${kind}`,
      page,
      source: "screenshot",
    };
    return file;
  });

export const downloadOf = (
  chat: Chat,
  { guid, tab: id }: { readonly guid: string; readonly tab: string },
  room: Room
) =>
  Effect.gen(function* downloading() {
    const tab = yield* ownTab(chat, id);
    const { downloads } = yield* call(listDownloads, { session_id: id }).pipe(
      Effect.mapError(browserFailed)
    );
    const found = downloads.find((each) => each.guid === guid);
    if (found?.state !== "completed") {
      return yield* new NotPut({
        explanation:
          found === undefined
            ? "This tab has no such download."
            : "This download is not complete.",
        reason: "not_found",
      });
    }
    const page = pageOf(found.url);
    if (page === undefined) {
      return yield* noPage();
    }
    yield* room(found.received_bytes);
    if (found.received_bytes > BROWSER_MOST_MB * MB) {
      return yield* new NotPut({
        explanation: `The file is larger than ${BROWSER_MOST_MB} MB, the most iii's browser hands out.`,
        reason: "too_large",
      });
    }
    const { data } = yield* call(readDownload, {
      guid,
      session_id: id,
    }).pipe(Effect.mapError(browserFailed));
    const bytes = Buffer.from(data, "base64");
    if (bytes.byteLength !== found.received_bytes) {
      return yield* new NotPut({
        explanation:
          "The file has another size than the browser downloaded, so nothing was handed on.",
        reason: "changed",
      });
    }
    yield* stillOpen(tab);
    const file: File = {
      at: found.started_ms,
      bytes,
      mime: "application/octet-stream",
      name: found.file_name,
      page,
      source: "download",
    };
    return file;
  });
