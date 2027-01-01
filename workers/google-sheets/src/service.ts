// How Google Sheets signs people in and where its API lives. Sheets is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Sheets and any other Google service a person
// turns on.
import { defineService, suites } from "connect/service";
import { googleTools } from "google-suite";

const google = suites.google({
  limits: {
    headers: [],
    published: "allows 60 reads and 60 changes a minute for each person",
  },
  about: "Read and write spreadsheets",
  base_url: "https://sheets.googleapis.com",
  id: "google-sheets",
  vendor_reads: [
    "google-sheets::spreadsheets::read",
    "google-sheets::spreadsheets::get",
    "google-sheets::values::get",
  ],
  vendor_sites: ["docs.google.com/spreadsheets"],
  name: "Google Sheets",
  // Read and write every spreadsheet the account can open. Google calls it sensitive, not
  // restricted; spreadsheets.readonly would not cover the writes, and adding a scope later
  // makes every account sign in again.
  // https://developers.google.com/workspace/sheets/api/scopes
  scopes: ["https://www.googleapis.com/auth/spreadsheets"],
});

export const TOOL_MARKS = {
  get_spreadsheet: "reads",
  get_values: "reads",
} as const;

export const service = defineService(
  {
    ...google,
    api: {
      ...google.api,
      tools: googleTools({
        names: Object.keys(TOOL_MARKS),
        // https://developers.google.com/workspace/guides/configure-mcp-servers (Sheets)
        scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
        url: "https://sheetsmcp.googleapis.com/mcp/v1",
      }),
    },
  },
  // Google has a tool of its own for every one of its functions.
  { withoutTool: [] }
);
