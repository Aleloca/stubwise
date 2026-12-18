---
title: Webhooks for API keys
description: Receive data events from Stubwise, signed, for the projects an API key can see.
---

An API key can have up to **10 webhooks**. Each webhook receives the events it
subscribes to, for the projects the key can see, as JSON in the same shape as
the API's `GET` routes. Webhooks are managed by whoever manages the key, from
the key's page in the app.

## Events

| Event | When | `data` |
|---|---|---|
| `task.created` | A task is created (also one born already closed) | `GET /api/tasks/by-code/:code` |
| `task.updated` | A public field of a task changes | `GET /api/tasks/by-code/:code` |
| `task.deleted` | A task is deleted | `{ id, code, title }` |
| `request.created` | A request is created | `GET /api/requests/:id` |
| `request.updated` | A public field of a request changes | `GET /api/requests/:id` |
| `comment.created` | A comment is written on a task | `GET /api/tickets/:ticketId/comments/:commentId` |
| `comment.updated` | A comment is edited | `GET /api/tickets/:ticketId/comments/:commentId` |
| `comment.deleted` | A comment is deleted | `{ id, taskId }` |
| `doc_page.created` | A documentation page appears | `GET /api/repositories/:repositoryId/docs/pages/:slug` |
| `doc_page.updated` | A documentation page's title or text changes | `GET /api/repositories/:repositoryId/docs/pages/:slug` |
| `doc_page.deleted` | A documentation page disappears | `{ repositoryId, slug, title }` |
| `product_page.created` | A product doc page is created | `GET /api/product-pages/by-code/:code` |
| `product_page.updated` | A product doc page's title, blocks, parent or order changes | `GET /api/product-pages/by-code/:code` |
| `product_page.deleted` | A product doc page is deleted | `{ id, title }` |
| `release.created` | A release is recorded (a merged PR or a push) | `GET /api/releases/:code` |
| `release.note_published` | The release note of a release is written | `GET /api/release-notes/:id` |
| `milestone.created` | A milestone is created | `GET /api/milestones/:id` |
| `milestone.updated` | A public field of a milestone changes, one of its custom field values changes (`customFields`), or its Google folder is linked, renamed or unlinked (`driveFolder`) | `GET /api/milestones/:id` |
| `milestone.deleted` | A milestone is deleted | `{ id, projectId, name }` |
| `decision_request.created` | Someone is asked for a decision on a task | `GET /api/decisions/:id` |
| `decision_request.answered` | The decision request is answered | `GET /api/decisions/:id` |
| `decision_request.withdrawn` | The decision request is withdrawn | `GET /api/decisions/:id` |
| `decision.recorded` | An entry is written in the project's decision log | `GET /api/projects/:projectId/decisions/:decisionId` |
| `decision.updated` | A decision log entry is corrected, or superseded by another (`supersededById`) | `GET /api/projects/:projectId/decisions/:decisionId` |
| `company.created` | A company is added to the project | `GET /api/projects/:projectId/clients/:clientId` |
| `company.updated` | A company's name, roles, owner or folder changes, or it is restored | `GET /api/projects/:projectId/clients/:clientId` |
| `company.archived` | A company is archived (it still exists: `data` has `archivedAt`) | `GET /api/projects/:projectId/clients/:clientId` |
| `webhook.ping` | You press "Test" on the webhook | `{ webhookId }` |

`data` is built **when the event is delivered**, by calling the `GET` route as
the key: it has the same shape as the API, and it only contains what the key
can read at that moment. Deleted objects carry a small snapshot taken when
they were deleted. Updates that change nothing public (a page view, a counter)
send nothing.

`company.*` events are about the project's companies (clients, suppliers,
partners), which the API calls `clients` and `clientId`. A change to a
company's **contacts** sends no event: contacts are visible only to people who
manage the project. A read-only key (the Viewer role) gets `contacts: null`;
they can be read only with the token of a person who manages the project.

