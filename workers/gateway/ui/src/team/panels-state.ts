// The team panels' state: what a managed team pool's dashboard reads, through the gateway alone.
// A gateway not configured for a team pool answers so, and no team panel is drawn.
import {
  TeamNotConfigured,
  teamHealth,
} from "../../../src/team/panels-contract.ts";
import { freshRead } from "./fresh-read.ts";

export const health = freshRead(
  teamHealth,
  {},
  (failure) => failure instanceof TeamNotConfigured
);
