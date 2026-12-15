// What agents may not call. A person changes the list in iii while the worker runs; the next
// call an agent makes is checked against it.
import { Effect, Schema } from "effect";
import { defineSettings } from "iii-effect";

/**
 * The functions an agent on a stock iii engine can use to reach secrets, a shell on the host, the
 * host's files or the engine itself, by another worker's hand. Each line is why.
 */
export const DEFAULT_DENY: readonly string[] = [
  // Read, grant, write or delete a stored secret: access checks no caller.
  "secrets::*",
  // The secrets worker's 1Password backend: get answers a secret's value. It answers only the
  // secrets worker anyway; an agent is not even asked.
  "onepassword::secrets::*",
  // The ide worker: commands and files on the host.
  "shell::*",
  "coder::*",
  // file:// pages, pages on the host's own addresses, any script in a page.
  "browser::*",
  // A pipe runs its steps with fp's own authority.
  "fp::*",
  // Read any file on the host by path.
  "document::*",
  "pdf::*",
  // Start a session with any list of functions it likes.
  "harness::send",
  "harness::compact",
  // Run a function later as the harness's delivery, which skips this hook.
  "harness::observe",
  // Run a function from a queue or a durable publish, outside the harness.
  "engine::queue::*",
  "iii::durable::*",
  "iii::queue::*",
  // A sandbox, its files and its commands.
  "sandbox::*",
  // A bucket can be pointed at a path on the host.
  "storage::*",
  // Register a provider whose key is any secret://NAME the router may read, then resolve it.
  "router::provider::*",
  "router::models::reconcile",
  "provider::*",
  // The console's worker: edits a worker's run script and adds it through Compose.
  "ade::*",
  // Install registry workers through Compose.
  "directory::kits::*",
  "directory::download-kit",
  // Plant instructions later sessions read.
  "directory::agents::*",
  "directory::system-prompts::*",
  "session::append*",
  "session::store::*",
  "session::update-message",
  // Call payloads, as recorded.
  "engine::traces::*",
  "engine::logs::*",
  // Write a log record of any worker's, such as a wide event that `events` stores as real.
  "engine::log::*",
  // Any worker's settings (this one's included), raw state, adding workers.
  "configuration::*",
  "state::*",
  "compose::*",
  // A worker's private state scopes (state::claim-namespace): the accessors check no caller.
  "*::state::*",
  // Events (`<worker>::on-<thing>`): only their worker raises one, and an agent raising it would
  // hand every subscriber a change that never happened. Private already; this holds if one is not.
  "*::on-*",
  // The poll behind a polled event: each call is a request to the service, on its limits; and
  // what clears its records (`::poll::reset`), which drops what was due.
  "*::poll",
  "*::poll::*",
  // A worker's durable-workflow sweep (iii-effect-workflow): it fires due clocks and replays
  // stopped runs on the cron tick. Only the tick and the worker's own clocks call it.
  "*::workflow::sweep",
  // Act as any connected account, or change where its tokens go.
  "connect::request",
  "connect::services::register",
  "connect::services::remove",
  // The pages a browser opens: called as functions, a caller sets every header itself.
  "connect::pages::*",
  "connect::web-sessions::*",
  // An account's token or key, to the worker a person allowed it to: never through an agent.
  "auth::get_token",
  // The device an Amazon sign-in registered as: with an Audible download's voucher it opens that
  // book, so it is credential material, for the service's own worker alone.
  "connect::accounts::device",
  "connect::accounts::remove",
  "connect::accounts::rename",
  "connect::accounts::set-default",
  "connect::tokens::*",
  // Link a key: connect sends it to the service at a site the caller may name. A person does it on
  // the Accounts page, never an agent.
  "connect::accounts::link",
  // The key itself passes through it, on its way from the page to the secret store.
  "connect::accounts::link-new-key",
  // The MCP door's clients: a bearer is made, and the digests that let one in are listed.
  "connect::mcp-clients::*",
  // A sign-in link may name a site of the caller's choosing; a person starts a sign-in on the page.
  "connect::accounts::sign-in",
  // Labels and the scheduled check of every account change what a person sees and when connect
  // asks the services: the person's page and connect's own cron, not an agent.
  "connect::accounts::label",
  "connect::accounts::check-all",
  // A person's secrets a service's requests carry: given and forgotten on the Accounts page.
  "connect::inputs::*",
  // Bring in an exported sign-in, or set an OAuth app's secret: whoever runs the engine does.
  "connect::accounts::import*",
  "connect::clients::set",
  // A person's decisions in approval-gate: allowing a held call (which issues the receipt a
  // spending function runs on), "approve always" grants, modes, allow-lists, and taking a receipt.
  // approval-gate's own hook refuses these to agents too; this does not rest on it alone.
  "approval::*",
  // web's page reader: only web, after its own address guard, hands it links; the door passes any
  // other caller back unread, and this keeps agents off it. Agents read links through web::fetch.
  "reader::web::fetch",
  // A messages backend's functions: every rule a write passes (what it shows, the person's allow,
  // the pace) is the messages hub's, so an agent goes through messages::* and never a backend.
  // A backend's own functions of another kind (Beeper's reminders) stay open to approval.
  "messages-*::accounts::list",
  "messages-*::attachments::*",
  "messages-*::calls::*",
  "messages-*::chats::*",
  "messages-*::delete",
  "messages-*::edit",
  "messages-*::events::*",
  "messages-*::forward",
  "messages-*::get",
  "messages-*::list",
  "messages-*::locations::*",
  "messages-*::people::*",
  "messages-*::pin",
  "messages-*::polls::*",
  "messages-*::profile::*",
  "messages-*::react",
  "messages-*::report",
  "messages-*::search",
  "messages-*::send",
  "messages-*::stories::*",
  "messages-*::typing",
  // A backend's sign-in steps, which connect drives for a network its bridge keeps: a step's
  // input can hold a phone number or a code, so only connect calls them.
  "messages-*::sign-in::*",
  // How a backend hands the hub what its network sent: only backends call it.
  "messages::backends::deliver",
  // A feed token opens a person's books: it is minted for that person, shown to them once.
  "audiobook-feed::feeds::mint",
  // A Workspace user's backup verification codes: each signs the user in once, in place of a
  // second step. An administrator hands them to a user who is locked out; an agent never sees them.
  "google-admin::verification-codes::list",
  // A calendar's secret iCal address: anyone holding it reads every event without signing in. The
  // person adds it to another app themselves.
  "google-calendar::calendars::secret-address",
  "audiobook-feed::feeds::revoke",
  // Writes no approval of one call bounds (onBehalf "administers"): arbitrary code with an
  // account's rights, a whole system's setup, who else may use it. Never through an agent,
  // whatever a person allowed; each refuses every call for now.
  "aws::script::run",
  "home::backups::restore",
  "home::users::manage",
  // Act on a website as any signed-in account, sign accounts in or forget them: agents use a
  // service worker's own functions, never the session behind them.
  "web-sessions::*",
  // A home backend's own operations: `act` runs any action, a lock's included, and only the home
  // layer judges a call before it. Agents call `home::…`.
  "*::home::*",
  // Deletes a model account's sign-in.
  "gateway::accounts::remove",
  // Changes whether a model account serves requests.
  "gateway::accounts::set-enabled",
  // The Models page runs the sign-in flow with a person.
  "gateway::sign-in::*",
  // Only the gateway's triggers recalculate and save balancing shares.
  "gateway::balance::run",
  "gateway::capacity::sample",
  // Only the gateway's sync jobs update retained usage history.
  "gateway::history::sync",
  // The front door records its own turns.
  "gateway::turn",
  // The console fetches its page assets through this function.
  "gateway::ui-content",
  // The configuration worker tells the gateway when its settings change.
  "gateway::on-config-change",
  // The Home Assistant backend's own functions, its settings' reload included.
  "home-assistant::*",
  // iii's tailscale worker: every function that changes something. It drives the node of the
  // machine it runs on (taking it off the tailnet, signing it out, shields-up, publishing a port to
  // the internet with Funnel, removing the engine's own routes, restarting the client) and, through
  // the admin API, the whole tailnet (devices, keys, the access policy, DNS, users, settings). Its
  // reads stay open (an agent sees what the person sees), except api::get, which reaches any
  // endpoint of the admin API and withholds credentials by pattern. `*::set` catches only writes.
  "tailscale::*::set",
  "tailscale::connect",
  "tailscale::disconnect",
  "tailscale::login",
  "tailscale::logout",
  "tailscale::update",
  "tailscale::bugreport",
  "tailscale::accounts::switch",
  "tailscale::share",
  "tailscale::share::stop",
  "tailscale::serve::add",
  "tailscale::serve::remove",
  "tailscale::serve::reset",
  "tailscale::file::send",
  "tailscale::file::receive",
  "tailscale::cert",
  "tailscale::drive::share",
  "tailscale::drive::unshare",
  "tailscale::devices::authorize",
  "tailscale::devices::delete",
  "tailscale::devices::expire",
  "tailscale::devices::rename",
  "tailscale::keys::create",
  "tailscale::keys::delete",
  "tailscale::policy::rollback",
  "tailscale::users::approve",
  "tailscale::users::suspend",
  "tailscale::users::restore",
  "tailscale::users::delete",
  "tailscale::api::call",
  "tailscale::api::get",
  "tailscale::egress::use",
  "tailscale::egress::routes::remove",
  "tailscale::on-config-change",
  "tailscale::ui-content",
  "tailscale::egress::on-changed",
];

/**
 * The functions an agent may call only when they are marked read-only where they come from: an
 * MCP server's tools through mcp-client, whose server marks each one or not (`readOnlyHint`).
 * A server's tools change without anyone here naming them, so they are judged by the mark.
 */
export const DEFAULT_READ_ONLY_ONLY: readonly string[] = ["mcp::*"];

export const settings = defineSettings({
  description: "Which functions no agent session on this engine may call.",
  schema: Schema.Struct({
    deny: Schema.Array(Schema.String)
      .annotate({
        description:
          "Function ids an agent may not call, as globs: * is any run of characters; namespace/pattern for one namespace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DENY))),
    readOnlyOnly: Schema.Array(Schema.String)
      .annotate({
        description:
          "Function ids, as globs like deny's, an agent may call only when the function is marked read-only: an MCP tool whose server marks it readOnlyHint, or one of mcp-client's own reads (resources, instructions). Unmarked, or a mark that cannot be read, is denied. deny is checked first.",
      })
      .pipe(
        Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_READ_ONLY_ONLY))
      ),
  }),
});
