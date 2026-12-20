import { Button, buttonVariants } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import type * as Atom from "effect/reactivity/Atom";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { ExternalLink } from "lucide-react";
import { useId } from "react";

import { portalSite, ServiceUnavailable } from "../../src/contracts.ts";
import type { startSignIn } from "../../src/contracts.ts";
import {
  challenge,
  chooseSignIn,
  connectAws,
  dismissSignIn,
  region,
  signInName,
  startUrl,
} from "./state.ts";
import type { signInPrompt } from "./state.ts";

const Verification = ({ code, link }: typeof startSignIn.output.Type) => (
  <div aria-live="polite" className="flex flex-col items-start gap-3">
    <p>Check that AWS shows this code before you approve the sign-in.</p>
    <code className="text-2xl font-semibold tracking-wider">{code}</code>
    <a
      className={buttonVariants()}
      href={link}
      rel="noopener noreferrer"
      target="_blank"
    >
      Open AWS&apos;s page
      <ExternalLink aria-hidden data-icon="inline-end" />
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
    <p className="text-muted-foreground text-sm">
      Waiting for AWS. Your accounts will appear here when you finish.
    </p>
  </div>
);

type Prompt = NonNullable<Atom.Type<typeof signInPrompt>>;

const SignInForm = ({ renew }: { readonly renew: string | undefined }) => {
  const [url, setUrl] = useAtom(startUrl);
  const [where, setRegion] = useAtom(region);
  const [typed, setName] = useAtom(signInName);
  const [result, start] = useAtom(connectAws);
  const id = useId();
  const waiting = useAtomValue(challenge);
  if (waiting !== undefined) {
    return <Verification {...waiting} />;
  }
  const name = renew ?? typed ?? "main";
  const error = failureOf(result);
  let reason =
    error instanceof ServiceUnavailable ? error.reason : error?.message;
  if (AsyncResult.isSuccess(result) && result.value.state !== "connected") {
    reason = result.value.reason ?? "The sign-in ended. Start again.";
  }
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const input =
          where.trim() === ""
            ? { start_url: url }
            : { start_url: url, region: where };
        if (renew !== undefined) {
          start({ ...input, account: renew, again: true });
          return;
        }
        start(name.trim() === "" ? input : { ...input, account: name });
      }}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-url`}>{portalSite.name}</FieldLabel>
        <Input
          id={`${id}-url`}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          required
          placeholder={`https://${portalSite.example}/start`}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-region`}>{portalSite.region}</FieldLabel>
        <Input
          id={`${id}-region`}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="eu-west-1"
          value={where}
          onChange={(event) => {
            setRegion(event.target.value);
          }}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Sign-in name</FieldLabel>
        <Input
          id={`${id}-name`}
          autoComplete="off"
          maxLength={32}
          readOnly={renew !== undefined}
          placeholder="Leave empty for the next free name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </Field>
      {!result.waiting && reason !== undefined && (
        <FieldError>{reason}</FieldError>
      )}
      <Button
        className="self-start"
        disabled={result.waiting || url.trim() === ""}
        type="submit"
      >
        {result.waiting && "Starting…"}
        {!result.waiting &&
          (reason === undefined ? "Connect AWS" : "Try again")}
      </Button>
    </form>
  );
};

export const SignInCard = ({
  prompt,
  busy,
  retry,
}: {
  readonly prompt: Prompt;
  readonly busy: boolean;
  readonly retry: () => void;
}) => {
  const choose = useAtomSet(chooseSignIn);
  const dismiss = useAtomSet(dismissSignIn);
  const result = useAtomValue(connectAws);
  const failed =
    AsyncResult.isFailure(result) ||
    (AsyncResult.isSuccess(result) && result.value.state !== "connected");
  if (prompt.kind === "choose") {
    return (
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle>Choose an AWS sign-in</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {prompt.names.map((name) => (
            <Button
              key={name}
              variant="outline"
              disabled={busy}
              onClick={() => {
                choose(name);
              }}
            >
              {name}
            </Button>
          ))}
        </CardContent>
      </Card>
    );
  }
  const renew = prompt.kind === "renew" ? prompt.account : undefined;
  return (
    <Card className="w-full max-w-lg">
      <CardHeader>
        <CardTitle>
          {renew === undefined ? "Sign in to AWS" : `Sign in again as ${renew}`}
        </CardTitle>
        <CardDescription>
          Use your organization&apos;s IAM Identity Center access portal.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <SignInForm renew={renew} />
        {!result.waiting && failed && (
          <Button
            variant="outline"
            onClick={() => {
              dismiss(undefined);
            }}
          >
            Dismiss
          </Button>
        )}
        {!result.waiting && !failed && (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              if (renew === undefined) {
                retry();
              } else {
                choose(renew);
              }
            }}
          >
            {busy ? "Checking…" : "Check sign-in again"}
          </Button>
        )}
      </CardContent>
    </Card>
  );
};
