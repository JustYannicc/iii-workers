// A site that records a visit with one button and an empty approved call.
import { approvedIntent } from "../src/approval.ts";
import { defineSite } from "../src/site.ts";
import type { ApprovedWrite } from "../src/site.ts";
import type { Approval } from "../src/step-shape.ts";

export const id = "club::check-in";
export const words = ["Check-in", "Check in"];
export const club = defineSite({
  acts: { [id]: words, "club::check-out": ["Check-out"] },
  endpoints: [],
  id: "club",
  name: "Club",
  origins: ["https://club.example.org"],
  pages: ["/desk", "/done"],
  signed_in: { css: ".account", path: "/desk" },
});
export const account = "personal";
export const go = { do: "go", path: "/desk" } as const;
export const who = {
  css: ".account",
  do: "expect",
  equals: true,
  text: "Blue",
} as const;
export const preview = {
  act: "label",
  as: "button",
  do: "preview",
  fields: { label: { css: "#enter" } },
} as const;
export const click = {
  commits: true,
  do: "click",
  target: { css: "#enter" },
} as const;
export const steps = [go, who, preview, click];
export const write = "Check in at the club";
export const input: ApprovedWrite = { account, shows: {}, steps, write };

export const pages = (label = "Check-in", name = "Blue") => ({
  "/desk": `<p class="account">${name}</p><form method="post" action="/enter"><button id="enter">${label}</button></form>`,
  "POST /enter": { redirect: "/done" },
  "/done": "<p>Welcome</p>",
});

export const build = (
  request = input,
  onBehalf: Approval["contract"]["on_behalf"] = "sends",
  fn = id,
  listed = club.site.acts
) =>
  approvedIntent(
    club.site.id,
    {
      arguments: {},
      contract: { id: fn, onBehalf },
      decidedAt: undefined,
    },
    request,
    listed
  );
