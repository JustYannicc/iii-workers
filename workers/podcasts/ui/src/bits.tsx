// Small parts more than one view draws: a podcast's picture, a failure's line, and the form for an
// address, which a private podcast's owner pastes their key into.
import { Avatar, AvatarFallback, AvatarImage } from "console-blocks/ui/avatar";
import { Button } from "console-blocks/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtom } from "iii-effect-ui/react";
import { Podcast } from "lucide-react";
import { useId, useState } from "react";

import { typed } from "./state.ts";
import { failureWords } from "./words.ts";

/** A podcast's own picture, or a plain one: a private podcast's is not known to the page. */
export const Picture = ({ image }: { readonly image?: string | undefined }) => (
  <Avatar className="size-10 rounded-md after:rounded-md">
    {image === undefined ? null : (
      <AvatarImage
        alt=""
        className="rounded-md"
        referrerPolicy="no-referrer"
        src={image}
      />
    )}
    <AvatarFallback className="rounded-md">
      <Podcast aria-hidden className="size-5" />
    </AvatarFallback>
  </Avatar>
);

/** What went wrong, read out when it appears. */
export const Problem = ({ words }: { readonly words: string }) => (
  <p className="text-destructive text-sm text-pretty" role="alert">
    {words}
  </p>
);

/** How long a podcast says what a check found; the list is read again each minute. */
const SAID_FOR_MS = 60_000;

/** What the last thing asked of a podcast came to. */
export const ChangeNote = ({
  now,
  result,
}: {
  readonly now: Date;
  readonly result: AsyncResult.AsyncResult<string, { readonly _tag: string }>;
}) => {
  if (AsyncResult.isFailure(result) && !result.waiting) {
    return <Problem words={failureWords(failureOf(result))} />;
  }
  const recent =
    AsyncResult.isSuccess(result) &&
    now.getTime() - result.timestamp < SAID_FOR_MS;
  const words = recent ? result.value : "";
  return (
    <output className="text-sm empty:sr-only">
      {result.waiting ? "One moment…" : words}
    </output>
  );
};

/** Reads again what could not be read. */
export const TryAgain = ({
  busy,
  onPress,
}: {
  readonly busy: boolean;
  readonly onPress: () => void;
}) => (
  <Button
    className="self-start"
    disabled={busy}
    onClick={onPress}
    size="sm"
    type="button"
    variant="outline"
  >
    Try again
  </Button>
);

/** The user name and password some feeds ask for. */
const SignIn = ({ busy }: { readonly busy: boolean }) => {
  const id = useId();
  const [given, setGiven] = useAtom(typed);
  return (
    <>
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>User name</FieldLabel>
        <Input
          autoCapitalize="none"
          autoComplete="off"
          disabled={busy}
          id={`${id}-name`}
          onChange={(event) => {
            setGiven({ ...given, username: event.target.value });
          }}
          spellCheck={false}
          value={given.username}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor={`${id}-password`}>Password</FieldLabel>
        <Input
          autoComplete="off"
          disabled={busy}
          id={`${id}-password`}
          onChange={(event) => {
            setGiven({ ...given, password: event.target.value });
          }}
          type="password"
          value={given.password}
        />
      </Field>
    </>
  );
};

/** The person saying that something is no secret; until they do, it is kept as one. */
export const OpenToAll = ({
  about,
  busy,
  checked,
  label,
  onChange,
}: {
  readonly about: string;
  readonly busy: boolean;
  readonly checked: boolean;
  readonly label: string;
  readonly onChange: (checked: boolean) => void;
}) => {
  const id = useId();
  return (
    <div className="flex items-start gap-2.5 text-sm">
      <input
        aria-describedby={`${id}-about`}
        checked={checked}
        className="accent-primary mt-0.5 size-4 shrink-0"
        disabled={busy}
        id={id}
        onChange={(event) => {
          onChange(event.target.checked);
        }}
        type="checkbox"
      />
      <div className="flex min-w-0 flex-col gap-0.5">
        <label htmlFor={id}>{label}</label>
        <span className="text-muted-foreground text-pretty" id={`${id}-about`}>
          {about}
        </span>
      </div>
    </div>
  );
};

/** The address of a feed, hidden as it is typed, and the sign-in when the person opens it. */
export const AddressFields = ({
  busy,
  mayOpen,
  problem,
}: {
  readonly busy: boolean;
  /** Whether it can be a free podcast's: a private one stays private when it moves. */
  readonly mayOpen: boolean;
  readonly problem: string | undefined;
}) => {
  const id = useId();
  const [given, setGiven] = useAtom(typed);
  const [shown, setShown] = useState(false);
  const { signsIn } = given;
  const failed = problem !== undefined;
  return (
    <div className="flex flex-col gap-4">
      <Field data-invalid={failed}>
        <FieldLabel htmlFor={id}>Address</FieldLabel>
        <div className="flex gap-2">
          <Input
            aria-describedby={`${id}-help${failed ? ` ${id}-problem` : ""}`}
            aria-invalid={failed}
            autoCapitalize="none"
            autoComplete="off"
            disabled={busy}
            id={id}
            onChange={(event) => {
              setGiven({ ...given, address: event.target.value });
            }}
            spellCheck={false}
            type={shown ? "text" : "password"}
            value={given.address}
          />
          <Button
            aria-label={shown ? "Hide address" : "Show address"}
            onClick={() => {
              setShown(!shown);
            }}
            type="button"
            variant="outline"
          >
            {shown ? "Hide" : "Show"}
          </Button>
        </div>
        <FieldDescription id={`${id}-help`}>
          A private address is kept in iii&apos;s secrets and never shown again.
        </FieldDescription>
        {failed ? (
          <FieldError id={`${id}-problem`}>{problem}</FieldError>
        ) : null}
      </Field>
      {/* A feed with a sign-in is always private. */}
      {signsIn || !mayOpen ? null : (
        <OpenToAll
          about="Leave this off and the address and the links inside the feed stay hidden."
          busy={busy}
          checked={given.open}
          label="Anyone can open this address (a free podcast)"
          onChange={(open) => {
            setGiven({ ...given, open });
          }}
        />
      )}
      <Button
        aria-expanded={signsIn}
        className="self-start"
        disabled={busy}
        onClick={() => {
          // What is not shown any more is not sent either.
          setGiven({
            ...given,
            open: false,
            password: "",
            signsIn: !signsIn,
            username: "",
          });
        }}
        size="sm"
        type="button"
        variant="outline"
      >
        This feed asks for a sign-in
      </Button>
      {signsIn ? <SignIn busy={busy} /> : null}
    </div>
  );
};
