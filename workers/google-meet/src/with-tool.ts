// The few functions of this worker that one of Google's own tools does too, as Google's tool lists were
// on 30 December 2026. On an account whose agents use Google's tools every other one still asks the
// API, where what was chosen for the account allows it.
export const WITH_TOOL = [
  "google-meet::recordings::get",
  "google-meet::recordings::list",
  "google-meet::smart-notes::get",
  "google-meet::smart-notes::list",
  "google-meet::spaces::create",
  "google-meet::spaces::create-any",
  "google-meet::transcript-entries::list",
  "google-meet::transcripts::get",
  "google-meet::transcripts::list",
] as const;