Adding or removing a link between two tasks (parent, "blocked by", related)
sends a `task.updated` with `changes: ["links"]` to **both** tasks (a task's
`links` lists the links it starts; for the other task, what changed is what
points to it, such as its `blockedBy`). When a
blocking task is closed or reopened, the tasks it blocks get **no** event of
their own: their `blockedBy` is computed when you read them, so work it out
from `links` and the statuses you already have, or read the task again.

Documentation events need `docs.view` in the project. If the key loses access
to a project (removed from its scope, lower role, revoked), pending deliveries
for it are skipped: nothing is sent.

## The request

Stubwise sends a `POST` with `content-type: application/json` and this body:

```json
{
  "id": "3b9e…",
  "type": "task.updated",
  "occurredAt": "2026-12-07T10:15:00.000Z",
  "projectId": "8f1c…",
  "changes": ["statusId", "assigneeId"],
  "data": { "code": "ACQ-42", "title": "…" }
}
```

- `id` is the **event**: the same event can be delivered more than once (a
  retry, or a "Resend" from the app). Deduplicate on `id`.
- `changes` is present on `*.updated` events: the API fields that changed. If
  the same object changes again before the first delivery is sent, the two
  sets of changes are merged into one delivery.
- One change in Stubwise is **one event per object**: if a single operation
  touches the same object several times (a task and its links created
  together, several custom fields saved at once), you get one event, with the
  `changes` merged; an object created in that operation gets only its
  `*.created` (`decision.recorded` for the decision log). This holds also for a
  webhook subscribed **only** to `*.updated`: it does not get the changes made
  in the operation that created the object. If you want every change,
  subscribe to the creations too.
- The order of events is **not guaranteed**.
- New event types and new fields may appear: ignore what you don't know.
- People you can't see appear as placeholders (`hidden-1`, `hidden-2`…)
  instead of their id, with no name. A placeholder is **not an identity**: it
  holds only inside one response, and every webhook delivery (and every page
  of the [bulk read](/docs/api/bulk/)) starts again from `hidden-1`. Don't
  store it and don't compare it across responses: show it as "someone you
  can't see".

Headers:

| Header | Value |
|---|---|
| `x-stubwise-event` | The event type |
| `x-stubwise-delivery` | The delivery id (different for each delivery, also for a resend) |
| `x-stubwise-signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256>` |
| `user-agent` | `Stubwise-Webhooks/1` |

## Verify the signature

The signature is an HMAC-SHA256 of `"<t>.<raw body>"` with the webhook's
secret (`whsec_…`, shown once when you create or regenerate it). Compute it on
the **raw** body, before parsing the JSON, compare in constant time, and
reject a `t` older than 5 minutes.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

export function verifyStubwise(rawBody, header, secret, now = Date.now()) {
  const match = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(header ?? "");
  if (!match) return false;
  const [, t, v1] = match;
  if (Math.abs(now / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${rawBody}`).digest("hex");
  return timingSafeEqual(Buffer.from(expected), Buffer.from(v1));
}
```

## Delivery and retries

- A delivery succeeds on any `2xx` answer, within 10 seconds.
- On failure Stubwise retries after 1 minute, 5 minutes, 30 minutes, 2 hours,
  5 hours, 8 hours and 8 hours (about 24 hours in all), then gives up. A `410
  Gone` stops the retries at once.
- If a webhook keeps failing (at least 10 failures in a row and no `2xx` for
  24 hours), it is **turned off** and the person who set it up is notified.
  Turning it back on in the app resets the count.
- The app shows the deliveries of the last 30 days, with status code, duration
  and error, and lets you resend one.

## The URL

- Only `https://` on port **443**, with a public host name or address.
- Stubwise resolves the name itself and never connects to private, loopback,
  link-local or metadata addresses, also if the name starts resolving there
  later.
- **Redirects are not followed**: a `3xx` answer counts as a failure.
- Changing the URL, creating a webhook, and seeing or regenerating its secret
  require confirming your identity in the app.
