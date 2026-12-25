// The script of a page that loads when it is opened, for tests/build.test.ts: it draws nothing.
export default function setup(host: { readonly load: (path: string) => void }) {
  host.load("opened/page-body.js");
}
