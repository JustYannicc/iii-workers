// The steps of a started sign-in. Redirect flow: open the page, sign in, paste the localhost
// address the browser lands on, finish. Device flow: open the page, enter the code shown here, and
// the page checks with the proxy until it is done.
import { Button, Input } from "@iii-dev/console-ui";
import { useCopyFlash } from "@iii-dev/console-ui/hooks";
import { useAtom } from "iii-effect-ui/react";
import { Check, Copy, ExternalLink } from "lucide-react";
import type { ReactNode, Ref } from "react";

import { InlineError } from "./bits.tsx";
import { providerName } from "./format.ts";
import { AUTO_CHECKS } from "./sign-in-flow.ts";
import type { SignInFlow } from "./sign-in-flow.ts";
import { signInAddress } from "./state.ts";
import type { SignIn } from "./state.ts";

type Open = Extract<SignInFlow, { phase: "open" }>;
type Waiting = Extract<SignInFlow, { phase: "waiting" }>;

const SignInLink = ({
  url,
  linkRef,
}: {
  url: string;
  linkRef: Ref<HTMLAnchorElement>;
}) => (
  <Button asChild size="sm" variant="secondary">
    <a href={url} ref={linkRef} rel="noreferrer" target="_blank">
      <ExternalLink aria-hidden="true" size={16} />
      Open sign-in page
    </a>
  </Button>
);

const Actions = ({
  signIn,
  error,
  children,
}: {
  signIn: SignIn;
  error: string | null;
  children?: ReactNode;
}) => (
  <div className="gateway-ui-actions">
    {children}
    <Button onClick={signIn.cancel} size="sm" type="button" variant="secondary">
      Cancel
    </Button>
    {error !== null && <InlineError message={error} />}
  </div>
);

export const OpenStep = ({
  flow,
  signIn,
  linkRef,
}: {
  flow: Open;
  signIn: SignIn;
  linkRef: Ref<HTMLAnchorElement>;
}) => {
  const [address, setAddress] = useAtom(signInAddress);
  return (
    <form
      className="gateway-ui-steps"
      onSubmit={(event) => {
        event.preventDefault();
        signIn.finish();
      }}
    >
      <ol>
        <li>
          <p>
            Open the sign-in page and sign in to {providerName(flow.provider)}.
          </p>
          <SignInLink linkRef={linkRef} url={flow.url} />
        </li>
        <li>
          <p>
            After you sign in, the browser lands on a page that may not load: an
            address on <code>localhost</code> or <code>127.0.0.1</code>. That's
            expected. Copy the whole address from the address bar and paste it
            here. When this machine runs the proxy, it may finish on its own:
            this page checks every few seconds.
          </p>
          <label className="gateway-ui-field">
            <span className="gateway-ui-quiet">Address of that page</span>
            <Input
              autoComplete="off"
              disabled={flow.busy}
              onChange={setAddress}
              placeholder="http://localhost:…/callback?code=… or http://127.0.0.1:…"
              spellCheck={false}
              value={address}
            />
          </label>
        </li>
      </ol>
      <Actions error={flow.error} signIn={signIn}>
        <Button disabled={flow.busy} size="sm" type="submit" variant="primary">
          {flow.busy ? "Finishing…" : "Finish"}
        </Button>
      </Actions>
    </form>
  );
};

const DeviceCode = ({ code }: { code: string }) => {
  const { state, copy } = useCopyFlash(code);
  return (
    <div className="gateway-ui-code">
      <code aria-label={`Code ${code.split("").join(" ")}`}>{code}</code>
      <Button onClick={copy} size="sm" type="button" variant="secondary">
        {state === "copied" ? (
          <Check aria-hidden="true" size={16} />
        ) : (
          <Copy aria-hidden="true" size={16} />
        )}
        {state === "copied" ? "Copied" : "Copy code"}
      </Button>
    </div>
  );
};

const waitingText = (flow: Waiting) => {
  const name = providerName(flow.provider);
  if (flow.checks >= AUTO_CHECKS) {
    return `Still waiting for the sign-in to ${name}. Check again once you're done.`;
  }
  return flow.device === null
    ? `The proxy is finishing the sign-in to ${name}…`
    : `Waiting for you to finish signing in to ${name}. This page checks every few seconds.`;
};

export const WaitingStep = ({
  flow,
  signIn,
  linkRef,
}: {
  flow: Waiting;
  signIn: SignIn;
  linkRef: Ref<HTMLAnchorElement>;
}) => (
  <div className="gateway-ui-steps">
    {flow.device !== null && (
      <ol>
        <li>
          <p>
            Open the sign-in page and sign in to {providerName(flow.provider)}.
          </p>
          <SignInLink linkRef={linkRef} url={flow.url} />
        </li>
        <li>
          {flow.device.userCode === null ? (
            <p>Follow the page's steps; no code is needed from here.</p>
          ) : (
            <>
              <p>When it asks for a code, enter this one:</p>
              <DeviceCode code={flow.device.userCode} />
            </>
          )}
        </li>
      </ol>
    )}
    <p>{waitingText(flow)}</p>
    <Actions error={flow.error} signIn={signIn}>
      <Button
        disabled={flow.busy}
        onClick={signIn.check}
        size="sm"
        type="button"
        variant="secondary"
      >
        {flow.busy ? "Checking…" : "Check again"}
      </Button>
    </Actions>
  </div>
);
