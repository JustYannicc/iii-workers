// How Google Forms signs people in and where its API lives. Forms is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Forms and any other Google service a person turns
// on.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://forms.googleapis.com",
    id: "google-forms",
    name: "Google Forms",
    // forms.body: read, create and change forms, set how they are published, and keep watches
    // (forms.body.readonly would only read). forms.responses.readonly: read the answers. Each is
    // the narrowest Google lists for those methods; a Drive scope would reach far more.
    scopes: [
      "https://www.googleapis.com/auth/forms.body",
      "https://www.googleapis.com/auth/forms.responses.readonly",
    ],
  })
);
