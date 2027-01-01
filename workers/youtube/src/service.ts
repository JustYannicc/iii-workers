// How YouTube signs people in and where its API lives. YouTube is a service of the Google suite:
// one Google sign-in serves it, Gmail, Drive and the rest.
//
// Reading and changing are two services on the same origin, so a person can connect YouTube to
// read only: `youtube` asks for youtube.readonly; `youtube-manage` asks for youtube.force-ssl,
// which every write of the Data API takes (playlistItems.insert and delete, videos.rate,
// playlists.insert, update and delete, subscriptions.insert and delete) and comments and captions
// need. Both are ticked on connect's page; untick "YouTube (changes)" for an account that should
// only be read.
// Reference: https://developers.google.com/youtube/v3/docs
import { defineService, suites } from "connect/service";
import { functionsOf } from "google-suite";

/** The Data API's address; every path below starts with it. */
export const API = "/youtube/v3";

const of = functionsOf("youtube", async () => await import("./contracts.ts"), [
  "youtube::on-upload::poll",
]);

export const service = defineService(
  suites.google({
    limits: {
      headers: [],
      published:
        "allows 10,000 units a day for all accounts together, and renews them at midnight Pacific time",
    },
    base_url: "https://youtube.googleapis.com",
    about: "See subscriptions, playlists and likes",
    id: "youtube",
    vendor_reads: ["youtube::videos::search", "youtube::videos::get"],
    vendor_sites: ["www.youtube.com", "m.youtube.com", "studio.youtube.com"],
    name: "YouTube",
    // See the account's subscriptions, playlists, likes and channel; search.
    scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
  }),
  { withoutTool: { allBut: [], of } }
);

export const manage = defineService(
  suites.google({
    limits: {
      headers: [],
      published:
        "allows 10,000 units a day for all accounts together, and renews them at midnight Pacific time",
    },
    base_url: "https://youtube.googleapis.com",
    about: "Change playlists, likes and subscriptions",
    id: "youtube-manage",
    vendor_reads: [],
    vendor_sites: ["www.youtube.com", "m.youtube.com", "studio.youtube.com"],
    name: "YouTube (changes)",
    // Add to and remove from playlists, make, rename and delete them, like and dislike,
    // subscribe and unsubscribe. The narrower `youtube` would do for these; force-ssl adds
    // comments and captions, so nobody signs in again once those are built.
    scopes: ["https://www.googleapis.com/auth/youtube.force-ssl"],
  }),
  { withoutTool: { allBut: [], of } }
);
