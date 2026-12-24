// What starts an app: its schedules with the next time, other apps' events, web addresses, queues.
import { Badge } from "console-blocks/ui/badge";
import { useEffect, useState } from "react";

import type { ScheduleStart, Starts } from "../../src/shapes.ts";
import { AppLink, Entries, Entry, Part } from "./part.tsx";
import { timeOf } from "./say.ts";

/** The longest a browser's timer waits; a later time is far enough not to need one. */
const LONGEST = 2 ** 31 - 1;

/** The next time a schedule runs, until that time has come. */
const Next = ({ at }: { readonly at: number }) => {
  const [past, setPast] = useState(() => at <= Date.now());
  useEffect(() => {
    const timer = setTimeout(
      () => {
        setPast(at <= Date.now());
      },
      Math.min(Math.max(at - Date.now(), 0), LONGEST)
    );
    return () => {
      clearTimeout(timer);
    };
  }, [at]);
  return past ? null : (
    <span className="text-muted-foreground">Next: {timeOf(at)}</span>
  );
};

const ScheduleEntry = ({ start }: { readonly start: ScheduleStart }) => (
  <Entry
    aside={
      start.paused === true ? (
        <Badge variant="secondary">Paused</Badge>
      ) : undefined
    }
    id={start.function_id}
    text={
      start.name === undefined ? start.what : `${start.name}: ${start.what}`
    }
    title={start.when}
  >
    {start.next_at === undefined ? null : (
      <Next at={start.next_at} key={start.next_at} />
    )}
  </Entry>
);

export const StartsPart = ({ starts }: { readonly starts: Starts }) => {
  const { events, queues, schedules, web_addresses } = starts;
  if (
    events.length + queues.length + schedules.length + web_addresses.length ===
    0
  ) {
    return null;
  }
  return (
    <Part title="What starts it">
      <Entries>
        {schedules.map((start, at) => (
          <ScheduleEntry
            key={`${start.function_id} ${start.when} ${at.toString()}`}
            start={start}
          />
        ))}
        {events.map(({ event, from, function_id, title, what }) => (
          <Entry
            aside={
              <span className="text-muted-foreground">
                from <AppLink to={from} />
              </span>
            }
            id={function_id}
            key={`${event} ${function_id}`}
            text={what}
            title={title}
          />
        ))}
        {web_addresses.map(({ function_id, method, path, what }) => (
          <Entry
            aside={<Badge variant="outline">Web address</Badge>}
            id={function_id}
            key={`${method} ${path}`}
            text={what}
            title={`${method} ${path}`}
          />
        ))}
        {queues.map(({ function_id, topic, what }) => (
          <Entry
            id={function_id}
            key={`${topic} ${function_id}`}
            text={what}
            title={`Work waiting in ${topic}`}
          />
        ))}
      </Entries>
    </Part>
  );
};
