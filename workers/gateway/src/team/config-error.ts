export type ManagedStartupCode = 70 | 71 | 72 | 73 | 74 | 75 | 76 | 77 | 78;

export type ManagedStartupReporter = (code: ManagedStartupCode) => void;

const startupCodes = new WeakMap<TeamConfigInvalidError, ManagedStartupCode>();

export const managedStartupCodeOf = (error: TeamConfigInvalidError) =>
  startupCodes.get(error);

/**
 * The one error a team gateway configuration fails with. Its message names a
 * setting, or a slot by its configured name (by position when that name is
 * itself invalid), and what is wrong: never a value, a path or file contents.
 */
export class TeamConfigInvalidError extends Error {
  constructor(what?: string, managedStartupCode?: ManagedStartupCode) {
    super(
      what === undefined
        ? "Invalid team gateway configuration"
        : `Invalid team gateway configuration: ${what}`
    );
    this.name = "TeamConfigInvalidError";
    if (managedStartupCode !== undefined) {
      startupCodes.set(this, managedStartupCode);
    }
  }
}
