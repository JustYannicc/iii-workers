// How Gmail signs people in and where its API lives. Gmail is one service of the Google suite:
// one Google sign-in serves Gmail, Drive and any other Google service a person turns on.
import { defineService, suites } from "signalbox-connect/service";

export const service = defineService(
  suites.google({
    base_url: "https://gmail.googleapis.com",
    id: "gmail",
    name: "Gmail",
    // Reading only. Sending, labelling or deleting asks for more, and every account signs in again.
    scopes: ["https://www.googleapis.com/auth/gmail.readonly"],
  })
);
