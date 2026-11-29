---
title: Project settings
description: "Project → Settings, section by section: General, Statuses, Members, AI, Automations, Repositories, Integration, Plugins, Usage, Change log and Archive, with who can read and who can change each one."
---

Every project has a **Settings** entry at the bottom of its sections. It opens
a list of pages, one per section, at `https://DOMAIN/#/p/<code>/settings/<section>`
(`#/p/ACQ/settings` opens **General**).

## Who sees and who changes what

A section you can read but not change is marked **View only**, and a line says
who could change it. The server decides; the app only shows what it allows.

| Section | You see it when | You change it with |
| --- | --- | --- |
| **General**, **Statuses**, **AI**, **Automations**, **Plugins**, **Archive** | you see the project | `project.settings.manage` |
| **Members** | you see the project | `project.members.manage` |
| **Repositories** | `repos.view` | `repos.manage` |
| **Integration** | you see the project | `project.settings.manage` (ingestion key) or `repos.manage` (git webhooks) |
| **Usage** | `project.usage.view` | — (read only) |
| **Change log** | `project.settings.manage` or `project.members.manage` | — (read only) |

Full admins see and change everything. An archived project has no Settings:
see [Archive](#archive).

## General

The project's **Name**, its **Description** (up to 1,000 characters, shown in
All projects and at the top of the Overview) and its **Code**. The code never
changes: it's in every task code, like ACQ-57, and in links people have saved.

- **Workspace** — the workspace the project belongs to, or **No workspace**.
  Changing it changes who sees the project, and the page says how many people
  start or stop seeing it before you save. See
  [Workspaces](/docs/projects/workspaces/).
- **Modules → Docs** — turns the project's Docs (product pages and the
  repositories' documentation) on or off. Turning it off keeps the pages:
  turning Docs back on shows them again. See [Docs](/docs/app/docs/).

## Statuses

The project's task statuses, in order. Each status belongs to a **family**:
**To do**, **In progress** or **Closed**. Views that span several projects
group by family; inside the project you see these names.

- **Add status**, rename a status, change its family, and drag it (or use the
  keyboard: Space to pick up, arrows to move, Space to drop) to reorder.
- One status is marked **New tasks start here**.
- Every project needs at least one status of each family: the last one of a
  family can't be deleted or moved to another family until you add another.
- **Delete** a status that has tasks and Stubwise asks where they go.
  Nothing changes until you **Save changes**.

Under the statuses, **When a task counts as stalled**: after how many days
without any activity a task shows as stalled ("Nobody has touched it for N
days"), separately for **In progress tasks** and for **To-do tasks planned for
a week that has passed** (1 to 365 days).

## Members

Who works on the project, with which role, and what each person can do beyond
it. Full admins can do everything in every project, so they aren't listed.
People who see the project through a workspace are listed with their
workspace role; the **Who to show** filter switches between **All**,
**Members** and **From the workspace**.

- **Add member** — pick a person and a role.
- Click a person to open their panel: their **Role in** the project and
  **What they can do here**, permission by permission, each with where it
  comes from (the role, a department, a workspace, or given by hand).
- Only permissions **given by hand** can be ticked or cleared there; what
  comes from the role or a department changes there.
- **Remove from…** takes the person out of the project, with their role and
  the permissions given to them here.

The rules (you can't give what you don't have, a project always keeps someone
who manages its members, what happens on removal) are in
[Roles and members](/docs/admin/roles-and-members/).

## AI

Which AI account Claude uses for the project's work.

- **Automatic** — Claude uses the instance's accounts in order; when one is at
  its limit, the next takes over.
- A specific **Account** — Claude starts with that one. With **Use only this
  account**, when it is at its limit or off, Claude's new work in the project
  doesn't switch to another account: it starts without one, and the task says
  so. Without it, the instance's other accounts take over.

The account is the one each run starts with: runs already started keep theirs.
The accounts themselves are set up in **Administration → AI** (see
[Configuration](/docs/ai-pipeline/configuration/)); if you can't see them, the
section shows the current account and leaves it as it is.

## Automations

What Claude does on its own in the project, without anyone asking. Rules that
start from events are in the project's **Automations** section (see
[Automations](/docs/app/automations/)).

