// web-sessions standing in, as it behaves for a service worker (workers/web-sessions, Writes): a
// read runs, a write with no approval stops at its preview with the preview's digest, and a write
// with one goes on only while its digest matches. As web-sessions makes it, the digest binds what
// the page shows to the site, the account, every step of the run and the words of the write, so a
// return with other steps or other words than its preview is NotAsAgreed. What Audible's pages
// show is the test's to set.
import { createHash } from "node:crypto";

import { Effect } from "effect";
import { implement, serve } from "iii-effect";
import { NotAsAgreed, PageChanged, run } from "web-sessions/contracts";
import type { Step } from "web-sessions/contracts";

export interface Page {
  title: string;
  paid: string;
  balance: string;
  /** What the page says once a return is confirmed; it names `paid` unless set. */
  confirmation?: string;
  /** A selector ending the page does not have: the step that needs it fails PageChanged. */
  missing?: string;
}

/** What a preview's digest is made of, as web-sessions binds it. */
interface Bound {
  readonly site: string;
  readonly account: string;
  readonly shown: { readonly paid: string; readonly title: string };
  readonly steps: readonly Step[];
  readonly write: string;
}

const digestOf = (bound: Bound) =>
  createHash("sha256").update(JSON.stringify(bound)).digest("hex");

/** Every selector a step looks for, as one text. */
const selectorsOf = (step: Step) => {
  if ("target" in step && "css" in step.target) {
    return step.target.css;
  }
  if ("fields" in step) {
    return Object.values(step.fields)
      .map((field) => field.css)
      .join(" ");
  }
  return "";
};

export const webStandIn = (page: Page) => {
  const runs: (typeof run.input.Type)[] = [];
  /** Whether a run went past its preview and clicked. */
  const clicked: boolean[] = [];
  const shown = () => ({ paid: page.paid, title: page.title });
  const layer = serve(
    implement(run, (input) =>
      Effect.gen(function* running() {
        runs.push(input);
        const account = input.account ?? "only";
        if (input.intent === "read") {
          const reads = input.steps.some(
            (step) => step.do === "read" && step.as === "purchase"
          );
          return {
            account,
            results: reads
              ? { purchase: shown() }
              : { credits: { balance: page.balance } },
          };
        }
        const previews = {
          purchase: digestOf({
            account,
            shown: shown(),
            site: input.site,
            steps: input.steps,
            write: input.intent.write,
          }),
        };
        if (input.intent.approved === undefined) {
          clicked.push(false);
          return {
            account,
            previews,
            results: { purchase: shown() },
            stopped: "preview" as const,
          };
        }
        if (input.intent.approved.purchase !== previews.purchase) {
          clicked.push(false);
          return yield* new NotAsAgreed({
            expected: "the preview the person approved",
            found: "a page that differs from it",
            site: input.site,
            step: 2,
          });
        }
        // The steps in order: a step needing what the page lacks stops the run there, after the
        // clicks before it.
        let clicks = 0;
        for (const [index, step] of input.steps.entries()) {
          const css = selectorsOf(step);
          if (page.missing !== undefined && css.includes(page.missing)) {
            clicked.push(clicks > 0);
            return yield* new PageChanged({
              expected: page.missing,
              site: input.site,
              step: index + 1,
            });
          }
          if (step.do === "click") {
            clicks += 1;
          }
        }
        clicked.push(true);
        return {
          account,
          previews,
          results: {
            confirmation: {
              message:
                page.confirmation ??
                ` ${page.title} was returned. ${page.paid} is back on your account. `,
            },
            purchase: shown(),
          },
        };
      })
    )
  );
  return { clicked, layer, runs };
};

/** The steps of a run that act on the page. */
export const acting = (steps: readonly Step[]) =>
  steps.filter((step) => step.do === "click" || step.do === "choose");
