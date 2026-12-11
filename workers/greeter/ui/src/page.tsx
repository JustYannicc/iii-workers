// The page: a name, the greeting greeter::greet gives it (kept current as settings change), and a
// button that calls greeter::welcome. Components are iii's own; state is the atoms in state.ts,
// wired straight into each control's value and onChange, with no adapter in between.
import {
  Button,
  Input,
  PageHeader,
  PageMain,
  PageShell,
  StatusPanel,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomValue } from "iii-effect-ui/react";
import { Hand } from "lucide-react";

import { BlankName } from "../../src/contracts.ts";
import { name, preview, welcomeName } from "./state.ts";

/** A failure in words: a blank name is the person's to fix, anything else is the engine's. */
const failureText = <A, E extends Error>(
  result: AsyncResult.AsyncResult<A, E>
) =>
  Option.match(AsyncResult.error(result), {
    onNone: () => "Something failed.",
    onSome: (error) =>
      error instanceof BlankName ? "Type a name to greet." : error.message,
  });

const Preview = () => {
  const result = useAtomValue(preview);
  return (
    <p aria-live="polite" className="greeter-preview">
      {AsyncResult.match(result, {
        onFailure: () => failureText(result),
        onInitial: () => "…",
        onSuccess: (success) => success.value.message,
      })}
    </p>
  );
};

export const Page = ({ onRequestClose }: PageRenderProps) => {
  const [who, setWho] = useAtom(name);
  const [welcomed, welcome] = useAtom(welcomeName);
  return (
    <PageShell>
      <PageHeader
        description="A greeting for a name, kept current as the greeting word changes"
        icon={<Hand size={16} />}
        onClose={onRequestClose}
        title="Greeter"
      />
      <PageMain>
        <form
          className="greeter-form"
          onSubmit={(event) => {
            event.preventDefault();
            welcome({ name: who });
          }}
        >
          <label className="greeter-label" htmlFor="greeter-name">
            Name
          </label>
          <Input id="greeter-name" onChange={setWho} value={who} />
          <Preview />
          <Button disabled={welcomed.waiting} type="submit">
            Welcome
          </Button>
        </form>
        {AsyncResult.match(welcomed, {
          onFailure: () => (
            <StatusPanel
              detail={failureText(welcomed)}
              headline="Not welcomed"
              variant="alert"
            />
          ),
          onInitial: () => null,
          onSuccess: (success) => (
            <p className="greeter-welcome">{success.value.message}</p>
          ),
        })}
      </PageMain>
    </PageShell>
  );
};
