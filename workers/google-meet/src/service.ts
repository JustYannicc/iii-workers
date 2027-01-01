// How Google Meet signs people in and where its API lives. Meet is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Meet and any other Google service a person
// turns on.
import { defineService, suites } from "connect/service";
import { functionsOf } from "google-suite";

import { WITH_TOOL } from "./with-tool.ts";

export const service = defineService(
  suites.google({
    limits: {
      headers: [],
      published: "allows 600 reads and 100 changes a minute for each person",
    },
    // Meet REST API v2. Every function here is in v2 itself, none in a preview surface:
    // https://developers.google.com/workspace/meet/api/reference/rest
    about: "Make meetings and read recordings and transcripts",
    base_url: "https://meet.googleapis.com",
    id: "google-meet",
    vendor_reads: [
      "google-meet::conferences::list",
      "google-meet::spaces::get",
      "google-meet::transcripts::list",
    ],
    vendor_sites: ["meet.google.com"],
    name: "Google Meet",
    scopes: [
      // Reads every conference the person took part in: records, participants, recordings,
      // transcripts, smart notes, and spaces and their members.
      "https://www.googleapis.com/auth/meetings.space.readonly",
      // Makes spaces, ends their conferences and manages their members. Google allows those
      // only on spaces this app made.
      "https://www.googleapis.com/auth/meetings.space.created",
      // Changes the settings of any of the person's spaces, such as the one a calendar event
      // made, not only those this app made.
      "https://www.googleapis.com/auth/meetings.space.settings",
    ],
  }),
  {
    withoutTool: {
      allBut: WITH_TOOL,
      of: functionsOf(
        "google-meet",
        async () => await import("./contracts.ts")
      ),
    },
  }
);
