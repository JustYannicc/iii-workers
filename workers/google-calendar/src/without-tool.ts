// The functions of this worker that Google has no tool of its own for, as Google's tool lists were on
// 30 December 2026. On an account whose agents use Google's tools these still ask Calendar's API, where what
// was chosen for the account allows it; every other function has a tool and does not. Which tool does
// what each of the others does is in google-suite/testing, and a test holds the two together.
export const WITHOUT_TOOL = [
  "google-calendar::acl::create",
  "google-calendar::acl::delete",
  "google-calendar::acl::get",
  "google-calendar::acl::list",
  "google-calendar::acl::update",
  "google-calendar::calendar-list::add",
  "google-calendar::calendar-list::remove",
  "google-calendar::calendar-list::update",
  "google-calendar::calendars::create",
  "google-calendar::calendars::delete",
  "google-calendar::calendars::transfer",
  "google-calendar::calendars::update",
  "google-calendar::calendars::update-any",
  "google-calendar::colors::get",
  "google-calendar::events::move",
  "google-calendar::events::move-any",
  "google-calendar::settings::get",
  "google-calendar::settings::list",
] as const;
