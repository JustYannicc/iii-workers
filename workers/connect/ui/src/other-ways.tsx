// A single disclosure for the other ways to connect. Each separate sign-in keeps its own
// account controls. Say which ones work or need attention even while they are tucked away.
import { Button } from "console-blocks/ui/button";
import { useContext, useId, useState } from "react";
import type { ReactNode } from "react";

import { done, needsAttention, QUIET } from "./look.ts";
import type { SuiteRow } from "./suites.ts";
import { WantedContext } from "./wanted.ts";

export const OtherWays = ({
  suite,
  renderWay,
  children,
}: {
  suite: SuiteRow;
  renderWay: (way: SuiteRow) => ReactNode;
  children: ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ways = suite.otherWays ?? [];
  const wanted = useContext(WantedContext);
  if (!open && ways.some((way) => way.id === wanted)) {
    setOpen(true);
  }
  return (
    <div className="flex flex-col gap-2 pb-4 @md:pl-13">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          aria-controls={id}
          aria-expanded={open}
          aria-label={`Other ways to connect ${suite.name}`}
          onClick={() => {
            setOpen(!open);
          }}
          size="sm"
          variant="link"
        >
          Other ways
        </Button>
        {!open &&
          ways
            .filter((way) => done(way) || needsAttention(way))
            .map((way) => (
              <span className={QUIET} key={way.id}>
                {way.name}{" "}
                {needsAttention(way) ? "needs attention" : "is connected"}
              </span>
            ))}
      </div>
      <div hidden={!open} id={id}>
        {open && (
          <>
            <div className="flex flex-wrap items-center gap-2">{children}</div>
            {ways.length > 0 && (
              <ul className="flex flex-col divide-y border-t">
                {ways.map(renderWay)}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
};
