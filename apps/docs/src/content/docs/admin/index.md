---
title: Administration
description: "Administration, section by section: People and invites, Departments, Roles, the change log, Who can?, AI, Git accounts, Plugins, Google Workspace, Storage, Outgoing webhooks, Servers, Repositories and Instance status — and who sees each one."
---

**Administration** gathers what concerns the whole instance rather than a
single project. Open it from your profile menu at the bottom of the rail: the
entry is called **Administration** if you manage something, and **People**
otherwise (it then opens the same pages read-only). Each section has its
address, `https://DOMAIN/#/admin/<section>`.

You see only the sections you have a permission for; a section you can read but
not change says so. The sections, in the order of the column:

| Group | Section | You see it with |
| --- | --- | --- |
| Access | **People** | everyone |
| | **Departments** | `departments.manage` |
| | **Roles** | `roles.manage` |
| Records | **Change log** | `changelog.view`, or `project.settings.manage` / `project.members.manage` somewhere (you then see the changes to what you manage) |
| | **Who can?** | everyone |
| Instance | **AI** | `ai_providers.manage` or `settings.manage`; `usage.view` for its Usage tab alone |
| | **Git accounts** | `git_accounts.view` or `git_accounts.manage` |
| | **Plugins** | `plugins.manage` |
| | **Google Workspace** | `integrations.manage` |
| | **Storage** | `settings.manage` |
| | **Outgoing webhooks** | `integrations.manage` |
| Across projects | **Servers** | `monitor.manage` |
| | **Repositories** | `repos.manage` in at least one project |
| | **Instance status** | `instance.status.view` |

Full admins see everything. Permissions and roles are explained in
[Roles and members](/docs/admin/roles-and-members/).

## People

Everyone on the instance: where they work and what they can do. Filter by
name or email, **Department**, **Role** and **Status** (**Active**,
**Invited**, **Deactivated**). Without `users.view_all` you see only the people
you share a project with.

### Inviting someone

**Invite someone** (needs `users.invite`) asks for:

- the **Email**;
- the **Instance role** — leave the default (**User**) for most people;
- **Projects**, each with a role (**Add a project**), and **Workspaces**, each
  with a role (**Add a workspace**): they join them when they accept. You can
  offer only projects and workspaces where you manage members, and only roles
  whose permissions you have there.

**Create invite** (after confirming your identity) shows the **invite link**,
`https://DOMAIN/#/register/<token>`, **once**: Stubwise doesn't send emails, so
send it yourself. It expires in 7 days. Whoever opens it completes the sign-up
and gets what the invite promised — re-checked against the inviter's
permissions at that moment: a project the inviter could no longer give is
dropped. An invite is listed under **Invited**; open it to see what it offers
or **Revoke invite**. To send a new link, revoke the invite and make another.

On a fresh instance, the first person to register on the setup page becomes
the first full admin (**Admin** role).

### A person's page

Click a person to open their page:

- **Instance role** — **Change…** (needs `users.manage`; you can't change your
  own);
- **Projects** — each project with its role and where extra permissions come
  from, **Edit** to open them in that project's Members, **Add to a project**;
- **Departments** and **Workspaces**;
- **Linked identities** — **Git emails** (the author emails the person commits
  with; Stubwise suggests authors seen in commits but not linked) and the
  **Bitbucket username**. They attribute commits and Bitbucket activity to the
  person; an identity belongs to one person only;
- **Vault** (full admins) — the person's Macs that open the vault, with
  **Remove…** (see [Vault](/docs/app/vault/));
- **Security log**.

The **⋯** menu (with `users.manage`) has:

- **Reset password…** — creates a single-use link,
  `https://DOMAIN/#/reset-password/<token>`, valid for 24 hours, shown once:
  send it yourself. Any earlier link stops working, and using it signs the
  person out everywhere.
- **Reset two-step verification…** — the person is signed out everywhere and
  sets it up again at the next sign-in; their access tokens keep working. See
  [Two-factor sign-in](/docs/app/two-factor/).
- **Change email…** — changes the sign-in email now, without a confirmation
  link; sessions and two-step verification stay.
