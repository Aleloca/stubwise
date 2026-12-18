---
title: Reading a whole project
description: Read a project in a few calls (definitions, companies, milestones, decision requests, tasks) and keep it in sync with webhooks.
---

An app that keeps its own copy of a project (its views, its totals, its
timeline) reads the project **in bulk** once, then keeps it up to date with
[webhooks](/docs/api/webhooks/).

```sh
curl "$STUBWISE/api/projects/$PROJECT/bulk" -H "Authorization: Bearer $TOKEN"
```

It works with an [API key](/docs/api/keys/) and with the token of an app that
[signs people in](/docs/api/sign-in/): you get exactly what the key, or the
person, can see in that project. A project you can't see answers `404`, as one
that does not exist.

## The response

```json
{
  "asOf": "2027-01-04T09:00:00.000Z",
  "first": {
    "project": { "id": "…", "name": "…", "code": "…" },
    "statuses": [],
    "taskTypes": [],
    "fieldGroups": [],
    "companies": [],
    "milestones": [],
    "decisionRequests": { "items": [], "truncated": false }
  },
  "tasks": [],
  "nextCursor": "eyJuIjoxMDAwfQ"
}
```

Every section has the same shape as its own route:

| Section | Same as |
|---|---|
| `project` | `GET /api/projects/:projectId` |
| `statuses` | `GET /api/projects/:projectId/statuses` |
| `taskTypes` | `GET /api/projects/:projectId/task-types?archived=include` |
| `fieldGroups` | `GET /api/projects/:projectId/fields?archived=include` |
| `companies` | `GET /api/projects/:projectId/clients?archived=include` (contacts only if you manage the project) |
| `milestones` | `GET /api/milestones?projectId=…` (with custom fields and Google folder) |
| `decisionRequests` | `GET /api/decisions?projectId=…`, newest first, but up to **2000** here (`truncated: true` says there are more) |
| `tasks` | `GET /api/tasks`, with type, parent and links, start and due dates, `blockedBy` and custom fields |

`GET /api/decisions?projectId=…` gives at most **500** requests, the bulk read
2000 with `truncated`. There is no way yet to page further back than that: a
project with more decision requests sees only the newest ones. Requests that
change later still arrive through the `decision_request.*` webhooks.

People you can't see appear as placeholders (`hidden-1`, `hidden-2`…)
instead of their id, with no name. A placeholder is **not an identity**: it
holds only inside one response, and every page of the bulk read and every
webhook delivery starts again from `hidden-1`. Don't store it and don't compare
it across responses: show it as "someone you can't see".

Custom field values carry the **confirmed** value and only the **signal** that
a draft exists (for example one written by Claude). The draft itself is read
from `…/fields/drafts`.

The decision log is not in the bulk read: read it from
`GET /api/projects/:projectId/decisions`, 200 entries at a time, passing
`before=<id of the last entry you got>` for the next page.

## Pages

- The first page (no `cursor`) has `first` and the first tasks. The next pages
  have only `tasks`.
- Tasks come by **number**, ascending. `limit` is 1000 by default, 2000 at most.
- Pass `nextCursor` as `cursor` to get the next page. It is `null` on the last
  page. A cursor you did not get from Stubwise answers `400 invalid_cursor`.

## Staying in sync

Each page is consistent in itself (the milestones and the tasks of a page are
from the same moment). Between pages, other people keep working. To end up
with a correct copy:

1. **Turn on the webhook first**, with the events you need (tasks, milestones,
   decision requests, decision log, companies).
2. **Then read** all the pages.
3. **Apply every event** you received since step 1, also those that arrived
   while you were reading.

This is safe because a webhook's `data` is the object **as it is when the
event is delivered**: applying an event twice, or late, gives the same result.
A task changed after you read its page arrives as a `task.updated`; a task
created meanwhile is either on a later page or arrives as a `task.created`.
The same goes for the decision log you page with `before`: an entry recorded
meanwhile with a decision date in the past can land behind your cursor, and
reaches you as a `decision.recorded`.

A task's `links` are the links it **starts**: a parent lists its subtasks
(`parent`), a blocking task lists the tasks it blocks (`blocks`). The links
that point **to** a task are in the other tasks' `links`: with the whole
project in hand, you have both sides.

`blockedBy` is computed when a task is read. When a blocking task is closed,
the tasks it blocks get no event: work it out from `links` and the statuses
you have, or read the task again.

## A key and a sign-in: why an app needs both

An app that acts **as the people who use it** signs them in with
[Sign in with Stubwise](/docs/api/sign-in/): what they do shows up with their
name, and they can only do what they are allowed to. Those tokens belong to
people and expire; webhooks need a receiver that is not a person and does not
log out. So such an app has **two** credentials:

- an **OAuth app** (registered by an admin) for the people, to read and write
  as them;
- an **API key** for the webhooks: the admin creates it in **Administration →
  API keys**, with only the app's project and a **read-only** role (Viewer), and
  adds a webhook to it with the events above. The key never writes: everything
  people do goes through their own token.

The bulk read works with either.
