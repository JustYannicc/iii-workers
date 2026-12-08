// How Google Forms signs people in and where its API lives. Forms is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Forms and any other Google service a person turns
// on.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://forms.googleapis.com",
    id: "forms",
    name: "Google Forms",
    // Reading a form and setting how it is published. forms.body.readonly would do for reading,
    // but setPublishSettings needs forms.body, which covers both. Responses and watches ask for
    // more, and every account signs in again.
    scopes: ["https://www.googleapis.com/auth/forms.body"],
  })
);
