// How Google Drive signs people in and where its API lives. Drive is one service of the Google
// suite: one Google sign-in serves Gmail, Drive and any other Google service a person turns on.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://www.googleapis.com",
    id: "drive",
    name: "Google Drive",
    // Reading only. Writing asks for more, and every account signs in again.
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  })
);
