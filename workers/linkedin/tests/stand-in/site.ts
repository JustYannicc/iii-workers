// A stand-in for LinkedIn on loopback: a sign-in form, a profile, its details pages and edit
// forms shaped like LinkedIn's (the same ids, dialogs and buttons the worker looks for), and the
// security checkpoint. Plain HTML forms stand in for LinkedIn's script-driven dialogs: Save
// posts the form, a dialog that closes is a page without it. Every form carries a CSRF token in a
// hidden input, which a save must post back, as LinkedIn's do. It never sees a real account.
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { Schema } from "effect";
import type { Pages } from "web-sessions/testing";

import { newPageAt } from "./new-page.ts";
import type { NewPage } from "./new-page.ts";

export const USER = "person@example.com";
export const PASSWORD = "correct horse battery staple";
const ME = "example-person-000";
const URN = "ACoAAstandin";

/** The CSRF token every form carries in a hidden input, and every save must post back. */
export const CSRF = `ajax:${randomBytes(12).toString("hex")}`;
export const CSRF_INPUT = 'input[name="csrfToken"]';
const csrf = `<input type="hidden" name="csrfToken" value="${CSRF}">`;

interface Role {
  title: string;
  company: string;
  employment: string;
  location: string;
  locationType: string;
  start: string;
  end: string | null;
  description: string;
}
interface School {
  school: string;
  degree: string;
  field: string;
  start: string;
  end: string;
  grade: string;
}

export interface StandIn {
  readonly origin: string;
  readonly profile: {
    name: string;
    headline: string;
    about: string;
    open: { visibility: string; titles: string[] } | null;
    roles: Map<string, Role>;
    schools: Map<string, School>;
    skills: Map<string, string>;
    featured: Map<string, { title: string; url: string }>;
    /** Each role or school added, by its key: whether LinkedIn told the network of it. */
    shared: Map<string, boolean>;
  };
  /**
   * Switches LinkedIn's checks on and off while it runs; with `stuck`, a form saves what it is
   * sent and then stays open, as LinkedIn's dialog does when its script fails after the save.
   */
  readonly mode: {
    checkpoint: boolean;
    captcha: boolean;
    stuck: boolean;
    /** The profile is shown on the page LinkedIn serves some accounts since autumn 2026. */
    newPage?: NewPage | undefined;
  };
  /** Every post that changed the profile, in order: where it went and what it carried. */
  readonly writes: Write[];
  readonly close: () => Promise<void>;
}

/** A post that changed the profile: its path and its fields, the CSRF token left out. */
export interface Write {
  readonly path: string;
  readonly form: Readonly<Record<string, string>>;
}

/** What a control sees of the stand-in: the profile as it stands, and the writes so far. */
export type Live = Pick<StandIn, "profile" | "writes">;

/**
 * Where the stand-in listens (a free port when left out), and what answers a path under `/__`
 * before any page: a live proof's controls. `true` from `control` means it answered.
 */
export interface StandInOptions {
  readonly feedRedirect?: string;
  readonly feedFetch?: number;
  readonly feedPage?: "login" | "challenge" | "captcha" | "code";
  readonly feedUnavailable?: boolean;
  readonly port?: number;
  readonly control?: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    live: Live
  ) => boolean;
}

const esc = (s: string) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

// Every page carries LinkedIn's nav as its pages now ship it: CSS modules, whose class names are
// hashes that change with each build, so no class says the member is signed in.
const page = (body: string, canonical = "") =>
  `<!doctype html><html><head><meta charset="utf-8">${canonical === "" ? "" : `<link rel="canonical" href="${canonical}">`}<meta name="csrf-token" content="${CSRF}"></head><body><nav class="_7f3a9c1e"><a class="_b2e4d6f8" href="/in/me/">Me</a></nav>${body}</body></html>`;

/** A field of an edit form, with LinkedIn's generated id. */
const id = (form: string, name: string) =>
  `single-typeahead-entity-form-component-profileEditFormElement-${form}-${URN}-${name}`;
