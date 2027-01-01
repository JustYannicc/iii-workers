// How Google Sheets signs people in and where its API lives. Sheets is one service of the Google
// suite: one Google sign-in serves Gmail, Drive, Sheets and any other Google service a person
// turns on.
import { defineService, suites } from "connect/service";

export const service = defineService(
  suites.google({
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
  }),
  // Google has a tool of its own for every one of its functions.
  { withoutTool: [] }
);
