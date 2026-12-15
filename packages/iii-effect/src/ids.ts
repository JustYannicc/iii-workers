// The ids iii-effect builds from a worker's name, for the worker, its page and the checks alike.
// No Node here: a page names them too.

/** The function the configuration worker's change events reach: it re-reads the settings. */
export const configChangeId = (worker: string) => `${worker}::on-config-change`;

/** The function iii's console reads a worker's page through. */
export const uiContentId = (worker: string) => `${worker}::ui-content`;

/** The function that says what a worker needs to be connected, for the Connections overview. */
export const connectionsId = (worker: string) => `${worker}::connections`;

/** The console loads the settings form independently of any page. */
export const settingsContentId = (worker: string) =>
  `${worker}::settings-content`;
export const settingsStatusId = (worker: string) =>
  `${worker}::settings-status`;
export const settingsModelsId = (worker: string) =>
  `${worker}::settings-models`;