- **Deactivate…** — the person can't sign in, their sessions and access tokens
  are deleted, the invites they sent and are still pending are revoked, and
  they disappear from the people you can assign or invite. You can reassign
  their open tasks in the same dialog; tasks left with them show
  "(deactivated)". **Reactivate** brings back projects and roles as they were,
  but not the old tokens. You can't deactivate yourself, nor the last full
  admin.

These actions ask you to confirm your identity, are recorded in the change log
and send the person a security alert. Anyone with `users.manage` can do them on
anyone — a full admin included: giving `users.manage` gives that power.

## Departments and Roles

**Departments** group people across projects and can give them extra
permissions; **Roles** decide what people can do. Both are described in
[Roles and members](/docs/admin/roles-and-members/).

## Change log

Every change to access and settings: who made it, when, and what changed,
filtered by **Person**, **Project** (or **Instance only**), **Type** and
**Period**. Changes Claude made for someone are marked, with a **Made with
Claude** filter. Entries can't be edited or deleted. Each project also has its
own log in **Project → Settings → Change log**.

## Who can?

Two questions, answered with the reasons:

- **Who can…** do an action in a project (or on the whole instance) — for
  example *Who can approve a plan in ACQ?* — lists the people, each with why:
  their role, a permission given by hand, a department, a workspace, full
  administration;
- **What can… do** a person in a project — every permission they have there,
  and where it comes from. **Also show what … can't do** adds the rest.

You only see the projects and people you can see.

## AI

The accounts Claude works with, the models it uses, when it starts on its own
and how much it can spend, in five tabs: **Providers**, **Models**,
**Automation**, **Budget & language** and **Usage** (cost per day and per
project, run counts, tokens). See [Configuration](/docs/ai-pipeline/configuration/)
and [Automation](/docs/ai-pipeline/automation/).

When the monthly AI budget is used up, new Claude work waits until someone
raises it or the month changes, and the app says so where it matters.

## Git accounts

The credentials Stubwise uses to read and write your repositories. See
[Repositories](/docs/projects/repositories/#git-accounts-come-first).

## Plugins

The registry of Claude Code plugins Claude can use: public git repositories
pinned to a commit. Each project then chooses which of their skills and hooks
to use (**Project → Settings → Plugins**). See
[Plugins](/docs/ai-pipeline/plugins/).

## Google Workspace

The Google apps that let people connect their Gmail and Calendar, one or more
email domains each. See [Google Workspace](/docs/integrations/google-workspace/).

## Storage

Where uploaded files are kept — Drive files and message attachments — in any
**S3-compatible** bucket: **Endpoint**, **Region**, **Bucket**, **Access key
ID** and **Secret access key** (encrypted at rest, never shown again: you can
only **Replace** it). **Check connection** tests it, and the **Attachments**
switch turns uploads on or off for everyone. Until storage is set up, or when
the last check failed, nobody can upload files; files already uploaded stay
where they are.

## Outgoing webhooks

Messages sent to chat channels or endpoints when something happens in any
project, each webhook with its own address, format and events. See
[Notifications](/docs/notifications/).

## Servers

Every monitored server on the instance, in every project. A server joins a
project through one of its environments. See [Monitoring](/docs/monitoring/).

## Repositories

The repositories of the projects you can see, and those left without a project
when their project was deleted. See
[Repositories](/docs/projects/repositories/#removing-a-repository).

## Instance status

What Stubwise is doing right now, in the projects you can see, refreshed every
10 seconds:

- **Queues** — per project, what is running, waiting or failed. Someone with
  `project.settings.manage` in the project can **Pause** its queue: work
  already running finishes, new Claude work (task runs, corrections, pull
  request reviews, server analyses and fixes, automation steps that use
  Claude) waits, and everyone in the project reads "Queue paused by …".
  Asking Claude isn't affected. **Resume** starts the waiting jobs in the order
  they arrived.
- **Work** — what's running, waiting or failed in the last 7 days, filtered by
  status, project and type. Failed work of a task can be put back in the queue
  (with `project.settings.manage` in its project).

Stubwise only changes its own queue here: nothing restarts a server, a worker
or a deploy.
