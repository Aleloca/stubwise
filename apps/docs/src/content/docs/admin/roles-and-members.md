---
title: Roles and members
description: "Who can see which project and do what in it: permissions, the ready-made roles, custom roles, project members, permissions given by hand, departments that give permissions, and the rules that keep access from growing by accident."
---

Stubwise decides what each person can do from **permissions**, grouped into
**roles**. There are two levels:

- **Instance roles** apply to the whole installation. Every person has exactly
  one, set on their page in **Administration → People**.
- **Project roles** apply inside a project. A person sees a project only if
  they are a **member** of it or are in a [workspace](/docs/projects/workspaces/)
  that contains it, and their role there decides what they can do.

The server is the only authority: every page and every API call checks the
permission it needs, and the app only shows the buttons the server says you
can use. A project you can't see doesn't show up anywhere — not in lists,
search, notifications or Claude's answers — and opening its link answers "not
found", exactly as if it didn't exist.

## Permissions

Permissions have stable English keys. You don't need to remember them: the
role editor shows each one with a label and a description, grouped by area,
with a search field.

**Instance permissions** — about the installation as a whole:

| Permission | What it allows |
| --- | --- |
| `instance.full_admin` | Everything, on every project. See below. |
| `projects.create` | Create projects (the creator becomes the project's Project Lead). |
| `users.invite` | Invite people. |
| `users.manage` | Change instance roles, reset passwords and two-step verification, change sign-in emails, deactivate people, link git and Bitbucket identities. |
| `users.view_all` | See every person on the instance, not only the people in their projects. |
| `roles.manage` | Create, change and delete instance and project roles. |
| `departments.manage` | Create departments, choose who's in them and what they give. |
| `workspaces.manage` | Create workspaces and choose which projects are in them. |
| `changelog.view` | Read the whole change log. |
| `settings.manage` | Instance settings: AI models, automation, budget and language, storage. |
| `ai_providers.manage` | The AI accounts Claude works with. |
| `git_accounts.view`, `git_accounts.manage` | See, or manage, the git accounts the repositories use. |
| `plugins.manage` | The plugin registry. |
| `integrations.manage` | Google Workspace and outgoing webhooks. |
| `mail_admission.view` | See which emails may become proposals. |
| `monitor.view`, `monitor.manage` | See, or manage, monitored servers. |
| `servers.ssh.manage` | Choose who can open a terminal on monitored servers. |
| `usage.view` | What Claude costs across the instance. |
| `instance.status.view` | See the instance status. |
| `people.activity.view` | See what each person did, day by day, across projects. |
| `claude.public.view` | Read the conversations with Claude that others made public. |
| `chat.general.create`, `chat.general.manage` | Open, or manage, chat channels that don't belong to a project. |
| `automations.general.manage` | Manage the general automations (without a project) and decide their runs. |

**Project permissions** — valid only in the projects the person can see:

| Permission | What it allows |
| --- | --- |
| `project.settings.manage` | The project's settings (see [Project settings](/docs/projects/settings/)). |
| `project.members.manage` | Add and remove members, change their role and extra permissions. |
| `project.usage.view` | What Claude costs in the project. |
| `tickets.view_all` | See every task (otherwise: only the tasks you opened or requested). |
| `tickets.create`, `tickets.edit`, `tickets.comment` | Open, edit, comment on tasks. |
| `tickets.moderate` | Delete other people's comments and attachments. |
| `planning.others` | Move other people's tasks in Planning. |
| `runs.start` | Hand a task to Claude. |
| `plans.approve` | Approve or reject Claude's plan. **Without it, every run you start waits for someone who has it.** |
| `release.merge` | Merge pull requests from [Releases](/docs/app/releases/). |
| `corrections.request` | Ask Claude to change a pull request it opened. |
| `prs.adopt` | Let Claude take over a pull request someone else opened. |
| `agent_sessions.intervene` | Write to Claude, or stop it, while it works. |
| `backlog.view_all`, `backlog.create`, `backlog.edit` | See every request (otherwise: only your own), open requests, edit and refine them. |
| `decisions.record` | Write into the project's decision log. |
| `docs.view`, `docs.edit`, `docs.generate` | Read, edit and (re)generate the project's Docs. |
| `repos.view` | See code, the code graph, pull requests and Claude's sessions. |
| `repos.manage` | Add and configure repositories, environment files, webhooks. |
| `environments.manage`, `widget.manage` | Manage environments and the support widget. |
| `credentials.create`, `credentials.edit`, `credentials.share` | Add credentials to the project's [vault](/docs/app/vault/), edit them and replace their passwords, share them. |
| `chat.channels.create`, `chat.channels.manage` | Open, or manage, the project's chat channels. |
| `drive.upload`, `drive.manage`, `drive.history` | Upload to the project's drive, manage any file in it, see who opened each file. |
| `automations.manage` | Create, change and pause the project's automations. |
| `support.manage` | Manage Support conversations. |
| `servers.operate` | Ask Claude to act on the project's servers. No ready-made role has it. |

### Full administration

`instance.full_admin` is special: it includes every permission, instance and
project, on **every** project. Full admins are implicit members of every
project — they don't appear in a project's Members or in a workspace's People,
but they see every project, can be assigned its tasks and receive its
notifications.

There must always be at least one full admin: Stubwise refuses any change (a
role change, editing or deleting a role, deactivating someone) that would leave
none.

## The ready-made roles

Seven roles come ready (presets). Their names are in English and aren't
translated. You can rename and edit them like any other role.

| Role | Level | What it contains |
| --- | --- | --- |
| **Admin** | instance | `instance.full_admin` |
| **User** | instance | No administration: only the instance-wide reads and conveniences everyone has — see everyone, see git accounts, see mail admission rules, read public Claude conversations, open general chat channels. |
| **Project Lead** | project | Every project permission except `servers.operate`. Project Lead also lets people see everyone's activity across projects. |
| **Developer** | project | Everything except approving plans, merging, project settings, members, credentials, planning other people's tasks, managing channels, managing the drive and its history, and managing automations. |
| **Contributor** | project | Read the Docs, open tasks and requests, comment, upload to the drive. Sees only their own tasks and requests. |
| **Viewer** | project | Every "view" permission, no writing. |
| **Legacy Member** | project | What a "member" could do before roles existed. |

**Admin** and **User** can't be deleted: Stubwise needs them for people invited
without an explicit role. The other roles, presets included, can be deleted
once nobody uses them.

### Coming from the old maintainer/operator roles

When roles were introduced, every maintainer became **Admin**, and every
operator became **User** plus a member of every existing project as **Legacy
Member** — so nobody gained or lost anything on the day of the switch. From
there, remove people from the projects they don't need, give each one a role
that fits better (Developer, Contributor, Viewer), and delete Legacy Member
when nobody uses it any more.

## Creating and editing a role

**Administration → Roles** (needs `roles.manage`) lists **Instance roles** and
**Project roles** separately, with how many people (or memberships) use each.

1. Choose **New instance role** or **New project role**, give it a **Name**
   (unique) and pick what to **Start from** (**Empty** or an existing role) —
   or use **Duplicate** in a role's **⋯**.
2. Tick its permissions in the role's page.
3. **Save role**. Before saving, the page says how many people the change
   affects (**Who?** lists them), and warns you if you have the role and would
   lose a permission.

Editing a role changes it at once for everyone who has it. **Delete…** works
only when nobody has it any more: give those people another role first.
Roles never apply to Claude: Claude can work but doesn't decide, whatever is
ticked.

## Project members

**Project → Settings → Members** lists who works on the project, with their
role. You read it as a member; changing it needs `project.members.manage` in
that project.

- **Add member** — pick a person and a **Role**.
- **Change a role** — open the person and pick another in **Role in …**.
- **Give a permission by hand** — in the person's panel, **What they can do
  here** lists every permission with its source: the role, a department, a
  workspace, or **Given by … on …**. Only the ones given by hand can be ticked
  or cleared there; the others change where they come from. A permission given
  by hand counts exactly like one of the role.
- **Remove from …** — the person stops seeing the project right away (unless
  they're in a workspace that contains it), and their role and the permissions
  given to them there go too.

When someone loses access to a project, nothing is rewritten: their
notifications for that project stop showing for them (and stay for everyone
else), tasks stay assigned to them and are marked "assignee without access",
and any decision waiting for them can still be taken by anyone else with the
permission.

A project created by someone has no members except its creator (as Project
Lead): add the people who need it, or put it in a workspace.

## Departments

**Administration → Departments** (needs `departments.manage`) groups people
across projects. A department has a name, a color, its **People** and, as an
option, **Extra permissions in projects**: project permissions its people get
in **every project they can see** — as members or through a workspace. A
department never makes anyone a member and never makes a project visible.

The permissions a person ends up with in a project are the union of their role,
the permissions given to them by hand, their workspace role and their
departments' extra permissions. Adding a permission to a department, or a
person to a department that gives permissions, asks you to confirm your
identity.

Deleting a department keeps its people; if tasks have it as their department,
Stubwise asks where to move them. The default department can be renamed but not
deleted.

## Inviting people with their roles

From **Administration → People → Invite someone** (needs `users.invite`) you
set, in the same invite, the **instance role** and the projects and workspaces
the person joins, each with its role. See
[Administration](/docs/admin/#inviting-someone).

## You can't give more than you have

To keep permissions from growing by accident, one rule applies to everyone who
isn't a full admin: you can **give** something only if you have it yourself, in
the same place.

- Assigning a role, inviting with a role, giving a permission by hand: every
  permission it includes must be one **you** have (in that project, for a
  project role).
- Editing a role so that it gains a permission: you must have it in every
  project where the role is used.
- A department's extra permissions, or a person joining a department: you must
  have them in every project of the department's people. A person joining a
  project brings their department's permissions, so those count too.
- A workspace role: you must have it in every project of the workspace.

Otherwise the choice is greyed out with the reason, and the server refuses with
an "escalation" error naming what you lack.

**Taking away** asks for nothing beyond the management permission: whoever has
`users.manage`, `project.members.manage`, `roles.manage` or
`departments.manage` can change anyone, including someone with more
permissions. Two limits remain: you can't change your own instance role or
deactivate yourself, and a project always keeps someone who can manage its
members besides the full admins.

A full admin is never limited by these rules.

## Claude, tokens and the MCP

A personal access token (Claude Code, the MCP server, scripts) acts with the
permissions of the person who created it. Claude, in the app, acts **as you**:
it can only do what you could do yourself. Claude has no role, department or
workspace of its own.
