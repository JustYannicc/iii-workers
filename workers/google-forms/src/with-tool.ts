// The few functions of this worker that one of Google's own tools does too, as Google's tool lists were
// on 30 December 2026. On an account whose agents use Google's tools every other one still asks the
// API, where what was chosen for the account allows it.
export const WITH_TOOL = [
  "google-forms::forms::copy",
  "google-forms::forms::rename",
  "google-forms::forms::trash",
  "google-forms::forms::trash-any",
] as const;
