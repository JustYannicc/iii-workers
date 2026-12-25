// Which functions open a web address they are given, or have a service open it, and the names under
// which they take one: what the rule made-up-addresses looks at until a person changes its settings.
// Another worker that has to know such an argument imports the names as `rules/addresses`; nothing
// here needs Node.
//
// What reaches others without an address in its arguments is not here: a message, a comment, code
// the agent runs, what it types into a page or a simulator it has open.

/** Function ids; `*` stands for any run of characters. */
export const ADDRESS_OPENERS = [
  "browser::auto-fetch",
  "browser::crawl",
  "browser::dynamic-fetch",
  "browser::fetch",
  "browser::map",
  "browser::navigate",
  "browser::screenshot-url",
  "browser::session-fetch",
  "browser::session-open",
  "browser::sessions::attach",
  "browser::sessions::start",
  "browser::stealthy-fetch",
  "exa::pages::read",
  "firecrawl::*",
  "google-calendar::calendar-list::subscribe-url",
  "google-docs::*",
  "google-forms::forms::set-theme",
  "google-maps::photos::upload",
  "google-sheets::images::insert",
  "google-slides::*",
  "ios-simulator::open-url",
  "linkedin::profile::featured::add::preview",
  "media::*",
  "podcasts::feeds::*",
  "reader::read",
  "trello::attachments::create*",
  "web::fetch",
  "web::page::watch",
] as const;

/**
 * The names of the arguments that hold an address, or a list of them, however deep they stand.
 * `image_url` stands for `imageUrl` too: Google takes both.
 */
export const ADDRESS_FIELDS = [
  "address",
  "cdp_url",
  "content_url",
  "header_image_url",
  "image_uri",
  "image_url",
  "link",
  "proxy",
  "source_url",
  "start_urls",
  "uri",
  "url",
  "urls",
] as const;
