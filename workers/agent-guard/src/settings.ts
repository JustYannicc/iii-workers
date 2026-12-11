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
  // Any worker's settings (this one's included), raw state, adding workers.
  "configuration::*",
  "state::*",
  "compose::*",
  // Act as any connected account, or change where its tokens go.
  "connect::request",
  "connect::services::register",
  "connect::services::remove",
  "connect::accounts::remove",
  "connect::accounts::set-default",
  "connect::tokens::*",
  // Bring in an exported sign-in, or set an OAuth app's secret: whoever runs the engine does.
  "connect::accounts::import*",
  "connect::clients::set",
];

export const settings = defineSettings({
  description: "Which functions no agent session on this engine may call.",
  schema: Schema.Struct({
    deny: Schema.Array(Schema.String)
      .annotate({
        description:
          "Function ids an agent may not call, as globs: * is any run of characters; namespace/pattern for one namespace.",
      })
      .pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DENY))),
  }),
});
