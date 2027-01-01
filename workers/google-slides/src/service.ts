// How Google Slides signs people in and where its API lives. Slides is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Slides and any other Google service a person turns
// on.
import { defineService, suites } from "connect/service";
import { googleTools } from "google-suite";

export const TOOL_MARKS = {
  read_presentation: "reads",
  read_slide_page: "reads",
} as const;

const google = suites.google({
  limits: {
    headers: [],
    published: "allows 600 reads a minute for each person",
  },
  about: "Read and write presentations",
  base_url: "https://slides.googleapis.com",
  id: "google-slides",
  vendor_reads: [
    "google-slides::presentations::read",
    "google-slides::presentations::get",
    "google-slides::pages::get",
  ],
  vendor_sites: ["docs.google.com/presentation"],
  name: "Google Slides",
  // Reading and editing every presentation the person can open, and creating new ones. Images
  // are inserted from public addresses, which needs no Drive scope; drive.file would reach only
  // the files this app made or a person picked, not the decks they already have.
  scopes: ["https://www.googleapis.com/auth/presentations"],
});

export const service = defineService(
  {
    ...google,
    api: {
      ...google.api,
      tools: googleTools({
        names: Object.keys(TOOL_MARKS),
        // https://developers.google.com/workspace/guides/configure-mcp-servers (Slides)
        scopes: ["https://www.googleapis.com/auth/presentations.readonly"],
        url: "https://slidesmcp.googleapis.com/mcp/v1",
      }),
    },
  },
  // Google has a tool of its own for every one of its functions.
  { withoutTool: [] }
);
