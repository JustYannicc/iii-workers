import type { Host } from "@iii-dev/console-ui";
import { BlockMessage } from "console-blocks/blocks/block-state";
import { StatusLabel } from "console-blocks/blocks/status-label";
import {
  CircleCheck,
  Clock3,
  MessageCircleQuestion,
  ShieldCheck,
} from "lucide-react";
import { ServiceLogo } from "service-logos/react";
import { SERVICES } from "service-logos/services";

import type { Item } from "../../src/contracts.ts";
import { AnswerForm } from "./answer-form.tsx";
import { CallDetails } from "./call-details.tsx";

type ConsoleHost = Pick<Host, "chat">;

const itemName = (item: Item) => {
  switch (item.kind) {
    case "agent": {
      return "Agent question";
    }
    case "approval": {
      return "Held call";
    }
    case "external": {
      return item.outsideChat === true ? "Held call" : "In chat";
    }
    case "question": {
      return "Question";
    }
    default: {
      return "Request";
    }
  }
};

const ItemKindIcon = ({ item }: { readonly item: Item }) => {
  if (item.kind === "approval") {
    return <ShieldCheck aria-hidden size={16} />;
  }
  if (item.kind === "agent" || item.kind === "question") {
    return <MessageCircleQuestion aria-hidden size={16} />;
  }
  return <Clock3 aria-hidden size={16} />;
};

const dateText = (milliseconds: number) => {
  const date = new Date(milliseconds);
  return Number.isNaN(date.getTime())
    ? "Unknown time"
    : date.toLocaleString(undefined, {
        dateStyle: "medium",
        timeStyle: "short",
      });
};

const Time = ({
  label,
  value,
}: {
  readonly label: string;
  readonly value: number;
}) => {
  const date = new Date(value);
  const valid = !Number.isNaN(date.getTime());
  return (
    <span>
      {label}{" "}
      <time dateTime={valid ? date.toISOString() : undefined}>
        {dateText(value)}
      </time>
    </span>
  );
};

const serviceOf = (functionId: string | undefined) => {
  if (functionId === undefined) {
    return;
  }
  const [name] = functionId.split("::", 1);
  if (name === undefined) {
    return;
  }
  const found = Object.entries(SERVICES).find(([id]) => id === name);
  if (found === undefined) {
    return;
  }
  const [id, service] = found;
  return { id, title: service.title };
};

const ItemStatus = ({ item }: { readonly item: Item }) => {
  if (item.status === "expired") {
    return <StatusLabel tone="warning">Expired</StatusLabel>;
  }
  if (item.status === "answered") {
    return (
      <StatusLabel indicator={<CircleCheck aria-hidden />} tone="good">
        Answered
      </StatusLabel>
    );
  }
  return <StatusLabel tone="info">Waiting</StatusLabel>;
};

const SavedReply = ({ item }: { readonly item: Item }) => {
  if (item.status === "expired") {
    return (
      <p className="text-muted-foreground text-sm">
        The deadline passed before an answer was saved.
      </p>
    );
  }
  if (item.status === "answered") {
    return (
      <dl className="border-primary/20 mt-4 flex flex-col gap-3 border-l-2 pl-4">
        {(item.replies ?? []).map((reply, index) => {
          const prompt = item.prompts[index];
          const label =
            prompt === undefined || prompt.label.length === 0
              ? "Answer"
              : prompt.label;
          const text = [
            ...(reply.choices ?? []),
            ...(reply.text === undefined || reply.text.length === 0
              ? []
              : [reply.text]),
          ].join(" · ");
          return (
            <div className="min-w-0" key={`${item.id}-reply-${index}`}>
              <dt className="text-muted-foreground text-xs font-medium">
                {label}
              </dt>
              <dd className="mt-1 text-sm text-pretty whitespace-pre-wrap">
                {text.length === 0 ? "No answer text was saved." : text}
              </dd>
            </div>
          );
        })}
      </dl>
    );
  }
  return null;
};

const ItemContent = ({
  host,
  item,
}: {
  readonly host: ConsoleHost;
  readonly item: Item;
}) => {
  if (item.kind === "approval" || item.kind === "external") {
    return <CallDetails host={host} item={item} />;
  }
  if (item.status === "open") {
    return <AnswerForm item={item} />;
  }
  return <SavedReply item={item} />;
};

const ItemRow = ({
  host,
  item,
}: {
  readonly host: ConsoleHost;
  readonly item: Item;
}) => {
  const service = serviceOf(item.functionId);
  return (
    <article className="min-w-0 border-b py-5 wrap-anywhere last:border-b-0">
      <div className="flex min-w-0 flex-col gap-3 @md:flex-row @md:items-start @md:justify-between">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs font-medium">
              <ItemKindIcon item={item} />
              {itemName(item)}
            </span>
            <ItemStatus item={item} />
          </div>
          <h3 className="text-base font-semibold text-pretty">{item.title}</h3>
        </div>
        {service === undefined ? null : (
          <div className="text-muted-foreground inline-flex shrink-0 items-center gap-2 text-xs">
            <ServiceLogo decorative service={service.id} size={24} />
            {service.title}
          </div>
        )}
      </div>

      <p className="mt-3 text-sm leading-relaxed text-pretty whitespace-pre-wrap">
        {item.body}
      </p>
      <dl className="text-muted-foreground mt-3 flex flex-wrap gap-x-5 gap-y-2 text-xs">
        <div className="flex min-w-0 flex-wrap gap-1">
          <dt>Asked by</dt>
          <dd className="text-foreground font-medium">{item.asker}</dd>
        </div>
        <div>
          <Time label="Asked" value={item.raisedAt} />
        </div>
        {item.expiresAt === undefined ? null : (
          <div>
            <Time label="Deadline" value={item.expiresAt} />
          </div>
        )}
      </dl>

      <ItemContent host={host} item={item} />
    </article>
  );
};

export const ItemList = ({
  empty,
  emptyTitle,
  host,
  items,
}: {
  readonly empty: string;
  readonly emptyTitle: string;
  readonly host: ConsoleHost;
  readonly items: readonly Item[];
}) =>
  items.length > 0 ? (
    <div className="flex flex-col">
      {items.map((item) => (
        <ItemRow host={host} item={item} key={item.id} />
      ))}
    </div>
  ) : (
    <BlockMessage
      description={empty}
      icon={<CircleCheck />}
      title={emptyTitle}
    />
  );
