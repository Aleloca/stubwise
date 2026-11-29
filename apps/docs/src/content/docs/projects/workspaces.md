---
title: Workspaces
description: "Group projects by client or area: who sees a workspace's projects, workspace roles and per-project roles, inviting people, moving projects and what each change does to access."
---

A **workspace** groups **projects** for **visibility**: the people in a
workspace see all of its projects, with their workspace role. Group projects by
client or by area, and invite an account manager to the workspace instead of
adding them to each project by hand.

Workspaces and [departments](/docs/admin/roles-and-members/#departments) are
two different things that live side by side: a workspace groups projects and
makes them visible; a department groups people and can give them extra
permissions, but never makes a project visible.

## The rules

- A project is in **at most one** workspace. A project outside every workspace
  works as always: its members and the full admins see it.
- A person in a workspace sees every project in it — including projects added
  later — with their **workspace role**. The workspace role is a **project
  role** (the same roles as in **Administration → Roles**, presets included).
  When you invite someone, the role starts at the lowest one, **Viewer**.
- A person can also be a **member** of a single project in the workspace, with
  their own role there. Permissions **add up**: in each project a person has
  the union of their workspace role, their project role and permissions given
  by hand, and their departments' permissions. **A role in a single project can
  only add**, never take away what the workspace gives. To give someone less on
  one project, take them out of the workspace and add them to the projects one
  by one.
- Full admins see every project, so they are never listed in a workspace.
  Claude is never in a workspace.

## In All projects

The column of **All projects** (`https://DOMAIN/#/projects`) lists
**Workspaces**, each with the number of its projects you can see, and **No
workspace** at the bottom for projects outside every workspace. Clicking one
filters the page (`#/projects?workspace=<slug>`, the slug made from its name): the title becomes the
workspace's name, with how many projects and people it has. The tabs show only
its projects, plus a **People** tab.

You see a workspace if you see at least one of its projects, or if you're in
it. Counts and lists show only the projects and people you can see.

## Who can change workspaces

- **Create, rename, delete** a workspace: `workspaces.manage` (an instance
  permission that no preset has; full admins have it).
- **Put a project in a workspace, take it out or move it**: `workspaces.manage`
  **and** `project.members.manage` in that project (a move is judged on the
  project too).
- **Invite a person, change their workspace role, remove them**:
  `workspaces.manage` **and** `project.members.manage` in **every** project of
  the workspace.

You can't give a role whose permissions you don't have in every project of the
workspace: such a role is greyed out with the reason. A project always keeps
someone who can manage its members besides the full admins: a change that
would leave one without is refused, and says which project.

Changes that give access to someone (inviting a person, raising their role,
putting a project in a workspace that has people) ask you to confirm your
identity.

## Creating a workspace

**+** next to **Workspaces** (or **New workspace** from ⌘K) asks for a **Name**
and, optionally, the **Projects** to put in it. A project already in another
workspace shows "in … — moves here"; a project whose members you don't manage
is greyed out. You can also create it empty and add projects later.

The workspace's **⋯** (in the column or in the page's header) has **Rename**,
**Add projects…** and **Delete…**.

### Every change says who it affects

Before you save, putting a project in a workspace, moving it, taking it out or
deleting the workspace says how many people **will start seeing** or **will
stop seeing** each project, with **Who?** to list them. People who are members
of a project, and full admins, keep seeing it.

- **Taking a project out** — the people who saw it only through the workspace
  lose it; its members keep it with their own role.
- **Deleting a workspace** — its projects stay, in **No workspace**; the
  people who saw them only through the workspace stop seeing them. Nothing
  else is deleted.

You can also choose a project's workspace from **Project → Settings →
General → Workspace**, and when creating a project (**New project →
Workspace**, already set if you create it from a workspace's page).

## People in a workspace

The **People** tab lists the people in the workspace with their workspace role
and, below each, the roles they have in single projects ("+ Developer in
MEE"). Deactivated people are at the bottom.

- **Invite to …** — pick a person who already has an account and a **Role**;
  the dialog says how many projects they will see. Full admins can't be
  invited: they already see everything. To invite someone who has no account
  yet, **Invite someone new to the instance** opens the invite of
  **Administration → People** with the workspace already in it (see
  [Administration](/docs/admin/)).
- Click a person to open their panel: their **Role in** the workspace, and
  **In each project** their effective role with where it comes from
  ("— from the workspace", "— member of MEE"). A project's row opens that
  person in the project's **Members**, which is where a per-project role is
  changed.
- **Remove from …** says what stays: the projects they stop seeing and the ones
  where they remain a member. A box, off by default, also removes them from
  the projects where they have their own role.

Invited people get a notification that they joined the workspace. Removing
someone changes what they can see right away, without rewriting anything:
their tasks stay assigned to them.

## Where a permission comes from

Wherever Stubwise explains access, the workspace is named as a source:

- in **Project → Settings → Members**, a person has one row even with two
  sources ("Developer · Viewer from …"), and their panel says why they see the
  project;
- in **Administration → Who can?**, "What can … do in …" says whether the
  person sees the project as a member, through a workspace, or both;
- on a person's page in **Administration → People**, each project shows its
  role and any role from a workspace, and a **Workspaces** part lists their
  workspaces.

The workspace changes (created, renamed, deleted, projects added or removed,
people added, changed or removed) are recorded in the change log; adding or
removing a project is also recorded in that project's log.
