// How Google Docs signs people in and where its API lives. Docs is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Docs and any other Google service a person turns
// on.
import { defineService, suites } from "connect/service";
import { googleTools } from "google-suite";

import { WITHOUT_TOOL } from "./without-tool.ts";

export const TOOL_MARKS = { read_doc: "reads" } as const;

const google = suites.google({
  limits: {
    headers: [],
    published: "allows 300 reads and 60 changes a minute for each person",
  },
  about: "Read and write documents",
  base_url: "https://docs.googleapis.com",
  id: "google-docs",
  vendor_reads: ["google-docs::documents::get", "google-docs::text::find"],
  vendor_sites: ["docs.google.com/document"],
  name: "Google Docs",
  // Reading, creating and editing documents. documents.get, documents.create and
  // documents.batchUpdate each accept this scope alone; an image is fetched by Google from its
  // public address, so no Drive scope is needed.
  // https://developers.google.com/workspace/docs/api/reference/rest/v1/documents/batchUpdate
  scopes: ["https://www.googleapis.com/auth/documents"],
});

export const service = defineService(
  {
    ...google,
    api: {
      ...google.api,
      // https://developers.google.com/workspace/docs/api/guides/configure-mcp-server
      tools: googleTools({
        names: Object.keys(TOOL_MARKS),
        scopes: ["https://www.googleapis.com/auth/documents.readonly"],
        url: "https://docsmcp.googleapis.com/mcp/v1",
      }),
    },
  },
  { withoutTool: WITHOUT_TOOL }
);
