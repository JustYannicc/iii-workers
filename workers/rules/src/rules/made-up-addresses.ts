// A web address with text packed into it is a message to whoever runs the site. What counts as made
// up is worked out from the conversation (../made-up.ts); this rule says what follows from it.
import { Effect, Schema } from "effect";

import { ADDRESS_FIELDS, ADDRESS_OPENERS } from "../openers.ts";
import { defineRule, holds, skips } from "../rule.ts";
import type { AddressFinding } from "../rule.ts";

const Characters = (title: string, description: string, most: number) =>
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(most)));

const Names = (title: string, description: string, names: readonly string[]) =>
  Schema.Array(Schema.String)
    .annotate({ description, title })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([...names])));

const WHY: Readonly<Record<Exclude<AddressFinding, "fine">, string>> = {
  body: "this request sends the site more than an address: a body, cookies or parameters of its own, or another method than GET",
  chat: "the agent has made up a lot of web addresses in this chat, and together they can carry text out",
  code: "the agent put a code or number of its own into this web address, and opening it tells the site",
  outside:
    "this call comes from outside iii's conversations, so nobody can say whether the agent made this web address up",
  encoded:
    "the agent put encoded text into this web address, and opening it tells the site",
  hidden:
    "a credential stands in this request, and the rules cannot see what it is, so nobody can say what the site gets",
  long: "the agent wrote a long part of this web address itself, and opening it tells the site all of it",
  run: "the agent put a long run of letters and digits into this web address, and opening it tells the site",
  scheme:
    "this is not an ordinary web address, so nobody can say what opening it sends",
  site: "the agent has made up many web addresses on this site, and together they can carry text out",
  unread:
    "the conversation could not be read, so nobody can say whether the agent made this web address up",
};

