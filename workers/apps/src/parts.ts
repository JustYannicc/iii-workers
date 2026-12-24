// The workers that make up iii itself, each with what it is for in plain words: the page folds
// them away under "Part of iii". A worker iii ships that a person would call an app of their own
// (GitHub, Slack) is not here; one the engine runs inside itself is a part whatever its name.
export const PARTS = new Map([
  ["ade", "The screen you are looking at, with its chat and pages."],
  ["approval-gate", "Holds what needs your yes until you answer."],
  ["compose", "Installs, starts and stops the apps on this machine."],
  ["compose-ui", "Shows the installed apps and their updates."],
  ["configuration", "Keeps every app's settings."],
  ["context-manager", "Decides how much of a long chat a model is given."],
  ["control-plane", "Watches over what runs on this machine."],
  ["cron", "Starts things at the times they are set to."],
  ["database", "Lets apps keep their data in a database."],
  ["fp", "Small helpers other apps use to reshape data."],
  ["harness", "Runs the chats with agents."],
  ["http", "Answers the web addresses apps listen on."],
  ["iii-directory", "Keeps the instructions agents read about each app."],
  ["iii-engine-functions", "Tells which apps and functions there are."],
  ["iii-observability", "Records what ran, how long it took and what failed."],
  ["iii-sandbox", "Runs code apart from everything else."],
  ["iii-telemetry", "Reports how iii itself is used, where that is on."],
  ["iii-worker-manager", "Lets apps connect."],
  ["judge", "Lets apps ask a model for a quick judgment."],
  ["llm-router", "Passes questions to the right AI model."],
  ["mcp-client", "Brings in tools from outside servers."],
  ["mcp-server", "Lets agents outside iii use the apps here."],
  ["pubsub", "Passes messages between apps."],
  ["queue", "Keeps work waiting until an app takes it."],
  ["rbac-proxy", "Checks who may connect."],
  ["secrets", "Keeps keys and passwords encrypted."],
  ["session-manager", "Keeps the history of every chat."],
  ["state", "Keeps small pieces of data for other apps."],
  ["storage", "Keeps files for other apps."],
  ["ui-runtime", "Hands each app's pages to this screen."],
]);

/** A provider or judge behind one of iii's own layers, such as `provider-openai`. */
export const BEHIND_A_PART = /^(?:provider|judge)-/u;
