// The frame of every page: plain HTML with one script, readable on a phone.
import { SCRIPT, SCRIPT_SOURCE } from "./script.ts";

export interface Page {
  readonly headers?: Readonly<Record<string, string>>;
  readonly status: number;
  readonly html: string;
}

export const HEADERS = {
  "cache-control": "no-store",
  "content-security-policy": `default-src 'none'; script-src ${SCRIPT_SOURCE}; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`,
  "content-type": "text/html; charset=utf-8",
  "cross-origin-opener-policy": "same-origin",
  // The form still carries its Origin, which a browser sends as "null" under no-referrer.
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
} as const;

const STYLE = `
:root{color-scheme:light dark;--ink:#1b1b1d;--muted:#5f5d58;--ground:#fbfaf7;--line:#d9d6cf;--allow:#0b6b45;--deny:#a02c22}
@media (prefers-color-scheme:dark){:root{--ink:#e8e6e1;--muted:#a3a098;--ground:#0c0c0d;--line:#33333a;--allow:#7fe3b5;--deny:#ff9a8d}}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--ink);font:1rem/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:42rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.5rem;line-height:1.25;margin:0 0 1rem;overflow-wrap:anywhere}
p{margin:0 0 1rem;overflow-wrap:anywhere}
dt{color:var(--muted);font-size:.875rem;margin-top:1rem;white-space:break-spaces;overflow-wrap:anywhere}
dd{margin:.125rem 0 0;white-space:break-spaces;overflow-wrap:anywhere}
.note{border:1px solid var(--deny);padding:.75rem 1rem;margin:1.5rem 0}
.note p:last-child{margin:0}
form{display:grid;grid-template-columns:1fr 1fr;gap:.75rem;margin-top:2rem}
button{min-height:3.25rem;font-family:inherit;font-size:1.0625rem;font-weight:600;line-height:1;color:var(--ink);background:transparent;border:2px solid var(--deny);border-radius:.375rem;cursor:pointer}
button[value=allow],button[value=always],button[value=add],button[name=step]{border-color:var(--allow)}
button:disabled{opacity:.5}
button[value=always]{grid-column:1/-1;font-size:1rem}
form p{grid-column:1/-1;margin:1rem 0 0}
li dt{margin-top:.25rem}li dl{margin:.25rem 0 0}li form{margin-top:.75rem}
button:only-of-type{grid-column:1/-1}
a,button:focus-visible{color:var(--ink)}
:focus-visible{outline:3px solid var(--muted);outline-offset:2px}
li{margin:0 0 .75rem}ul{padding-left:1.25rem}
.code{font-size:2rem;font-weight:600;letter-spacing:.05em;font-variant-numeric:tabular-nums}
.text{list-style:none;counter-reset:line;margin:0;padding:0}
.text li{counter-increment:line;margin:0;padding-left:3.25rem;position:relative;min-height:1.5em;border-top:1px solid var(--line)}
.text li::before{content:counter(line);position:absolute;left:0;width:2.5rem;text-align:right;color:var(--muted);font-size:.875rem}
`;

export const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const page = (status: number, title: string, body: string): Page => ({
  html: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><main><h1>${escape(title)}</h1>${body}</main><script>${SCRIPT}</script></body></html>`,
  status,
});

export const paragraph = (text: string) => `<p>${escape(text)}</p>`;
