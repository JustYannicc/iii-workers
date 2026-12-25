import { BlockMessage } from "console-blocks/blocks/block-state";
import { StatusLabel } from "console-blocks/blocks/status-label";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomValue } from "iii-effect-ui/react";
import { AlertCircle, ExternalLink } from "lucide-react";

import type { Notice } from "../../src/contracts.ts";
import { phoneAlertWarning } from "./delivery-warning.ts";
import { deviceNote, linkHost, senderName } from "./notice-words.ts";
import { standing } from "./state.ts";
import { Time } from "./time.tsx";

const NoticeRow = ({ notice }: { readonly notice: Notice }) => {
  const note = deviceNote(notice.device);
  return (
    <article className="min-w-0 border-b py-4 wrap-anywhere last:border-b-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="text-base font-semibold text-pretty">{notice.title}</h3>
        {note === undefined ? null : (
          <StatusLabel tone="warning">{note}</StatusLabel>
        )}
      </div>
      <p className="mt-2 text-sm leading-relaxed text-pretty whitespace-pre-wrap">
        {notice.body}
      </p>
      {notice.details === undefined ? null : (
        <p className="text-muted-foreground mt-2 text-sm leading-relaxed text-pretty whitespace-pre-wrap">
          {notice.details}
        </p>
      )}
      {notice.links.length === 0 ? null : (
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          {notice.links.map(({ label, link }) => (
            <li key={`${label} ${link}`}>
              <a
                className="inline-flex flex-wrap items-center gap-1.5 underline underline-offset-4"
                href={link}
                rel="noopener noreferrer"
                target="_blank"
              >
                {label}
                <span className="text-muted-foreground">{linkHost(link)}</span>
                <ExternalLink aria-hidden size={16} />
              </a>
            </li>
          ))}
        </ul>
      )}
      <p className="text-muted-foreground mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs">
        <span>From {senderName(notice.from)}</span>
        <Time label="Told" value={notice.at} />
      </p>
    </article>
  );
};

/**
 * What iii told the person and that is not over: here whole, and also when it never reached their
 * phone. It is read apart from the questions, so neither hides the other.
 */
export const Notices = () => {
  const last = Option.getOrUndefined(AsyncResult.value(useAtomValue(standing)));
  if (last === undefined) {
    return null;
  }
  const { leftOut, notices, phone } = last;
  const warning = phoneAlertWarning(phone);
  return (
    <>
      {warning === undefined ? null : (
        <BlockMessage
          className="border-destructive/30 mb-4 rounded-lg border"
          description={warning.lines.join(" ")}
          icon={<AlertCircle />}
          title={warning.title}
          tone="error"
        />
      )}
      {notices === undefined && phone.state === "read" ? (
        <BlockMessage
          className="mb-4 rounded-lg border"
          description="iii couldn’t load what it told you. It tries again within a minute."
          icon={<AlertCircle />}
          title="Notices not shown"
        />
      ) : null}
      {notices === undefined || notices.length === 0 ? null : (
        <section aria-label="Notices" className="mb-6">
          <h2 className="border-b pb-3 text-sm font-medium">
            Notices ({notices.length})
          </h2>
          {notices.map((notice) => (
            <NoticeRow key={notice.id} notice={notice} />
          ))}
          {leftOut === 0 ? null : (
            <p className="text-muted-foreground pt-3 text-xs">
              {leftOut} older {leftOut === 1 ? "one is" : "ones are"} not shown.
            </p>
          )}
        </section>
      )}
    </>
  );
};
