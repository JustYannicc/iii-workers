# zoho-suite

What every Zoho service worker shares beyond [connect's kit](../../workers/connect/README.md#adding-a-service): Zoho's sign-in, so one Zoho account serves Zoho People today and Mail, CRM, Projects or Desk when their workers are added, the way one Google account serves Gmail and Drive.

## `zoho({ id, name, host, scopes, opt_in? })`

A Zoho product's description for `defineService`, with Zoho's sign-in filled in:

- **The data centre is the account's site.** A Zoho account lives in one data centre (`DATA_CENTRES`: `zoho.com`, `zoho.eu`, `zoho.in`, `zoho.com.au`, `zoho.jp`, `zohocloud.ca`, `zoho.sa`, `zoho.com.cn`, `zoho.uk`, `zoho.ae`, `zoho.sg`), and its sign-in (`https://accounts.<data centre>`) and products (`https://<host>.<data centre>`) are all there. `host` is the product's own part: `people`, `mail`, `projectsapi`, `desk`.
- **An operator's client.** Zoho has no self-registration: whoever runs the engine registers one server-based client with Multi-DC on and the same credentials for every data centre, and gives it to connect once per data centre (`connect::clients::set` with `site`).
- **One consent for everything.** Scopes are joined with commas, as Zoho wants; `access_type=offline` and `prompt=consent` bring a refresh token. Zoho's refresh tokens do not rotate.
- **Who signed in** is asked of Zoho's accounts server (`/oauth/user/info`, scope `AaaServer.profile.READ`), the same for every product: `ZUID` tells people apart and `Email` names the account.

A product whose API is not on `<host>.<data centre>` does not fit yet: CRM, Books and WorkDrive are on `www.zohoapis.<other domain>` (`zohoapis.eu`, but `zohoapis.ca` for `zohocloud.ca`), which one site value cannot spell.

## `reads`, `writes`

The same marks as `google-suite`'s: spread into a contract, `defineFunction({ ...writes, … })`. `reads` sets `readOnly`; both carry the `guard` facts the rules will read.
