// Where a sign-in through a provider's page was started: it decides which tab may finish it, where
// that tab goes afterwards, and who else hears how it ended.
import { Context } from "effect";

export interface Origin {
  /** The listed console it was started in. */
  readonly console?: string;
  /** Started in iii's browser, for this suite and account, in this tab once the browser said which. */
  readonly here?: {
    readonly account: string;
    readonly suite: string;
    readonly tab?: string;
  };
  /** The id of the link it was started from, which whoever asked for the link follows. */
  readonly link?: string;
}

/** Where the sign-in being started now comes from; nothing known unless the caller says so. */
export const StartedFrom = Context.Reference<Origin>("connect/StartedFrom", {
  defaultValue: () => ({}),
});
