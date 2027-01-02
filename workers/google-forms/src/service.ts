// How Google Forms signs people in and where its API lives. Forms is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Forms and any other Google service a person turns
// on.
import { defineService, suites } from "connect/service";
import { functionsOf } from "google-suite";

import { WITH_TOOL } from "./with-tool.ts";

export const service = defineService(
  suites.google({
    limits: {
      headers: [],
      published: "allows 390 reads and 150 changes a minute for each person",
    },
    about: "Make forms and read their answers",
    base_url: "https://forms.googleapis.com",
    id: "google-forms",
    vendor_reads: ["google-forms::forms::get", "google-forms::responses::list"],
    vendor_sites: ["docs.google.com/forms"],
    name: "Google Forms",
    // forms.body: read, create and change forms and set how they are published (forms.body.readonly
    // would only read). forms.responses.readonly: read the answers. Watches need the read scope of
    // what they watch: forms.body for schema, forms.responses.readonly for responses. Each is the
    // narrowest Google lists for those methods; a Drive scope would reach far more.
    scopes: [
      "https://www.googleapis.com/auth/forms.body",
      "https://www.googleapis.com/auth/forms.responses.readonly",
    ],
  }),
  {
    withoutTool: {
      allBut: WITH_TOOL,
      of: functionsOf(
        "google-forms",
        async () => await import("./contracts.ts")
      ),
    },
  }
);
