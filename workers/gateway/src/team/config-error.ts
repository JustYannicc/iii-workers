/**
 * The one error a team gateway configuration fails with. Its message names a
 * setting, or a slot by its configured name (by position when that name is
 * itself invalid), and what is wrong: never a value, a path or file contents.
 */
export class TeamConfigInvalidError extends Error {
  constructor(what?: string) {
    super(
      what === undefined
        ? "Invalid team gateway configuration"
        : `Invalid team gateway configuration: ${what}`
    );
    this.name = "TeamConfigInvalidError";
  }
}
