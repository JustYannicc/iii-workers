// How Google Drive signs people in and where its API lives. Drive is one service of the Google
// suite: one Google sign-in serves Gmail, Drive and any other Google service a person turns on.
import { defineService, suites } from "connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://www.googleapis.com",
    id: "google-drive",
    name: "Google Drive",
    // drive (restricted): every file the person can reach, to read, share, comment on and
    // change; the narrower drive.file covers only files this app created or opened.
    // drive.apps.readonly: apps.list and apps.get accept no other scope. Changing these makes
    // every connected account sign in again.
    scopes: [
      "https://www.googleapis.com/auth/drive",
      "https://www.googleapis.com/auth/drive.apps.readonly",
    ],
    // A client-side encryption token is a credential for the key service: connect blanks it in
    // the answer, so it never leaves connect.
    withhold: [{ fields: ["jwt"], path: "/drive/v3/files/generateCseToken" }],
  })
);
