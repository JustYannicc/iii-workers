// The seam for the question a service asks before it runs a tool. Nothing implements it: connect
// tells no service that it can show a form (tool-wire.ts), and a call that would need one is refused
// (`ToolRefused`, by "question"). Whoever fills it shows the service's own question and choices to
// the person, and hands back what they chose. No code answers a question by itself.
import { Context } from "effect";
import type { Effect } from "effect";

export interface ToolQuestion {
  /** The service's own choices, in its order: what `take` may hand back, and how it is shown. */
  readonly choices: readonly {
    readonly label: string;
    readonly value: string;
  }[];
  readonly expires_at: string;
  /** What would be done, as the service previews it: its words, shown as plain text. */
  readonly preview: string;
  readonly title: string;
}

export class Questions extends Context.Service<
  Questions,
  {
    /** Shows it to the person, and answers the number it waits under. */
    readonly ask: (question: ToolQuestion) => Effect.Effect<number>;
    /** What the person chose, handed out once, or that they have not yet. */
    readonly take: (number: number) => Effect.Effect<string>;
  }
>()("connect/Questions") {}
