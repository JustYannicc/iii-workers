// Access a provider's app holds apart: a suite of its own that signs in through another suite's OAuth
// app. Google ends an app's whole sign-in after some hours once it holds a Google Cloud permission,
// and has been seen to refuse health data to a token that carries anything else, so each of the two
// has a grant and a state of its own, and neither takes Gmail down with it. A person still presses
// once: connect asks for each in turn (sign-in.ts). Which suites these are is connect's to say, never
// a worker's, since a suite named here may use the other's app.

interface Apart {
  /** What people call it, for when none of its services is registered to say so. */
  readonly name: string;
  /** The suite whose OAuth apps it signs in through. */
  readonly with: string;
  /** Why the provider is asked for it on a page of its own, in one line for the person. */
  readonly because: string;
}

const APART: ReadonlyMap<string, Apart> = new Map([
  [
    "google-cloud",
    {
      because:
        "Google may want it signed in again every day. Gmail and the rest stay on.",
      name: "Google Cloud",
      with: "google",
    },
  ],
  [
    "google-health",
    {
      because: "Google wants health data asked for alone.",
      name: "Google Health",
      with: "google",
    },
  ],
]);

/** How a suite is kept apart, if it is. */
export const apartOf = (suite: string): Apart | undefined => APART.get(suite);

/** The suite whose OAuth apps a suite signs in through: its own, but for one kept apart. */
export const appSuite = (suite: string): string =>
  APART.get(suite)?.with ?? suite;

/** Whether another suite signs in through this one's OAuth apps, or this one through another's. */
export const sharesApp = (suite: string): boolean =>
  APART.has(suite) || [...APART.values()].some((each) => each.with === suite);
