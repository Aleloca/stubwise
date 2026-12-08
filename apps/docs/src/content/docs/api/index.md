---
title: Stubwise API
description: The public HTTP API of a Stubwise instance — what it covers, how to authenticate, where to find the spec.
---

Every Stubwise instance exposes a public HTTP API: the same routes the app uses
for **project and instance data** — tasks, requests, projects, clients, docs,
product pages, releases, automations and more. Scripts and other systems call it
with an [API key](/docs/api/keys/).

## What is public, and what is not

The public API is the part of the server covered by the
[compatibility promise](/docs/api/compatibility/). It leaves out what belongs
to a **person** rather than to a project:

- everything under `/api/me/*` (preferences, follows, personal settings);
- mail and calendar;
- the inbox and notifications;
- chat and conversations with Claude;
- credentials (the vault, tokens, second factor).

An API key that calls one of those routes gets
`403` with the code `api_key_not_allowed` (see [Errors](/docs/api/errors/)).

## Base URL and authentication

The base URL is your instance: `https://<your-instance>/api/…`. Every request
carries a bearer token:

```http
Authorization: Bearer stw_key_…
```

- `stw_key_…` is an [API key](/docs/api/keys/): it acts as a service user with
  its own projects and role, and the history shows it as «key &lt;name&gt;».
- `stw_pat_…` is a personal access token (Preferences → Tokens): it acts as
  **you**, with your permissions, and also reaches the personal routes.

The API is meant to be called **from a server**: there is no CORS, so a browser
page on another origin cannot call it.

## The spec

The reference in this section is generated from the frozen copy of the public
spec (OpenAPI 3.1). Download it to generate a client:

```
GET /guide/openapi.json
```

Every operation has a tag (`tasks`, `projects`, `docs`, `releases`, …) and the
schema of what it returns. The server also serves its complete spec at
`GET /api/openapi.json`, which includes the internal routes: those are not part
of the public API and can change without notice.

## Other surfaces

Two surfaces live outside `/api` and have their own authentication:

- `/ingest/:slug` — event ingestion from the SDKs, with the ingestion key in
  the `X-Stubwise-Key` header (see [SDK installation](/docs/sdk/installation/));
- `/webhooks/*` — git webhooks from the providers, with an HMAC signature.
