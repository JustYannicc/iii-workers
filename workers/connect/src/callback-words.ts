// Where whoever runs the engine registers the one OAuth app of Google's services, for every Google
// description (kit.ts). Connect answers these words for descriptions saved by an older worker too, so
// the services of the suite never disagree on where their app is made.
export const GOOGLE_APP_FROM = {
  how: "Google Cloud console, Credentials: open your OAuth client (Web application), add the address shown here under Authorized redirect URIs, Save. No client yet: Create credentials, OAuth client ID, Web application. Then under Audience press Publish app: in Testing, every sign-in ends after 7 days.",
  url: "https://console.cloud.google.com/apis/credentials",
  redirect_in: "your OAuth client, then Authorized redirect URIs",
} as const;
