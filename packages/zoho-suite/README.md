# zoho-suite

What every Zoho service worker shares beyond [connect's kit](../../workers/connect/README.md#adding-a-service): Zoho's sign-in, so one Zoho account serves Zoho People today and Mail, CRM, Projects or Desk when their workers are added, the way one Google account serves Gmail and Drive.

## `zoho({ id, name, host, scopes, opt_in? })`

A Zoho product's description for `defineService`, with Zoho's sign-in filled in:

- **Site.** Enter the suffix of the account’s [Zoho Accounts address](https://help.zoho.com/portal/en/kb/accounts/manage-your-zoho-account/articles/data-center-for-zoho-account), for example `zoho.eu` or `zohocloud.ca`. Connect uses `accounts.{site}` for consent, token exchange, refresh and identity, and `<host>.{site}` for the product. `DATA_CENTRES` lists Accounts domains. It does not establish which products run in each region.
- **App.** Connect keeps one [server-based app](https://www.zoho.com/accounts/protocol/oauth/web-server-applications.html) per suite and binds it to the selected issuer and token endpoint. Use the same data centre for the app and account. Zoho’s [Multi-DC flow](https://www.zoho.com/accounts/protocol/oauth/multi-dc.html) returns `location` and `accounts-server` on the redirect and `api_domain` in the token response. Connect does not switch hosts based on those values. Saving an app for another site replaces the suite’s app.
- **Consent.** Connect joins [scopes with commas](https://www.zoho.com/accounts/protocol/oauth/scope.html) and requests [offline access and consent](https://www.zoho.com/people/api/oauth-steps.html). A [refresh response](https://www.zoho.com/accounts/protocol/oauth/web-apps/access-token-expiry.html) supplies a new access token. Connect keeps the original refresh token.
- **Identity.** Existing accounts use `ZUID` and `Email` from [`GET /oauth/user/info`](https://www.zoho.com/accounts/protocol/oauth/use-access-token.html). Zoho’s [authorization example](https://www.zoho.com/accounts/protocol/oauth/web-apps/authorization.html) spells the profile scope `AaaServer.profile.Read`. The request documentation gives neither the response fields nor the required scope. Zoho People keeps new sign-ins unavailable until those details are confirmed.

A product whose API is not on `<host>.<data centre>` does not fit yet: CRM, Books and WorkDrive are on `www.zohoapis.<other domain>` (`zohoapis.eu`, but `zohoapis.ca` for `zohocloud.ca`), which one site value cannot spell.

## `reads`, `writes`

The same marks as `google-suite`'s: spread into a contract, `defineFunction({ ...writes, … })`. `reads` sets `readOnly`; both carry the `guard` facts the rules will read.
