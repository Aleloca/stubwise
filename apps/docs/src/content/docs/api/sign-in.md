---
title: Sign in with Stubwise
description: Let people sign in to your app with their Stubwise account (OAuth 2.0 with PKCE), and call the API as them.
---

An external app can let people **sign in with their Stubwise account** and then
call the [Stubwise API](/docs/api/) **as that person**: with their permissions,
their name in the history («&lt;name&gt; via &lt;app&gt;») and their
notifications. It is OAuth 2.0 with the authorization code flow and PKCE
(`S256`).

An app token is never more than the person:

- it works **only in the projects the app is allowed** (chosen by an admin)
  **and the person consented to**;
- it has **no instance permissions** (no user, role or instance settings
  management), even for a full admin;
- it calls only the **public API** (the same routes as an [API key](/docs/api/keys/)):
  anything else answers `403 oauth_not_allowed`;
- it never reaches the person's **personal content** — mail, calendar, Google
  Drive and its links, saved filters, sessions outside a project: `403
  oauth_personal_content` (in search, the mail part is simply left out);
- it **reads automations but never changes or runs them**: `403
  oauth_automation_not_allowed`;
- it never opens the Vault, never satisfies a "confirm it's you" and never
  creates other tokens.

Only **confidential clients** are supported: your app needs a backend that
keeps the client secret. Browser-only and native apps without a backend are not
supported yet.

OAuth apps do not have webhooks. An app that wants to be told when something
changes also gets a read-only [API key](/docs/api/keys/) with a webhook, from
an admin: see [Reading a whole project](/docs/api/bulk/#a-key-and-a-sign-in-why-an-app-needs-both).

## Register the app

An admin with the **manage OAuth apps** permission registers the app in
**Administration → OAuth apps**:

- **Name**: what people see on the consent page and next to «via».
- **Return addresses**: up to 5, compared **exactly** (no prefixes, no
  wildcards). `https`, or `http` only on `localhost`, `127.0.0.1` or `[::1]`;
  no fragment, no credentials.
- **Projects**: the projects the app can act in.

You get a **client ID** (`stw_oci_…`, public) and a **client secret**
(`stw_ocs_…`), shown **once**. Registering, editing, making a new secret and
signing everyone out ask the admin to confirm their second factor.

Apps are never deleted: an admin can **disable** an app (its tokens stop working
until it is enabled again), make a **new secret** (the old one stops at once) or
**sign everyone out** (every consent and token is revoked; people consent again).

## 1. Send the person to Stubwise

Create a random `code_verifier` (43–128 characters of `A–Z a–z 0–9 - . _ ~`) and
its challenge, `BASE64URL(SHA-256(code_verifier))` without padding, plus a
random `state` (**required**). Then send the browser to the authorization
endpoint, `https://<instance>/oauth/authorize`, with the parameters in the
query, each one URL-encoded (`redirect_uri` especially):

```
https://<instance>/oauth/authorize
  ?client_id=stw_oci_…
  &redirect_uri=https%3A%2F%2Fapp.example.com%2Fcallback
  &response_type=code
  &code_challenge=<challenge>
  &code_challenge_method=S256
  &state=<state>
```

Stubwise forwards the query, untouched, to its consent page
(`/#/oauth/authorize?…`); `state` comes back to you exactly as you sent it.

The person signs in to Stubwise if needed (with their second factor), then sees
the app name, the projects it asks for (only the ones they can see) and where
they will go back. The **first** time, «Allow» asks them to confirm their
second factor. After that, as long as the consent covers the app's projects,
Stubwise sends them straight back without asking again. If an admin adds a
project to the app, the next sign-in asks again and shows the new project.

Stubwise never sends anything to an address that is not registered: a wrong
`client_id` or `redirect_uri`, or a disabled app, shows an error on the page.

## 2. Get the person back

Stubwise redirects to your return address with:

- `?code=stw_occ_…&state=<state>` when the person allowed it: check that
  `state` is yours. The code is valid for **2 minutes** and **once**;
- `?error=access_denied&state=<state>` when they cancelled.

## 3. Exchange the code

From your backend, with the client authenticated by HTTP Basic (or
`client_id` and `client_secret` in the body):

```sh
curl -X POST https://<instance>/api/oauth/token \
  -u "stw_oci_…:stw_ocs_…" \
  -d grant_type=authorization_code \
  -d code=stw_occ_… \
  -d redirect_uri=https://app.example.com/callback \
  -d code_verifier=<code_verifier>
```

```json
{ "access_token": "stw_oat_…", "token_type": "Bearer", "expires_in": 3600, "refresh_token": "stw_ort_…" }
```

A wrong verifier, client or return address **burns** the code: start again from
step 1.

## 4. Call the API as the person

```sh
curl https://<instance>/api/tasks -H "Authorization: Bearer stw_oat_…"
```

`GET /api/auth/me` tells who the person is and which projects the token can act
in. The app has a rate limit per minute (600 unless an admin changed it):
`429 rate_limited` with `Retry-After`.

## 5. Refresh

The access token lasts **1 hour**. Get a new one with the refresh token:

```sh
curl -X POST https://<instance>/api/oauth/token \
  -u "stw_oci_…:stw_ocs_…" \
  -d grant_type=refresh_token \
  -d refresh_token=stw_ort_…
```

Every refresh returns a **new** refresh token: keep only the last one. A refresh
token expires after **30 days without use**; then the person signs in again
(without the consent page). Using an old refresh token a second time signs the
person out of your app (all its tokens for that sign-in are revoked) and warns
them: treat it as a leaked token.

## Sign out

Revoke a token from your backend (RFC 7009); revoking a refresh token revokes
its whole sign-in:

```sh
curl -X POST https://<instance>/api/oauth/revoke -u "stw_oci_…:stw_ocs_…" -d token=stw_ort_…
```

People see your app in **Preferences → Connected apps** and can disconnect it
there. Their tokens also stop when they change or reset their password, when
their second factor is reset and when they are deactivated; the consent stays,
so they sign in again without the consent page.

## Errors of the token endpoint

The token and revoke endpoints answer with both the OAuth fields and the
Stubwise ones, and `Cache-Control: no-store`:

```json
{ "error": "invalid_grant", "error_description": "…", "code": "invalid_grant", "message": "…" }
```

| `error` | Status | When |
|---|---|---|
| `invalid_request` | 400 | A required parameter is missing. |
| `invalid_client` | 401 | Unknown client, wrong secret or disabled app. |
| `invalid_grant` | 400 | The code or refresh token is wrong, used, expired or revoked. |
| `unsupported_grant_type` | 400 | Not `authorization_code` nor `refresh_token`. |
