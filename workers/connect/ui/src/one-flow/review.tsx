// Where a sign-in goes, said beside the button that starts it: the provider's address and the app,
// how many pages it shows, what moved, and the address an app has to allow. Connect answers it for
// exactly what is asked, so what the person read is what they start.
import { CopyButton } from "console-blocks/copy-button";
import { useAtomValue } from "iii-effect-ui/react";

import { pagesOf } from "../choices.ts";
import { signInReview } from "../state.ts";
import type {
  AccountRow,
  Action,
  ProviderReview,
  SignInInput,
  SuiteRow,
} from "../suites.ts";
import { redirectPlace } from "./app-form.tsx";
import type { App } from "./service.ts";

export interface Reviewed {
  readonly input: SignInInput | undefined;
  /** Undefined until connect has answered, and where it cannot say. */
  readonly review: ProviderReview | undefined;
}

/** What connect says of the sign-in now; nothing for one that cannot be sent yet. */
export const useReview = (
  suite: SuiteRow,
  input: SignInInput | undefined
): Reviewed => {
  const asked = suite.providerTab === true ? input : undefined;
  const review = useAtomValue(
    signInReview(asked === undefined ? "" : JSON.stringify(asked))
  );
  return { input: asked, review };
};

/** The sign-in with what the person read of it, only where that was about this very sign-in. */
export const asReviewed = (
  action: Action,
  { input, review }: Reviewed
): Action =>
  review !== undefined && JSON.stringify(input) === JSON.stringify(action.input)
    ? { ...action, first: review }
    : action;

/** The address the app has to allow, unless it has an account, as far as iii knows at that address. */
const toAllow = (
  app: App | undefined,
  review: ProviderReview | undefined
): string | undefined => {
  if (review?.registration === null) {
    return;
  }
  const callback = review?.callback ?? app?.redirect;
  return app?.knowsRedirect === true && app.redirect === callback
    ? undefined
    : callback;
};

/** The address `ReviewLines` says the app has to allow, when it says one. */
export const addressSaid = (
  app: App | undefined,
  { input, review }: Reviewed
): string | undefined =>
  input === undefined ? undefined : toAllow(app, review);

const hostOf = (address: string): string => URL.parse(address)?.host ?? address;

export const ReviewLines = ({
  app,
  reviewed,
  row,
  saidBeside,
  suite,
}: {
  /** The app it goes through, when that is known here. */
  readonly app: App | undefined;
  readonly reviewed: Reviewed;
  /** The account it is for; none for a new one. */
  readonly row: AccountRow | undefined;
  /** The address that what stands beside this says already: only another one is said here. */
  readonly saidBeside?: string | undefined;
  readonly suite: SuiteRow;
}) => {
  const { input, review } = reviewed;
  if (input === undefined) {
    return null;
  }
  const pages = pagesOf(suite, input, row);
  const callback = addressSaid(app, reviewed);
  // One kept apart signs in through another service's app, whose own row says where it goes.
  const place =
    suite.apart === true
      ? undefined
      : redirectPlace(suite.name, (suite.needsApp ?? suite.newApp)?.from);
  return (
    <div className="text-muted-foreground flex flex-col gap-1 text-pretty [overflow-wrap:anywhere]">
      {review !== undefined && (
        <p>
          You sign in at {hostOf(review.address)}
          {review.registration !== null && ` with ${review.client}`}.
        </p>
      )}
      {pages.count > 1 && (
        <p>
          {suite.name} shows {pages.count} pages, one after the other. Allow
          each one.
        </p>
      )}
      {pages.apart.map(({ because, ended, name, suite: apart }) =>
        // What belongs to the account says so on its own line of the list.
        ended === undefined ? (
          <p key={apart}>
            {name} gets its own page. {because}
          </p>
        ) : null
      )}
      {review?.moves.map(({ name, from, to }) => (
        <p key={`${name} ${from}`}>
          {name} moved from {from} to {to}.
        </p>
      ))}
      {callback !== undefined && callback !== saidBeside && (
        <>
          <div className="flex items-center gap-2">
            <p className="min-w-0 flex-1">
              The app must allow this redirect address:{" "}
              <code className="font-mono text-xs select-all">{callback}</code>
            </p>
            <CopyButton label="Copy the redirect address" value={callback} />
          </div>
          {place !== undefined && <p>{place}</p>}
        </>
      )}
    </div>
  );
};
