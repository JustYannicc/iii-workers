// The page: a name, the greeting greeter::greet gives it (kept current as settings change), and
// a form in a sheet that calls greeter::welcome. The console draws the frame (PageShell, its
// header with split and close); inside it, Dashboard Blocks from console-blocks, drawn inside
// `Blocks`, the only place the kit's rules reach. State is the atoms in state.ts, wired straight
// into each control's value and change, with no adapter in between.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { BlockMessage } from "console-blocks/blocks/block-state";
import { FormSection, FormSheet } from "console-blocks/blocks/forms";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { failureOf } from "iii-effect-ui";
import {
  LastUpdate,
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomValue,
} from "iii-effect-ui/react";
import { CircleAlert, Hand } from "lucide-react";

import { BlankName } from "../../src/contracts.ts";
import { name, preview, welcomeName, welcoming } from "./state.ts";

/** A failure in words: a blank name is the person's to fix, anything else is the engine's. */
const failureText = (error: Error | undefined) => {
  if (error === undefined) {
    return "Something failed.";
  }
  return error instanceof BlankName ? "Type a name to greet." : error.message;
};

/** What greeter::greet says for the name so far, or why it says nothing. */
const Preview = () => {
  const result = useAtomValue(preview);
  const last = AsyncResult.value(result);
  let text = "…";
  if (Option.isSome(last)) {
    text = last.value.message;
  } else if (AsyncResult.isFailure(result)) {
    text = failureText(failureOf(result));
  }
  return (
    <p aria-live="polite" className="text-lg text-pretty">
      {text}
    </p>
  );
};

/** Says when the greeting is from an earlier visit. */
const Age = () => (
  <LastUpdate
    onRetry={useAtomRefresh(preview)}
    result={useAtomValue(preview)}
  />
);

/** What greeter::welcome said, once it was asked; a blank name is the field's error instead. */
const Welcomed = ({
  result,
}: {
  readonly result: AsyncResult.AsyncResult<{ readonly message: string }, Error>;
}) => {
  const error = AsyncResult.isFailure(result) ? failureOf(result) : undefined;
  return (
    <>
      {/* Always there, so a screen reader announces the answer when it arrives. */}
      <p aria-live="polite" className="text-sm">
        {AsyncResult.isSuccess(result) ? result.value.message : ""}
      </p>
      {error === undefined || error instanceof BlankName ? null : (
        <BlockMessage
          description={failureText(error)}
          icon={<CircleAlert />}
          title="Not welcomed"
          tone="error"
        />
      )}
    </>
  );
};

/** greeter::welcome in a form in a sheet: the name again, to change or confirm, and its answer. */
const WelcomeSheet = () => {
  const [open, setOpen] = useAtom(welcoming);
  const [who, setWho] = useAtom(name);
  const [welcomed, welcome] = useAtom(welcomeName);
  // Said once a blank name was sent, until a name is typed.
  const blank =
    who.trim() === "" &&
    AsyncResult.isFailure(welcomed) &&
    failureOf(welcomed) instanceof BlankName;
  return (
    <FormSheet
      description="greeter::welcome greets them through greeter::greet."
      footer={
        <>
          <Button disabled={welcomed.waiting} type="submit">
            Welcome
          </Button>
          <Button
            onClick={() => {
              setOpen(false);
            }}
            type="button"
            variant="outline"
          >
            Close
          </Button>
        </>
      }
      onOpenChange={setOpen}
      onSubmit={(event) => {
        event.preventDefault();
        welcome({ name: who });
      }}
      open={open}
      title="Welcome someone"
    >
      <div className="flex flex-col gap-4">
        <Field data-invalid={blank}>
          <FieldLabel htmlFor="greeter-welcome-name">Name</FieldLabel>
          <Input
            aria-invalid={blank}
            autoComplete="off"
            id="greeter-welcome-name"
            onChange={(event) => {
              setWho(event.target.value);
            }}
            value={who}
          />
          {blank ? <FieldError>Type a name to welcome.</FieldError> : null}
        </Field>
        <Welcomed result={welcomed} />
      </div>
    </FormSheet>
  );
};

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const [who, setWho] = useAtom(name);
  const [, setWelcoming] = useAtom(welcoming);
  const [, welcome] = useAtom(welcomeName);
  return (
    <PageShell>
      <PageHeader
        description="A greeting for a name, kept current as the greeting word changes"
        icon={<Hand size={16} />}
        onClose={onRequestClose}
        title="Greeter"
      />
      <PageMain>
        <PageScroll label="Greeter">
          <Age />
          <Blocks>
            <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
              <Card>
                <CardHeader>
                  <CardTitle>Greet someone</CardTitle>
                  <CardDescription>
                    The greeting word is a setting of the greeter worker.
                  </CardDescription>
                </CardHeader>
                <CardContent className="flex flex-col gap-4">
                  <FormSection
                    description="Who the greeting is for."
                    title="Name"
                  >
                    <Field>
                      <FieldLabel className="sr-only" htmlFor="greeter-name">
                        Name
                      </FieldLabel>
                      <Input
                        autoComplete="off"
                        id="greeter-name"
                        onChange={(event) => {
                          setWho(event.target.value);
                        }}
                        value={who}
                      />
                      <FieldDescription>
                        The greeting follows as you type.
                      </FieldDescription>
                    </Field>
                  </FormSection>
                  <FormSection
                    description="What greeter::greet says for it."
                    title="Greeting"
                  >
                    <Preview />
                  </FormSection>
                </CardContent>
                <CardFooter className="flex justify-end">
                  <Button
                    onClick={() => {
                      // A fresh sheet: the last answer was for the name as it was then.
                      welcome(Atom.Reset);
                      setWelcoming(true);
                    }}
                    variant="outline"
                  >
                    Welcome…
                  </Button>
                </CardFooter>
              </Card>
              <WelcomeSheet />
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
    </PageShell>
  );
};
