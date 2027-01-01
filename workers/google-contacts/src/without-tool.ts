// The functions of this worker that Google has no tool of its own for, as Google's tool lists were on
// 30 December 2026. On an account whose agents use Google's tools these still ask People's API, where what
// was chosen for the account allows it; every other function has a tool and does not. Which tool does
// what each of the others does is in google-suite/testing, and a test holds the two together.
export const WITHOUT_TOOL = [
  "google-contacts::directory::list",
  "google-contacts::group-members::modify",
  "google-contacts::groups::create",
  "google-contacts::groups::delete",
  "google-contacts::groups::get",
  "google-contacts::groups::get-many",
  "google-contacts::groups::list",
  "google-contacts::groups::update",
  "google-contacts::other-contacts::copy",
  "google-contacts::other-contacts::list",
  "google-contacts::people::create",
  "google-contacts::people::create-many",
  "google-contacts::people::delete",
  "google-contacts::people::delete-many",
  "google-contacts::people::duplicates",
  "google-contacts::people::export",
  "google-contacts::people::get",
  "google-contacts::people::get-many",
  "google-contacts::people::import",
  "google-contacts::people::list",
  "google-contacts::people::merge",
  "google-contacts::people::update",
  "google-contacts::people::update-many",
  "google-contacts::photos::delete",
  "google-contacts::photos::replace",
  "google-contacts::photos::update",
] as const;
