---
title: Errors
description: The shape of an error response, the codes you can rely on, and the generic ones.
---

Every error response is JSON with at least two fields:

```json
{ "code": "not_found", "message": "Not found" }
```

- `code` is **stable**: write your error handling against it.
- `message` is in English and meant for humans: it can change at any time.

An error can carry more fields: `statusCode` and `error` (the HTTP status and
its name) on many of them, and some routes add their own (for example the
fields a request is missing). Ignore those you don't need.

## Validation

A request that doesn't match the schema of the route answers `400` with the
code `FST_ERR_VALIDATION`. The `message` names the place of the first problem,
like `body/<field> …` or `querystring/<param> …`.

## Generic codes

| Status | `code` | When |
| --- | --- | --- |
| 400 | `bad_request` | A malformed request that isn't a validation error. |
| 401 | `unauthorized` | Missing, wrong, expired or revoked token. |
| 403 | `forbidden` | The key (or person) lacks the permission for this action. |
| 403 | `api_key_not_allowed` | The route is not part of the public API (it belongs to a person). |
| 404 | `not_found` | The thing doesn't exist — **or** it exists but the key can't see it. |
| 404 | `route_not_found` | No route with that method and path (a wrong method is a `route_not_found` too). |
| 409 | `archived` | The project is archived: reopen it first. |
| 429 | `rate_limited` | Over the key's rate limit; wait the seconds in `Retry-After`. |
| 500 | `internal_error` | Something broke on the server; the details are only in its log. |

A project (or a task, a page…) you can't see answers exactly like one that
doesn't exist: `404 not_found`. This is deliberate — the API does not tell
whether something you can't see exists.

Errors raised by the HTTP layer itself (a body too large, a wrong
`Content-Type`) keep the framework's code, which starts with `FST_ERR_`.
Routes also have codes of their own for their own rules (for example a status
change that isn't allowed).