| Switch | What it does |
| --- | --- |
| **Docs updated every night** | Every night Claude updates the Docs pages touched by new commits and writes the release note. Off: the Docs say they aren't updated. |
| **Daily report** | Every night, a summary of the day's commits in the project's repositories. Off: you can still generate one by hand. |
| **Backlog discovery** | Feedback and feature requests go to the backlog to be gathered and refined, instead of straight to work. |
| **Pulse** | When the project sits still, Claude proposes backlog items to restart from, every 1 to 30 days. It needs backlog discovery. |
| **Weekly brief** | Every Monday, where the project stands, written for people who don't read code. Briefs already written stay when it's off. |

**Correction cap** — how many times (0 to 10) Claude may fix a pull request on
its own when the review asks for changes, before stopping and asking you.
**0** turns the automatic cycle off. Manual corrections are never counted.
See [Automation](/docs/ai-pipeline/automation/).

## Repositories

The project's code repositories: Claude works on them, and the Docs are written
from them. Adding one, its details, webhook, environment files and release
settings are described in [Repositories](/docs/projects/repositories/).

## Integration

How other systems send the project their errors and events.

- **Ingestion key** — with the **DSN** and an **SDK snippet** to copy. The key
  is shown in full only when it's made (when the project is created, or when
  you **Regenerate key…**); afterwards only its last 4 characters show, and
  **Copy** gives the text with the key hidden. Regenerating stops the old key
  at once: every app and system that sends to the project needs the new one.
  See [SDK installation](/docs/sdk/installation/).
- **Inbound webhook** — the address where systems post events, authenticated
  with the ingestion key in the `Authorization` header, with an example
  request. The events reach the project's automations. See
  [Inbound webhook](/docs/integrations/inbound-webhook/).
- **Git webhooks** — per repository, the address the git platform calls on
  every push and its **Secret**. **Configure automatically** in Repositories
  sets both for you; **Regenerate secret…** makes a new one (the platform's
  pushes are refused until the webhook has it).
- **SDK guide** — a step-by-step guide to send the project's errors from an
  app (install, init, test), to **Copy** or **Save as file…** for whoever
  integrates the app.

Regenerating a key or a secret asks you to confirm your identity.

## Plugins

The Claude Code plugins Claude can use when it works on the project. A plugin
enters runs only if you turn it on here; inside it, every skill and hook group
is on unless you turn it off. **Apply recommended preset** turns off the skills
that redo the pipeline's work. Stubwise's base plugin is **Always on**, and a
plugin's own MCP servers are never loaded. Plugins are registered for the whole
instance in **Administration → Plugins**. A change applies from the next
session. See [Plugins](/docs/ai-pipeline/plugins/).

## Usage

What Claude cost in the project over a period (with `project.usage.view`). It
counts only the project's work; the instance's total is in
**Administration → AI → Usage**.

## Change log

Changes to the project's members and settings: who made them, when, and what
changed, filtered by person, type and period. Entries can't be edited or
deleted. The instance's log is in **Administration → Change log**.

## Archive

Archive a project when the work is over. **Archive…** says first what happens:

- the project leaves the rail, All projects, ⌘K, Home and notifications, for
  everyone;
- its members and full admins can still read it, in
  **All projects → Archived**;
- its automations stop and no new Claude work starts; automation runs still
  open are cancelled, with the note "Project archived";
- the SDK on its sites, its Support widget, its inbound API and its git
  webhooks stop working;
- nothing is deleted.

A project can't be archived while Claude is working on it, a release is
running or its Docs are being generated: the dialog lists what's in the way.

From **All projects → Archived**, someone with `project.settings.manage`
**Reopen**s it: it comes back as it was, settings included, for its members.
Automations start again from new events; what happened while it was archived
isn't caught up.

**Delete for good…** is there too, only for a **full admin** and only on an
archived project: you type the code to confirm, and it can't be undone. Its
repositories stay without a project (they can be linked to another one from
**Administration → Repositories**), and so do its servers (in
**Administration → Servers**); the instance's change log keeps a line saying
who deleted it.
