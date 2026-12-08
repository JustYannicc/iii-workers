// How Google Photos signs people in and where its API lives. Photos is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Photos and any other Google service a person
// turns on.
//
// Since 31 March 2025 Google's Library API reaches only what an app uploaded itself; a person's
// own photos are reached through the Picker API, where they choose what to share in Google's
// own page. This service is the Picker: https://developers.google.com/photos/picker/reference/rest
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://photospicker.googleapis.com",
    id: "photos",
    name: "Google Photos",
    // Only what the person picks, read only.
    scopes: [
      "https://www.googleapis.com/auth/photospicker.mediaitems.readonly",
    ],
  })
);
