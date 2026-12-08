// "Add an account": a button per vendor the proxy signs in to, and the sign-in itself, step by
// step (sign-in-steps.tsx). Starting moves focus to this section, then to the sign-in page's link;
// closing gives focus back to the button that opened it.
import { Button, Card, StatusPanel } from "@iii-dev/console-ui";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

import { LabTile } from "./bits.tsx";
import { bringIntoView } from "./focus.ts";
import type { Announce } from "./focus.ts";
import { providerName } from "./format.ts";
import { signInAnnouncement } from "./sign-in-flow.ts";
import type { SignInFlow } from "./sign-in-flow.ts";
import { OpenStep, WaitingStep } from "./sign-in-steps.tsx";
import { SIGN_IN_PROVIDERS } from "./types.ts";
import type { SignInProvider } from "./types.ts";
import type { SignIn } from "./use-sign-in.ts";

const FlowBody = ({
  signIn,
  onStart,
  linkRef,
  doneDetail,
}: {
  signIn: SignIn;
  onStart: (provider: SignInProvider) => void;
  linkRef: RefObject<HTMLAnchorElement | null>;
  /** What to say under "Signed in", from the list as it is now. */
  doneDetail: (provider: SignInProvider) => string;
}) => {
  const { flow } = signIn;
  switch (flow.phase) {
    case "starting": {
      return (
        <div className="gateway-ui-steps">
          <p>Starting the sign-in to {providerName(flow.provider)}…</p>
          <div className="gateway-ui-actions">
            <Button onClick={signIn.cancel} size="sm" variant="secondary">
              Cancel
            </Button>
          </div>
        </div>
      );
    }
    case "open": {
      return <OpenStep flow={flow} linkRef={linkRef} signIn={signIn} />;
    }
    case "waiting": {
      return <WaitingStep flow={flow} linkRef={linkRef} signIn={signIn} />;
    }
    case "done": {
      return (
        <StatusPanel
          action={
            <Button onClick={signIn.cancel} size="sm" variant="secondary">
              Done
            </Button>
          }
          detail={doneDetail(flow.provider)}
          headline={`Signed in to ${providerName(flow.provider)}.`}
          variant="success"
        />
      );
    }
    case "failed": {
      return (
        <StatusPanel
          action={
            <Button
              onClick={() => {
                onStart(flow.provider);
              }}
              size="sm"
              variant="secondary"
            >
              Try again
            </Button>
          }
          detail={flow.message}
          headline={`The sign-in to ${providerName(flow.provider)} didn't work.`}
          variant="alert"
        />
      );
    }
    case "idle": {
      return null;
    }
    default: {
      return flow satisfies never;
    }
  }
};

/** A started flow's state, so focus moves once when the link to the sign-in page appears. */
const linkKey = (flow: SignInFlow) =>
  flow.phase === "open" || (flow.phase === "waiting" && flow.device !== null)
    ? flow.state
    : null;

/** Focus and announcements as the flow moves: heading on start, link once ready, opener on close. */
const useFlowFocus = (
  flow: SignInFlow,
  announce: Announce,
  opener: RefObject<HTMLElement | null>
) => {
  const heading = useRef<HTMLHeadingElement | null>(null);
  const link = useRef<HTMLAnchorElement | null>(null);
  const previous = useRef<SignInFlow["phase"]>("idle");
  const ready = linkKey(flow);
  const spoken = signInAnnouncement(flow, providerName);

  useEffect(() => {
    if (flow.phase === "starting") {
      bringIntoView(heading.current);
    }
    if (
      flow.phase === "idle" &&
      previous.current !== "idle" &&
      !bringIntoView(opener.current, "center")
    ) {
      bringIntoView(heading.current);
    }
    previous.current = flow.phase;
  }, [flow.phase, opener]);

  useEffect(() => {
    if (ready !== null) {
      bringIntoView(link.current, "center");
    }
  }, [ready]);

  useEffect(() => {
    if (spoken !== null) {
      announce(spoken.text, spoken.urgency);
    }
  }, [announce, spoken?.text, spoken?.urgency]);

  return { heading, link };
};

export const AddAccount = ({
  signIn,
  onStart,
  opener,
  announce,
  doneDetail,
}: {
  signIn: SignIn;
  /** Starts a sign-in, remembering what had focus so closing can give it back. */
  onStart: (provider: SignInProvider) => void;
  opener: RefObject<HTMLElement | null>;
  announce: Announce;
  doneDetail: (provider: SignInProvider) => string;
}) => {
  const { flow } = signIn;
  const { heading, link } = useFlowFocus(flow, announce, opener);
  const active = flow.phase !== "idle";
  return (
    <section
      aria-labelledby="gateway-add-heading"
      className="gateway-ui-section"
    >
      <div className="gateway-ui-section-head">
        <h2 id="gateway-add-heading" ref={heading} tabIndex={-1}>
          Add an account
        </h2>
        <span className="gateway-ui-quiet">
          Sign in to a subscription; the proxy keeps the account
        </span>
      </div>
      <Card className="gateway-ui-add">
        <div
          aria-label="Sign in to"
          className="gateway-ui-providers"
          role="group"
        >
          {SIGN_IN_PROVIDERS.map((provider) => (
            <Button
              aria-pressed={
                active && "provider" in flow && flow.provider === provider
              }
              disabled={flow.phase === "starting"}
              key={provider}
              onClick={() => {
                onStart(provider);
              }}
              size="sm"
              variant="secondary"
            >
              <LabTile
                lab={provider}
                name={providerName(provider)}
                size="small"
              />
              {providerName(provider)}
            </Button>
          ))}
        </div>
        {active && (
          <FlowBody
            doneDetail={doneDetail}
            linkRef={link}
            onStart={onStart}
            signIn={signIn}
          />
        )}
      </Card>
    </section>
  );
};
