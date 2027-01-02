// The functions of this worker that Google has no tool of its own for, as Google's tool lists were on
// 30 December 2026. On an account whose agents use Google's tools these still ask Docs's API, where what
// was chosen for the account allows it; every other function has a tool and does not. Which tool does
// what each of the others does is in google-suite/testing, and a test holds the two together.
export const WITHOUT_TOOL = [
  "google-docs::comments::delete",
  "google-docs::comments::delete-reply",
  "google-docs::dropdowns::define",
  "google-docs::dropdowns::delete-definition",
  "google-docs::dropdowns::insert",
  "google-docs::dropdowns::select",
  "google-docs::dropdowns::update-definition",
] as const;