const input = (form: string, name: string, value = "") =>
  `<input id="${id(form, name)}" name="${name}" value="${esc(value)}">`;
const area = (form: string, name: string, value = "") =>
  `<textarea id="${id(form, name)}" name="${name}">${esc(value)}</textarea>`;
const select = (
  form: string,
  name: string,
  options: readonly [string, string][],
  chosen = ""
) =>
  `<select id="${id(form, name)}" name="${name}"><option value="">Please select</option>${options
    .map(
      ([v, l]) =>
        `<option value="${v}"${v === chosen ? " selected" : ""}>${l}</option>`
    )
    .join("")}</select>`;
const suggestions = (label: string) =>
  `<div role="listbox"><div role="option">${esc(label)}</div></div>`;
const months: [string, string][] = Array.from({ length: 12 }, (_, i) => [
  String(i + 1),
  `Month ${i + 1}`,
]);
const years: [string, string][] = Array.from({ length: 60 }, (_, i) => [
  String(2030 - i),
  String(2030 - i),
]);
const words = (...labels: string[]): [string, string][] =>
  labels.map((l) => [`urn:${l}`, l]);

/** The switch that tells the network of a new entry: on a new entry's form only, on at first. */
const share = (form: string, isNew: boolean) =>
  isNew
    ? `<input type="checkbox" id="${id(form, "shareWithNetwork")}" name="shareWithNetwork" checked>`
    : "";

/** An edit dialog: its form, Save, and Delete for an entry that exists. */
const dialog = (action: string, fields: string, deletable: boolean) =>
  `<div class="artdeco-modal" role="dialog"><form method="post" action="${action}">${csrf}${fields}<div class="artdeco-modal__actionbar">${
    deletable
      ? `<button type="submit" formaction="${action}delete" data-test-delete-button>Delete</button>`
      : ""
  }<button type="submit" data-view-name="profile-form-save">Save</button></div></form></div>`;

const confirm = (action: string) =>
  `<div role="alertdialog"><p>Are you sure?</p><form method="post" action="${action}">${csrf}<button type="submit" data-test-dialog-primary-btn>Delete</button></form></div>`;

const roleForm = (path: string, form: string, r: Role | undefined) =>
  dialog(
    path,
    `${
      input(form, "title", r?.title) +
      select(
        form,
        "employmentStatus",
        words("Full-time", "Part-time", "Contract"),
        r === undefined ? "" : `urn:${r.employment}`
      ) +
      input(form, "requiredCompany", r?.company)
    }<input type="checkbox" id="${id(form, "currentPosition")}" name="current"${r === undefined || r.end === null ? " checked" : ""}>${select(
      form,
      "dateRange-start-date",
      months,
      r?.start.split("/")[0]
    )}${select(
      form,
      "dateRange-start-date-year",
      years,
      r?.start.split("/")[1]
    )}${select(
      form,
      "dateRange-end-date",
      months,
      r?.end?.split("/")[0]
    )}${select(
      form,
      "dateRange-end-date-year",
      years,
      r?.end?.split("/")[1]
    )}${input(form, "geoPositionLocation", r?.location)}${suggestions(
      "Springfield, Example Country"
    )}${select(
      form,
      "locationType",
      words("On-site", "Hybrid", "Remote"),
      r === undefined ? "" : `urn:${r.locationType}`
    )}${area(form, "description", r?.description)}${share(form, r === undefined)}`,
    r !== undefined
  );

const schoolForm = (path: string, form: string, s: School | undefined) =>
  dialog(
    path,
    input(form, "school", s?.school) +
      suggestions("Example University") +
      input(form, "degree", s?.degree) +
      input(form, "fieldOfStudy", s?.field) +
      select(form, "dateRange-start-date-year", years, s?.start) +
      select(form, "dateRange-end-date-year", years, s?.end) +
      input(form, "grade", s?.grade) +
      area(form, "activitiesAndSocieties") +
      area(form, "description") +
      share(form, s === undefined),
    s !== undefined
  );

