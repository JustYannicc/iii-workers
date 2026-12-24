// What an app offers: what it can be asked for, and what it announces and who reacts.
import { Badge } from "console-blocks/ui/badge";
import { Button } from "console-blocks/ui/button";
import { useState } from "react";

import type { Announced, Tool } from "../../src/shapes.ts";
import { firstSentence } from "../../src/words.ts";
import { AppLink, Entries, Entry, Part } from "./part.tsx";
import { actsOf } from "./say.ts";

/** How many tools show before the rest are asked for. */
const FIRST = 8;

export const ToolsPart = ({ tools }: { readonly tools: readonly Tool[] }) => {
  const [whole, setWhole] = useState(false);
  if (tools.length === 0) {
    return null;
  }
  const shown = whole ? tools : tools.slice(0, FIRST);
  return (
    <Part
      description="What agents and other apps can ask it for."
      title="What it can do"
    >
      <Entries>
        {shown.map((tool) => {
          const acts = actsOf(tool);
          return (
            <Entry
              aside={
                acts === undefined ? undefined : (
                  <Badge variant={tool.only_reads ? "outline" : "secondary"}>
                    {acts}
                  </Badge>
                )
              }
              id={tool.function_id}
              key={tool.function_id}
              text={firstSentence(tool.description)}
              title={tool.title}
            />
          );
        })}
      </Entries>
      {shown.length === tools.length ? null : (
        <Button
          className="mt-4"
          onClick={() => {
            setWhole(true);
          }}
          size="sm"
          variant="outline"
        >
          Show all {tools.length}
        </Button>
      )}
    </Part>
  );
};

export const EventsPart = ({
  events,
}: {
  readonly events: readonly Announced[];
}) =>
  events.length === 0 ? null : (
    <Part
      description="Other apps can react when one of these happens."
      title="What it announces"
    >
      <Entries>
        {events.map(({ description, function_id, reacting, title }) => (
          <Entry
            id={function_id}
            key={function_id}
            text={firstSentence(description)}
            title={title}
          >
            <span className="flex flex-wrap gap-x-2">
              {reacting.length === 0 ? (
                <span className="text-muted-foreground">
                  Nothing reacts to it yet.
                </span>
              ) : (
                <>
                  <span className="text-muted-foreground">Reacting:</span>
                  {reacting.map((each) => (
                    <AppLink key={each.app} to={each} />
                  ))}
                </>
              )}
            </span>
          </Entry>
        ))}
      </Entries>
    </Part>
  );
