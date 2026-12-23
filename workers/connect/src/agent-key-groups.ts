// What a coding agent's key can be held to, in groups a person can tick: each a plain name and the
// exact functions behind it. A group is only a way to fill in the list. The list is what is kept, so
// a function added to a group here reaches no key until its person ticks the box again.
// scripts/agent-key-groups.test.ts holds every id to its worker's own contracts: a plain read.

export interface FunctionGroup {
  readonly title: string;
  readonly about: string;
  readonly functions: readonly string[];
}

const of = (worker: string, ...names: readonly string[]) =>
  names.map((name) => `${worker}::${name}`);

export const FUNCTION_GROUPS: readonly FunctionGroup[] = [
  {
    about: "Search the web and read pages. Calls can cost money.",
    functions: [
      ...of("exa", "web::answer", "web::search"),
      ...of("firecrawl", "extract-json", "map", "search"),
    ],
    title: "Web",
  },
  {
    about: "Places, routes and weather in Google Maps. Calls can cost money.",
    functions: of(
      "google-maps",
      "addresses::geocode",
      "addresses::reverse",
      "places::get",
      "places::nearby",
      "places::search",
      "routes::compute",
      "weather::current"
    ),
    title: "Maps",
  },
  {
    about:
      "Trains, weather, holidays, addresses, bin collections, maps and open data.",
    functions: of(
      "swiss-open-data",
      "addresses::search",
      "datasets::fetch",
      "datasets::get",
      "datasets::search",
      "geo::identify",
      "geo::layers",
      "holidays::list",
      "transit::departures",
      "transit::disruptions",
      "transit::fare",
      "transit::journeys",
      "transit::stations",
      "transit::trip",
      "waste::collections",
      "weather::forecast",
      "weather::warnings"
    ),
    title: "Swiss public data",
  },
  {
    about: "Your tasks, projects and their comments in Todoist.",
    functions: of(
      "todoist",
      "comments::list",
      "labels::list",
      "projects::get",
      "projects::list",
      "sections::list",
      "tasks::get",
      "tasks::list",
      "tasks::list-completed"
    ),
    title: "Tasks",
  },
  {
    about:
      "Your Google calendars with their guests and notes, and when colleagues are free.",
    functions: of(
      "google-calendar",
      "agenda",
      "calendars::get",
      "calendars::list",
      "events::get",
      "events::instances",
      "events::list",
      "free-busy"
    ),
    title: "Calendar",
  },
  {
    about: "Search and read your Gmail.",
    functions: of(
      "gmail",
      "labels::list",
      "messages::get",
      "messages::list",
      "messages::read",
      "messages::search",
      "threads::list",
      "threads::read"
    ),
    title: "Mail",
  },
  {
    about: "Search and read your chats, and look up the people in them.",
    functions: of(
      "messages",
      "accounts::list",
      "chats::get",
      "chats::list",
      "get",
      "list",
      "people::search",
      "search"
    ),
    title: "Messages",
  },
  {
    about: "Search Google Drive and read documents, sheets and slides.",
    functions: [
      ...of(
        "google-drive",
        "files::get",
        "files::list",
        "files::read",
        "files::search"
      ),
      ...of("google-docs", "documents::text"),
      ...of("google-sheets", "spreadsheets::read"),
      ...of("google-slides", "presentations::read"),
    ],
    title: "Files",
  },
  {
    about: "Your Google Contacts, and people Google kept from your mail.",
    functions: of(
      "google-contacts",
      "people::get",
      "people::list",
      "people::search"
    ),
    title: "Contacts",
  },
];

/** What a new list begins with: every group, for the person to take out what they don't want. */
export const EVERY_GROUP = FUNCTION_GROUPS.flatMap(
  ({ functions }) => functions
);
