// How Google Photos signs people in and where its API lives. Photos is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Photos and any other Google service a person
// turns on.
//
// Since 31 March 2025 Google's Library API reaches only what an app uploaded itself; a person's
// own photos are reached through the Picker API, where they choose what to share in Google's
// own page. `service` is the Picker: https://developers.google.com/photos/picker/reference/rest
// `library` is the Library API for what this app itself made (albums, and media items it
// uploaded): https://developers.google.com/photos/library/reference/rest. Each service has its own
// consent and scopes, including when fetching the bytes of an item.
import { defineService, suites } from "connect/service";
import { functionsOf } from "google-suite";

export const MEDIA_ORIGIN = "https://lh3.googleusercontent.com";

const photosDescription = (input: Parameters<typeof suites.google>[0]) => {
  const description = suites.google(input);
  return {
    ...description,
    api: { ...description.api, media_origins: [MEDIA_ORIGIN] },
  };
};

const of = functionsOf(
  "google-photos",
  async () => await import("./contracts.ts")
);

export const service = defineService(
  photosDescription({
    base_url: "https://photospicker.googleapis.com",
    limits: {
      headers: [],
      published: "allows 100,000 requests a minute for all accounts together",
    },
    about: "Use the photos you pick",
    id: "google-photos",
    vendor_reads: [
      "google-photos::sessions::get",
      "google-photos::media::list",
    ],
    vendor_sites: ["photos.google.com"],
    name: "Google Photos",
    // Only what the person picks, read only.
    scopes: [
      "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
    ],
  }),
  { withoutTool: { allBut: [], of } }
);

const libraryDescription = photosDescription({
  base_url: "https://photoslibrary.googleapis.com",
  limits: {
    headers: [],
    published: "allows 10,000 requests a day for all accounts together",
  },
  about: "Add photos and albums, and manage the ones added here",
  id: "google-photos-library",
  vendor_reads: [
    "google-photos::albums::list",
    "google-photos::library-items::search",
    "google-photos::library-items::list",
  ],
  vendor_sites: ["photos.google.com"],
  name: "Google Photos Library",
  // What Google still allows since 31 March 2025, all limited to what this app made:
  // https://developers.google.com/photos/overview/authorization
  scopes: [
    // Make albums, add to them, add enrichments.
    "https://www.googleapis.com/auth/photoslibrary.appendonly",
    // Read albums and media items this app made.
    "https://www.googleapis.com/auth/photoslibrary.readonly.appcreateddata",
    // Rename albums, set covers, remove items, describe items this app made.
    "https://www.googleapis.com/auth/photoslibrary.edit.appcreateddata",
  ],
});

export const library = defineService(
  {
    ...libraryDescription,
    api: {
      ...libraryDescription.api,
      // Both replies contain the upload token. Keep them between Connect and this worker.
      secret_answers: ["/v1/uploads", "/v1/mediaItems:batchCreate"],
      send_headers: ["x-goog-upload-content-type", "x-goog-upload-protocol"],
    },
  },
  { withoutTool: { allBut: [], of } }
);
