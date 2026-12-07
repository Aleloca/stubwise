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