const entries = (
  items: readonly { edit: string; lines: readonly string[] }[]
) =>
  items.length === 0
    ? '<main><div class="artdeco-empty-state">No entries</div></main>'
    : `<main><ul>${items
        .map(
          (i) =>
            `<li class="pvs-list__paged-list-item"><div class="t-bold"><span aria-hidden="true">${esc(i.lines[0] ?? "")}</span></div>${
              i.lines[1] === undefined
                ? ""
                : `<span class="t-14 t-normal"><span aria-hidden="true">${esc(i.lines[1])}</span></span>`
            }${i.lines[2] === undefined ? "" : `<span class="t-14 t-normal t-black--light"><span aria-hidden="true">${esc(i.lines[2])}</span></span>`}<a href="${i.edit}">Edit</a></li>`
        )
        .join("")}</ul></main>`;

/** Where a server listening on TCP is: its port. */
const Listening = Schema.Struct({ port: Schema.Int });

const cookieOf = (req: IncomingMessage, name: string) =>
  (req.headers.cookie ?? "")
    .split(";")
    .map((c) => c.trim().split("="))
    .find(([k]) => k === name)?.[1];

const send = (
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string | string[]> = {}
) => {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    ...headers,
  });
  res.end(body);
};

const to = (
  res: ServerResponse,
  where: string,
  headers: Record<string, string | string[]> = {}
) => {
  res.writeHead(302, { location: where, ...headers });
  res.end();
};

const signInPage = page(
  `<form method="post" action="/login"><input id="username" name="session_key"><input id="password" type="password" name="session_password"><button type="submit">Sign in</button></form>`
);
/** Where a sign-in waits to be approved in the app. */
export const APPROVAL = "/checkpoint/challengesV2/approve";

const checkpointPage = page(
  `<h1>Let's do a quick security check</h1><form id="email-pin-challenge" method="post" action="/checkpoint/challenge/verify"><input name="pin"><button type="submit">Submit</button></form>`
);

type Profile = StandIn["profile"];
const BASE = `/in/${ME}`;
const FORM =
  /^\/in\/[^/]+\/edit\/forms\/(?<kind>position|education|skills|featured)\/(?<key>\w+)\/$/u;
const DELETE =
  /^\/in\/[^/]+\/edit\/forms\/(?<kind>position|education|skills|featured)\/(?<key>\d+)\/delete(?<confirmed>confirm)?$/u;
const SAVE =
  /^\/in\/[^/]+\/edit\/forms\/(?<kind>position|education|skills|featured\/link)\/(?<key>\w+)\/$/u;
const POST = /^\/feed\/update\/(?<urn>urn:li:activity:\d+)\/$/u;
const FEATURE = /^\/feed\/update\/(?<urn>urn:li:activity:\d+)\/feature$/u;

const top = (profile: Profile) =>
  page(
    `<main><section><div class="pv-text-details__left-panel"><h1>${esc(profile.name)}</h1><div class="text-body-medium">${esc(profile.headline)}</div></div><a id="top-card-text-details-contact-info" href="/in/${ME}/overlay/contact-info/">Contact info</a></section>${
      profile.open === null
        ? ""
        : `<section data-view-name="profile-card-open-to-work"><div class="t-bold">${esc(profile.open.titles.join(", "))}</div><div class="t-14">${
            profile.open.visibility === "ALL_LINKEDIN_MEMBERS"
              ? "All LinkedIn members"
              : "Recruiters only"
          }</div></section>`
    }<section><div id="about"></div><div class="display-flex"><div class="inline-show-more-text"><span aria-hidden="true">${esc(profile.about)}</span></div></div></section></main>`,
    `https://www.linkedin.com/in/${ME}/`
  );

