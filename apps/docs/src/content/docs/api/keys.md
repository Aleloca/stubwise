---
title: API keys
description: Create, scope, rotate and revoke the keys that call the Stubwise API.
---

An API key (`stw_key_…`) is how a script or another system calls the
[Stubwise API](/docs/api/). Behind every key there is a **service user**: what
the key does shows up in the history and in the change log as
«key &lt;name&gt;», never as a person.

## Where keys live

- **Administration → API keys**: every key of the instance.
- **Project settings → API keys**: the keys that can see that project.

You can manage a key only if you could grant everything it has yourself: its
projects, its project role and its instance role. Nobody gains permissions by
creating a key.

## What a key can do

- **Projects**: a list of projects, or **all projects** (including the ones
  created later).
- **Project role**: the role the key has in each of those projects — the same
  roles as for people (see [Roles and members](/docs/admin/roles-and-members/)).
- **Instance role**: separate from the projects; empty means no instance
  permissions. A key can never be a full admin.

A key is not a member: it is not assignable, it does not follow tasks, it does
not receive notifications, and it cannot log in to the app.

**A key for an app that signs people in.** An app that acts as people uses
[Sign in with Stubwise](/docs/api/sign-in/) for that, and a key only to receive
[webhooks](/docs/api/webhooks/): give it just the app's project and the
**Viewer** role, so it can read what the webhooks deliver and nothing else.
See [Reading a whole project](/docs/api/bulk/#a-key-and-a-sign-in-why-an-app-needs-both).

## The secret

The secret is shown **once**, when you create or regenerate the key: copy it
then. Creating and regenerating ask you to confirm your second factor.

- **Expires**: optional; an expired key stops working.
- **Regenerate**: a new secret, same key and same history; the old secret stops
  working at the next request.
- **Revoke**: the key stops working at the next request. Its history stays.

## Rate limit

Each key has a limit of **600 requests per minute** by default; whoever manages
the key can change it (up to 6000). Over the limit the API answers `429` with
the code `rate_limited` and a `Retry-After` header with the seconds to wait.
The limit is kept in memory by the server process: a restart resets it.
