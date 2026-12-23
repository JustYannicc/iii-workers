// What a coding agent's key can be held to, in groups a person can tick: each a plain name and the
// exact functions behind it. A group is only a way to fill in the list. The list is what is kept, so
// a function added to a group here reaches no key until its person ticks the box again.
// scripts/agent-key-groups.test.ts holds every id to its worker's own contracts: a plain read.

export interface FunctionGroup {
  readonly title: string;
  readonly about: string;
  /** Holds what is the person's or others' own: listed apart, with why. */
  readonly personal: boolean;
  readonly functions: readonly string[];
}

const of = (worker: string, ...names: readonly string[]) =>
  names.map((name) => `${worker}::${name}`);

export const FUNCTION_GROUPS: readonly FunctionGroup[] = [
  {
    about: "Search the web and read pages. Calls can cost money.",
    functions: [
      ...of("exa", "pages::read", "web::answer", "web::search"),
      ...of("firecrawl", "extract-json", "map", "search"),
    ],
    personal: false,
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
    personal: false,
    title: "Maps",
  },
  {
    about: "Trains, weather, holidays, addresses and maps of Switzerland.",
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
    personal: false,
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
    personal: true,
    title: "Tasks",
  },
  {
    about: "Your Google calendars, with the guests and notes in them.",
    functions: of(
      "google-calendar",
      "agenda",
      "calendars::get",
      "calendars::list",
      "events::get",
      "events::instances",
      "events::list",
      "free-busy",
      "tasks::list"
    ),
    personal: true,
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
    personal: true,
    title: "Mail",
  },
  {
    about: "Search and read your chats.",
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
    personal: true,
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
    personal: true,
    title: "Files",
  },
  {
    about: "The people in your Google Contacts.",
    functions: of(
      "google-contacts",
      "people::get",
      "people::list",
      "people::search"
    ),
    personal: true,
    title: "Contacts",
  },
];