const details = (profile: Profile, section: string): string | undefined => {
  switch (section) {
    case "education": {
      return page(
        entries(
          [...profile.schools].map(([k, s]) => ({
            edit: `${BASE}/edit/forms/education/${k}/`,
            lines: [s.school, s.degree, `${s.start} – ${s.end}`],
          }))
        )
      );
    }
    case "experience": {
      return page(
        entries(
          [...profile.roles].map(([k, r]) => ({
            edit: `${BASE}/edit/forms/position/${k}/`,
            lines: [
              r.title,
              `${r.company} · ${r.employment}`,
              `${r.start} - ${r.end ?? "Present"}`,
            ],
          }))
        )
      );
    }
    case "featured": {
      return page(
        entries(
          [...profile.featured].map(([k, f]) => ({
            edit: `${BASE}/edit/forms/featured/${k}/`,
            lines: [f.title, f.url],
          }))
        )
      );
    }
    case "skills": {
      return page(
        entries(
          [...profile.skills].map(([k, name]) => ({
            edit: `${BASE}/edit/forms/skills/${k}/`,
            lines: [name],
          }))
        )
      );
    }
    default: {
      return undefined;
    }
  }
};

/** An entry's edit dialog, empty for `new`. */
const entryDialog = (
  profile: Profile,
  path: string,
  kind: string,
  key: string
): string | undefined => {
  switch (kind) {
    case "position": {
      return roleForm(path, "POSITION", profile.roles.get(key));
    }
    case "education": {
      return schoolForm(path, "EDUCATION", profile.schools.get(key));
    }
    case "skills": {
      return dialog(
        path,
        input("SKILL", "skill", profile.skills.get(key)) +
          suggestions("TypeScript"),
        key !== "new"
      );
    }
    default: {
      const item = profile.featured.get(key);
      return item === undefined
        ? undefined
        : dialog(path, input("FEATURED", "title", item.title), true);
    }
  }
};

/** An entry's edit form, as its own page. */
const entryForm = (
  profile: Profile,
  path: string,
  kind: string,
  key: string
): string | undefined => {
  const html = entryDialog(profile, path, kind, key);
  return html === undefined ? undefined : page(html);
};

const openToWorkForm = (path: string) =>
  page(
    `<div class="artdeco-modal" role="dialog"><form method="post" action="${path}">${csrf}${input("OPEN-TO-WORK", "jobTitles")}${suggestions("Staff Engineer")}<input type="radio" name="visibility" value="RECRUITERS_ONLY"><input type="radio" name="visibility" value="ALL_LINKEDIN_MEMBERS"><button type="submit" formaction="${path}delete" data-test-open-to-work-delete>Delete from profile</button><button type="submit" data-view-name="profile-form-save">Save</button></form></div>`
  );

/** A post of the member's: its menu offers to feature it, or to remove it once featured. */
const postPage = (profile: Profile, path: string, urn: string) =>
  page(
    `<main><div data-urn="${esc(urn)}"><div class="update-components-actor__title">${esc(profile.name)}</div><div class="update-components-text">${esc(`Post ${urn}`)}</div><button class="feed-shared-control-menu__trigger" type="button">More</button><div class="feed-shared-control-menu__content">${
      [...profile.featured.values()].some((f) => f.title === urn)
        ? `<button data-control-name="unfeature_post">Remove from Featured</button>`
        : `<form method="post" action="${path}feature">${csrf}<button data-control-name="feature_post">Feature on top of profile</button></form>`
    }</div></div></main>`
  );

/** What a GET of a signed-in path shows. */
const pageAt = (profile: Profile, path: string): string | undefined => {
  if (path === `${BASE}/`) {
    return top(profile);
  }
  const section = /^\/in\/[^/]+\/details\/(?<section>\w+)\/$/u.exec(path)
    ?.groups?.section;
  if (section !== undefined) {
    return details(profile, section);
  }
  if (path === `${BASE}/edit/intro/`) {
    return page(
      dialog(path, area("TOP-CARD", "headline", profile.headline), false)
    );
  }
  if (path === `${BASE}/edit/about/`) {
    return page(dialog(path, area("SUMMARY", "summary", profile.about), false));
  }
  const form = FORM.exec(path)?.groups;
  if (form !== undefined) {
    return entryForm(profile, path, form.kind ?? "", form.key ?? "");
  }
  if (path === `${BASE}/edit/forms/featured/link/new/`) {
    return page(
      dialog(
        path,
        input("FEATURED", "url") +
          input("FEATURED", "title") +
          area("FEATURED", "description"),
        false
      )
    );
  }
  if (path === `${BASE}/opportunities/job-opportunities/edit/`) {
    return openToWorkForm(path);
  }
  const urn = POST.exec(path)?.groups?.urn;
  return urn === undefined ? undefined : postPage(profile, path, urn);
};