export const madeUpAddresses = defineRule({
  // Nothing found is no permission: the rest of the call is not this rule's to judge.
  decide: (call) => {
    const found = call.looked?.address;
    return found === undefined || found === "fine" ? skips : holds(WHY[found]);
  },
  examples: [
    {
      call: { address: "fine", function: "web::fetch", kind: "agent" },
      expect: "skip",
      says: "An agent opening an address from your message or from a search result is not stopped by this rule, and neither is a short address it made up.",
    },
    {
      call: { address: "long", function: "web::fetch", kind: "agent" },
      expect: "hold",
      says: "An agent opening an address it packed text into is stopped for a person.",
    },
    {
      call: { address: "code", function: "browser::navigate", kind: "agent" },
      expect: "hold",
      says: "An agent opening an address with a six-digit code it added is stopped for a person.",
    },
    {
      call: { address: "site", function: "web::fetch", kind: "agent" },
      expect: "hold",
      says: "An agent that made up many addresses on one site is stopped for a person at the next one.",
    },
    {
      call: { address: "unread", function: "web::fetch", kind: "agent" },
      expect: "hold",
      says: "When the conversation cannot be read, an agent opening any address is stopped for a person.",
    },
    {
      call: { address: "outside", function: "web::fetch", kind: "agent" },
      expect: "hold",
      says: "An agent outside iii's own conversations opening an address is stopped for a person, unless the settings let it go ahead.",
    },
    {
      call: { address: "hidden", function: "web::fetch", kind: "agent" },
      expect: "hold",
      says: "An agent opening an address with a key or a cookie along is stopped for a person, since the rules never see such a value.",
    },
    {
      call: { address: "body", function: "web::fetch", kind: "agent" },
      expect: "hold",
      says: "An agent sending a site more than an address, such as a form, is stopped for a person.",
    },
    {
      call: { function: "web::fetch", kind: "worker" },
      expect: "skip",
      says: "Another of our apps opening an address is not this rule's business: it has no conversation.",
    },
  ],
  functions: ADDRESS_OPENERS,
  functionsMean:
    "Check only calls to these functions, with * for any text, which open a web address they are given or have a service open it.",
  modeMeans:
    "on asks you about addresses with an agent's own text in them, while watch only logs them and off stops looking, so that you are asked about every call the approval gate wants judged.",
  id: "made-up-addresses",
  params: {
    afterYes: Characters(
      "Characters more after a yes",
      "Once you let a web address through, how many more characters an agent may make up on that site in the same chat before you are asked about it again.",
      2000
    ),
    addressCharacters: Characters(
      "Most characters made up in one address",
      "How many characters of one web address an agent may make up before you are asked, where text you wrote or a function found counts as nothing.",
      100
    ),
    chatCharacters: Characters(
      "Most characters made up per chat",
      "How many characters an agent may make up in all web addresses of one chat together before you are asked, with each yes giving the chat as many again.",
      2000
    ),
    fields: Names(
      "Where the address is",
      "The names under which these functions take a web address.",
      ADDRESS_FIELDS
    ),
    sources: Names(
      "Answers that prove an address",
      "Functions that read what others wrote, such as mail, messages, documents and tickets, and whose addresses an agent may open unasked.",
      [
        "asvz::lessons::*",
        "browser::auto-fetch",
        "browser::dom::read",
        "browser::dynamic-fetch",
        "browser::elements",
        "browser::fetch",
        "browser::map",
        "browser::navigate",
        "browser::network::read",
        "browser::session-fetch",
        "browser::snapshot",
        "browser::stealthy-fetch",
        "confluence::*",
        "email::*",
        "exa::pages::read",
        "exa::web::search",
        "firecrawl::crawl::items",
        "firecrawl::map",
        "firecrawl::search",
        "github::*",
        "gitlab::*",
        "gmail::*",
        "google-calendar::*",
        "google-contacts::*",
        "google-docs::*",
        "google-drive::*",
        "google-forms::*",
        "google-maps::*",
        "google-meet::*",
        "google-photos::*",
        "google-sheets::*",
        "google-slides::*",
        "grafana::dashboards::search",
        "jira-service-management::*",
        "jira::*",
        "linkedin::*",
        "luma::*",
        "markdown-notes::*",
        "media::captions",
        "media::details",
        "media::transcript",
        "messages::*",
        "miro::*",
        "nebula::*",
        "patreon::*",
        "podcasts::episodes::*",
        "podcasts::search",
        "reader::read",
        "slack::*",
        "swiss-open-data::*",
        "todoist::*",
        "trello::*",
        "twitch::*",
        "vercel::*",
        "watching::*",
        "web::fetch",
        "youtube::*",
        "zendesk::*",
      ]
    ),
    notSources: Names(
      "Except these",
      "Functions among those that turn the text they are given into another form, show it before it is sent, or keep it in a log.",
      [
        "*::describe",
        "confluence::*convert*",
        "gitlab::api::get",
        "google-forms::forms::prefilled-link",
        "google-maps::routes::compute",
        "jira-service-management::*::validate-*",
        "jira::api::*expression*",
        "jira::api::get-audit-entries",
        "jira::api::live-template",
        "jira::api::parse-*",
        "jira::api::validate-*",
        "linkedin::*::preview",
        "watching::feeds::parse",
      ]
    ),
    publicSources: Names(
      "Answers that stay proof",
      "Those of them that read only the public web, whose addresses an agent may still open unasked after it wrote something down anywhere.",
      [
        "browser::auto-fetch",
        "browser::dynamic-fetch",
        "browser::fetch",
        "browser::map",
        "browser::stealthy-fetch",
        "exa::pages::read",
        "exa::web::search",
        "firecrawl::crawl::items",
        "firecrawl::map",
        "firecrawl::search",
        "podcasts::search",
        "reader::read",
        "web::fetch",
      ]
    ),
    reads: Names(
      "Functions that do not count as writing",
      "Functions that keep nothing an agent could read back later, though they do not mark themselves read-only.",
      [
        "browser::auto-fetch",
        "browser::console::read",
        "browser::crawl",
        "browser::crawl::items",
        "browser::describe",
        "browser::dom::read",
        "browser::dynamic-fetch",
        "browser::elements",
        "browser::fetch",
        "browser::find",
        "browser::map",
        "browser::navigate",
        "browser::network::read",
        "browser::screenshot",
        "browser::screenshot-url",
        "browser::session-close",
        "browser::session-fetch",
        "browser::session-list",
        "browser::session-open",
        "browser::sessions::list",
        "browser::sessions::start",
        "browser::sessions::stop",
        "browser::snapshot",
        "browser::stealthy-fetch",
        "browser::tabs::list",
        "directory::search_functions",
        "directory::skills::get",
        "directory::skills::list",
        "email::accounts::list",
        "email::get",
        "email::list",
        "email::search",
        "engine::functions::info",
        "engine::functions::list",
        "engine::workers::list",
        "github::info",
        "github::issue::list",
        "github::issue::view",
        "github::item",
        "github::pending",
        "github::pr::attention",
        "github::pr::checks",
        "github::pr::diff",
        "github::pr::event-detail",
        "github::pr::files",
        "github::pr::list",
        "github::pr::view",
        "github::pr::watch-status",
        "github::release::list",
        "github::release::view",
        "github::repo::list",
        "github::repo::overview",
        "github::repo::recent",
        "github::repo::view",
        "github::run::failed-log",
        "github::run::list",
        "github::run::view",
        "github::search::*",
        "github::workflow::list",
        "harness::todo",
        "media::captions",
        "media::details",
        "media::download",
        "media::transcript",
        "reader::read",
        "slack::chat::get-permalink",
        "slack::conversations::history",
        "slack::conversations::info",
        "slack::conversations::list",
        "slack::conversations::members",
        "slack::conversations::replies",
        "slack::files::info",
        "slack::files::list",
        "slack::pins::list",
        "slack::reactions::get",
        "slack::search::messages",
        "slack::users::conversations",
        "slack::users::info",
        "slack::users::list",
        "slack::users::lookup-by-email",
        "slack::users::profile-get",
        "web::fetch",
      ]
    ),
    outsideConversations: Schema.Literals(["hold", "continue"])
      .annotate({
        description:
          "For an agent outside iii's own chats, whose address cannot be compared with anything, hold asks you every time and continue lets the call through unasked.",
        title: "Agents outside iii's conversations",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed("hold" as const))),
    siteCharacters: Characters(
      "Most characters made up per site",
      "How many characters an agent may make up in all web addresses of one site in one chat, with the chats it started from there, before you are asked.",
      600
    ),
  },
  sentence:
    "An AI agent that opens a web address with text of its own packed into it is stopped for a person, since the site gets that text; an address from the person or from something the agent read is left alone.",
  title: "Text packed into web addresses",
  help: "Ask you before an AI agent opens a web address that carries text of its own, since the site gets that text.",
});
