# zoho-suite

What every Zoho service worker shares beyond [connect's kit](../../workers/connect/README.md#adding-a-service): Zoho's sign-in, so one Zoho account serves Zoho People today and Mail, CRM, Projects or Desk when their workers are added, the way one Google account serves Gmail and Drive.

## `zoho({ id, name, about, host, scopes, check, opt_in? })`

A Zoho product's description for `defineService`, with Zoho's sign-in filled in:

- **Site.** Enter the suffix of the account’s [Zoho Accounts address](https://help.zoho.com/portal/en/kb/accounts/manage-your-zoho-account/articles/data-center-for-zoho-account), for example `zoho.eu` or `zohocloud.ca`. Connect uses `accounts.{site}` for consent, token exchange and refresh, and `<host>.{site}` for the product. `DATA_CENTRES` lists Accounts domains. It does not establish which products run in each region.
- **App.** Connect keeps one [server-based app](https://www.zoho.com/accounts/protocol/oauth/web-server-applications.html) per suite and binds it to the selected issuer and token endpoint. Use the same data centre for the app and account. Zoho’s [Multi-DC flow](https://www.zoho.com/accounts/protocol/oauth/multi-dc.html) returns `location` and `accounts-server` on the redirect and `api_domain` in the token response. Connect does not switch hosts based on those values. Saving an app for another site replaces the suite’s app.
- **Consent.** Connect joins [scopes with commas](https://www.zoho.com/accounts/protocol/oauth/scope.html) and requests [offline access and consent](https://www.zoho.com/people/api/oauth-steps.html). A [refresh response](https://www.zoho.com/accounts/protocol/oauth/web-apps/access-token-expiry.html) supplies a new access token. Connect keeps the original refresh token.
- **Identity.** The suite asks for `openid` and `email`. Connect reads `sub` and `email` from [Zoho’s ID token](https://www.zoho.com/accounts/protocol/oauth/sign-in-using-zoho.html). The subject identifies the account even when the email changes. Zoho’s example gives `iss` as a bare Accounts host, such as `accounts.zoho.com`. Its [discovery document](https://accounts.zoho.eu/.well-known/openid-configuration) announces `https://accounts.zoho.eu`. Connect accepts both spellings, only for the data centre used for that sign-in.
- **Import and recovery.** Choose **Connect** and sign in. Connect refuses to import a Zoho refresh token. Zoho can renew access without returning an ID token, and the token store keeps no ID token to recover the identity from.
- **Refusals.** Connect checks an API 401 with the same token at `GET /oauth/v2/userinfo`, the discovery document’s `userinfo_endpoint`, which `openid` covers. Only a direct HTTP 401 confirms the refusal. Connect ignores the profile fields.
- **Check.** `check` is connect’s `api.check`, a small read of the product’s own API at the account’s data centre. An ID token says who signed in, never that the product answers, so every product names one.
- **Name.** The suite is called Zoho People, the one product there is. Its id stays `zoho`: the app a person gave is kept under it. A second product changes the name, not the id.

A product whose API is not on `<host>.<data centre>` does not fit yet: CRM, Books and WorkDrive are on `www.zohoapis.<other domain>` (`zohoapis.eu`, but `zohoapis.ca` for `zohocloud.ca`), which one site value cannot spell.

## `reads`, `writes`

The same marks as `google-suite`'s: spread into a contract, `defineFunction({ ...writes, … })`. `reads` sets `readOnly`; both carry the `guard` facts the rules will read.