const removeEntry = (profile: Profile, kind: string, key: string) => {
  switch (kind) {
    case "position": {
      return profile.roles.delete(key);
    }
    case "education": {
      return profile.schools.delete(key);
    }
    case "skills": {
      return profile.skills.delete(key);
    }
    default: {
      return profile.featured.delete(key);
    }
  }
};

const saveEntry = (
  profile: Profile,
  kind: string,
  key: string,
  form: URLSearchParams
) => {
  const v = (name: string) => form.get(name) ?? "";
  if (kind === "position") {
    profile.roles.set(key, {
      company: v("requiredCompany"),
      description: v("description"),
      employment: v("employmentStatus").replace(/^urn:/u, ""),
      end: form.has("current")
        ? null
        : `${v("dateRange-end-date")}/${v("dateRange-end-date-year")}`,
      location: v("geoPositionLocation"),
      locationType: v("locationType").replace(/^urn:/u, ""),
      start: `${v("dateRange-start-date")}/${v("dateRange-start-date-year")}`,
      title: v("title"),
    });
  } else if (kind === "education") {
    profile.schools.set(key, {
      degree: v("degree"),
      end: v("dateRange-end-date-year"),
      field: v("fieldOfStudy"),
      grade: v("grade"),
      school: v("school"),
      start: v("dateRange-start-date-year"),
    });
  } else if (kind === "skills") {
    profile.skills.set(key, v("skill"));
  } else {
    profile.featured.set(key, {
      title: v("title") === "" ? v("url") : v("title"),
      url: v("url"),
    });
  }
};

/**
 * Saves an entry's form, under a new key for a new one, and for a role or school just added
 * whether LinkedIn told the network: its switch is posted only when on, as a browser posts it.
 */
const saveAt = (
  profile: Profile,
  saved: { readonly kind?: string; readonly key?: string },
  form: URLSearchParams,
  newKey: () => string
) => {
  const added = saved.key === "new";
  const key = added ? newKey() : (saved.key ?? "");
  saveEntry(profile, saved.kind ?? "", key, form);
  if (added && (saved.kind === "position" || saved.kind === "education")) {
    profile.shared.set(key, form.has("shareWithNetwork"));
  }
};

/** What a POST does to the profile: where LinkedIn then shows the member, or a confirmation to show. */
type Posted =
  | { readonly to: string }
  | { readonly confirm: string; readonly over: string }
  | undefined;

const postAt = (
  profile: Profile,
  path: string,
  form: URLSearchParams,
  newKey: () => string
): Posted => {
  const v = (name: string) => form.get(name) ?? "";
  if (path === `${BASE}/edit/intro/`) {
    profile.headline = v("headline");
    return { to: `${BASE}/` };
  }
  if (path === `${BASE}/edit/about/`) {
    profile.about = v("summary");
    return { to: `${BASE}/` };
  }
  const deleted = DELETE.exec(path)?.groups;
  if (deleted !== undefined) {
    if (deleted.confirmed === undefined) {
      // LinkedIn's confirmation opens over the entry's form, which stays open beneath it.
      const formAt = path.replace(/delete$/u, "");
      return {
        confirm: `${path}confirm`,
        over:
          entryDialog(profile, formAt, deleted.kind ?? "", deleted.key ?? "") ??
          "",
      };
    }
    removeEntry(profile, deleted.kind ?? "", deleted.key ?? "");
    return { to: `${BASE}/` };
  }
  const saved = SAVE.exec(path)?.groups;
  if (saved !== undefined) {
    saveAt(profile, saved, form, newKey);
    return { to: `${BASE}/` };
  }
  const open = `${BASE}/opportunities/job-opportunities/edit/`;
  if (path === open) {
    profile.open = {
      titles: v("jobTitles") === "" ? [] : [v("jobTitles")],
      visibility: v("visibility"),
    };
    return { to: `${BASE}/` };
  }
  if (path === `${open}delete`) {
    return { confirm: `${open}deleteconfirm`, over: "" };
  }
  if (path === `${open}deleteconfirm`) {
    profile.open = null;
    return { to: `${BASE}/` };
  }
  const urn = FEATURE.exec(path)?.groups?.urn;
  if (urn === undefined) {
    return undefined;
  }
  profile.featured.set(newKey(), { title: urn, url: "" });
  return { to: `/feed/update/${urn}/?featured=1` };
};

