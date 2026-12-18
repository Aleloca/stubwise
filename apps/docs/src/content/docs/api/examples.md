---
title: Examples
description: Common calls to the Stubwise API with curl — tasks, docs, releases.
---

The examples use two shell variables:

```sh
STUBWISE=https://your-instance.example.com
KEY=stw_key_…
```

Responses are shortened to the fields that matter here; the reference (in the
menu, **API → Reference**) has every field.

## Tasks

List the tasks of a project (filters are comma-separated lists of ids):

```sh
curl -s "$STUBWISE/api/tasks?projectIds=<projectId>" \
  -H "Authorization: Bearer $KEY"
```

```json
{
  "items": [
    {
      "id": "…",
      "ticketId": "…",
      "code": "ACME-42",
      "title": "Export invoices as CSV",
      "type": "feature",
      "statusId": "…",
      "priority": "medium",
      "assigneeId": null,
      "plannedWeek": "2026-W50",
      "projectId": "…"
    }
  ],
  "truncated": false
}
```

Other filters: `statusIds`, `assigneeIds`, `milestoneIds`, `clientIds`,
`types`, `priorities`, `text` and a period (`periodField`, `periodPreset` or
`periodFrom`/`periodTo`).

Update a task — move it to another status and plan it for a week:

```sh
curl -s -X PATCH "$STUBWISE/api/tasks/<ticketId>" \
  -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "statusId": "<statusId>", "plannedWeek": "2026-W51" }'
```

Every field of the body is optional: what you leave out stays as it is. The
response is the updated task, in the same shape as an item of the list.
`plannedWeek` is an ISO week (`2026-W51`), or `null` to unplan.

## Milestones, phases and decisions

A milestone with its custom fields, then a phase task with a project task
type, dates and a "blocked by" link:

```sh
curl -s -X POST "$STUBWISE/api/milestones" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "projectId": "<projectId>", "name": "Spring launch" }'

curl -s -X PATCH "$STUBWISE/api/milestones/<milestoneId>/fields" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "values": [{ "key": "priority", "value": "high" }] }'

curl -s -X POST "$STUBWISE/api/tasks" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "projectId": "<projectId>", "title": "Artwork", "type": "activity", "taskTypeId": "<taskTypeId>", "milestoneId": "<milestoneId>" }'

curl -s -X PATCH "$STUBWISE/api/tasks/<ticketId>" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "startDate": "2027-01-25", "dueDate": "2027-02-05" }'

curl -s -X POST "$STUBWISE/api/tickets/<blockerId>/links" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "targetTicketId": "<ticketId>", "kind": "blocks" }'
```

While the blocking task is open, moving the blocked one (or one of its
subtasks) to a started or closed status answers `409 blocked_by_open`.

Ask someone for a decision on a task, and record the outcome in the project's
decision log:

```sh
curl -s -X POST "$STUBWISE/api/tasks/<ticketId>/decisions" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "askedOfId": "<userId>", "question": "Approve the budget?", "options": ["Approved", "Not approved"] }'

curl -s -X POST "$STUBWISE/api/projects/<projectId>/decisions" -H "Authorization: Bearer $KEY" \
  -H "Content-Type: application/json" \
  -d '{ "title": "Budget approved", "decision": "We go ahead with the chosen supplier" }'
```

To read all of it back in a few calls, see
[Reading a whole project](/docs/api/bulk/).

## Documentation

The documentation spaces of a project (one per repository):

```sh
curl -s "$STUBWISE/api/projects/<projectId>/docs/spaces" -H "Authorization: Bearer $KEY"
```

```json
[{ "repositoryId": "…", "name": "acme-web", "slug": "acme-web", "pageCount": 37, "lastGenerationAt": "2026-12-06T02:14:00.000Z" }]
```

The page tree of a repository, then one page by its slug:

```sh
curl -s "$STUBWISE/api/repositories/<repositoryId>/docs/tree" -H "Authorization: Bearer $KEY"
curl -s "$STUBWISE/api/repositories/<repositoryId>/docs/pages/<slug>" -H "Authorization: Bearer $KEY"
```

A tree item has `id`, `slug`, `title`, `kind` (`technical`, `functional`,
`product`, `manual`, `releases`) and `parentId`; a page adds its `body` in
Markdown and the commit it was written from (`commitSha`).

The product pages of a project:

```sh
curl -s "$STUBWISE/api/projects/<projectId>/product" -H "Authorization: Bearer $KEY"
```

```json
{ "projectId": "…", "pageCount": 12, "pages": [{ "id": "…", "code": "…", "title": "Billing", "parentId": null, "excerpt": "…" }] }
```

## Releases

The releases of a project, then one release by its code:

```sh
curl -s "$STUBWISE/api/projects/<projectId>/releases" -H "Authorization: Bearer $KEY"
curl -s "$STUBWISE/api/releases/<code>" -H "Authorization: Bearer $KEY"
```

```json
{
  "code": "…",
  "title": "Invoices as CSV",
  "repositoryName": "acme-web",
  "prUrl": "https://github.com/acme/acme-web/pull/118",
  "mergedAt": "2026-12-05T16:40:00.000Z",
  "mergeSha": "…",
  "note": { "title": "…", "body": "…" }
}
```