const newProfile = (): Profile => ({
  about: "I build things.",
  featured: new Map([
    ["3", { title: "My talk", url: "https://example.com/talk" }],
  ]),
  headline: "Engineer at Acme",
  name: "Example Person",
  open: null,
  roles: new Map([
    [
      "12",
      {
        company: "Acme",
        description: "",
        employment: "Full-time",
        end: null,
        location: "Springfield",
        locationType: "Hybrid",
        start: "1/2020",
        title: "Engineer",
      },
    ],
  ]),
  schools: new Map([
    [
      "77",
      {
        degree: "MSc",
        end: "2016",
        field: "Computer Science",
        grade: "",
        school: "Example University",
        start: "2014",
      },
    ],
  ]),
  shared: new Map(),
  skills: new Map([["5", "Effect"]]),
});

export const startStandIn = async (
  options: StandInOptions = {}
): Promise<StandIn> => {
  const sessions = new Set<string>();
  const writes: Write[] = [];
  const mode: StandIn["mode"] = {
    captcha: false,
    checkpoint: false,
    stuck: false,
  };
  const profile = newProfile();
  let next = 100;
  const newKey = () => {
    next += 1;
    return String(next);
  };

  const signIn = (
    res: ServerResponse,
    method: string | undefined,
    body: string
  ) => {
    const form = new URLSearchParams(body);
    if (
      method === "POST" &&
      form.get("session_key") === USER &&
      form.get("session_password") === PASSWORD
    ) {
      const sid = randomBytes(16).toString("hex");
      sessions.add(sid);
      to(res, "/feed/", {
        "set-cookie": [
          `li_at=${sid}; Path=/; HttpOnly`,
          `JSESSIONID="ajax:${sid.slice(0, 8)}"; Path=/`,
        ],
      });
      return;
    }
    send(res, 200, signInPage);
  };

  /** LinkedIn's checks, which stand between a signed-in member and every page while on. */
  const checked = (res: ServerResponse, path: string) => {
    if (mode.checkpoint) {
      if (path.startsWith("/checkpoint/")) {
        send(res, 200, checkpointPage);
      } else {
        to(res, "/checkpoint/challenge/AgH");
      }
      return false;
    }
    if (mode.captcha) {
      send(
        res,
        200,
        page(`<iframe src="https://client-api.arkoselabs.com/fc/gc/"></iframe>`)
      );
      return false;
    }
    return true;
  };

  const signedIn = (
    res: ServerResponse,
    method: string | undefined,
    path: string,
    body: string
  ) => {
    if (path === "/feed/") {
      const pages = {
        login: signInPage,
        challenge: checkpointPage,
        captcha: page(
          '<div id="captcha-internal"><p>Let us do a quick security check</p></div>'
        ),
        code: page('<input id="two-step-challenge">'),
        feed: page("<main>Feed</main>"),
      };
      send(res, 200, pages[options.feedPage ?? "feed"]);
    } else if (path === "/in/me/") {
      to(res, `${BASE}/`);
    } else if (method === "POST") {
      const form = new URLSearchParams(body);
      if (form.get("csrfToken") !== CSRF) {
        send(res, 403, page("<main>CSRF check failed</main>"));
        return;
      }
      const posted = postAt(profile, path, form, newKey);
      if (posted === undefined) {
        send(res, 404, page("<main>Not found</main>"));
      } else if ("confirm" in posted) {
        send(res, 200, page(posted.over + confirm(posted.confirm)));
      } else {
        const { csrfToken: _, ...fields } = Object.fromEntries(form);
        writes.push({ form: fields, path });
        // Stuck, the form saved and stays open: LinkedIn shows it again instead of the profile.
        to(res, mode.stuck ? path : posted.to);
      }
    } else {
      const fresh =
        mode.newPage === undefined
          ? undefined
          : newPageAt(BASE, path, profile, mode.newPage);
      const html = fresh === undefined ? pageAt(profile, path) : page(fresh);
      send(
        res,
        html === undefined ? 404 : 200,
        html ?? page("<main>This page doesn't exist</main>")
      );
    }
  };

  const server = createServer((req, res) => {
    void (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const { pathname } = url;
      if (
        pathname.startsWith("/__") &&
        options.control?.(req, res, url, { profile, writes }) === true
      ) {
        return;
      }
      const body = req.method === "POST" ? await text(req) : "";
      if (
        pathname === "/feed/" &&
        options.feedFetch !== undefined &&
        req.headers.accept === "application/json"
      ) {
        if (options.feedFetch === 302) {
          to(res, "/feed/");
        } else {
          send(res, options.feedFetch, page("Refused"));
        }
        return;
      }
      if (pathname === "/feed/" && options.feedUnavailable === true) {
        send(res, 503, page("Try again"));
        return;
      }
      if (options.feedRedirect !== undefined) {
        if (pathname === "/feed/") {
          to(res, options.feedRedirect);
          return;
        }
        if (pathname === options.feedRedirect) {
          send(res, 200, page("<main>Continue</main>"));
          return;
        }
      }
      if (pathname === "/login") {
        signIn(res, req.method, body);
        return;
      }
      // Waits for the member's yes in LinkedIn's app, and asks for nothing on the page.
      if (pathname === APPROVAL) {
        send(res, 200, page("<main>Check your LinkedIn app</main>"));
        return;
      }
      const sid = cookieOf(req, "li_at");
      if (sid === undefined || !sessions.has(sid)) {
        to(res, "/login");
        return;
      }
      if (checked(res, pathname)) {
        signedIn(res, req.method, pathname, body);
      }
    })();
  });
  server.listen(options.port ?? 0, "127.0.0.1");
  await once(server, "listening");
  const { port } = Schema.decodeUnknownSync(Listening)(server.address());
  return {
    close: async () => {
      const closed = once(server, "close");
      server.closeAllConnections();
      server.close();
      await closed;
    },
    mode,
    origin: `http://127.0.0.1:${port}`,
    profile,
    writes,
  };
};

/**
 * The stand-in's profile pages as `web-sessions/testing` scripts a site: the profile's top and
 * the new skill's form, whose Save adds the skill. Its session is the kit's, not a sign-in here.
 */
export const scriptedSkillPages = () => {
  const profile = newProfile();
  let next = 200;
  const newKey = () => {
    next += 1;
    return String(next);
  };
  const skills = `${BASE}/edit/forms/skills/new/`;
  const shown = (path: string) => () => pageAt(profile, path) ?? "";
  const pages: Pages = {
    "/feed/": page("<main>Feed</main>"),
    "/in/me/": { redirect: `${BASE}/` },
    [`${BASE}/`]: shown(`${BASE}/`),
    [skills]: shown(skills),
    [`POST ${skills}`]: (request) => {
      const posted = postAt(
        profile,
        skills,
        new URLSearchParams(request.form),
        newKey
      );
      return posted !== undefined && "to" in posted
        ? { redirect: posted.to }
        : { html: "<main>Not found</main>", status: 404 };
    },
  };
  return { pages, profile };
};
