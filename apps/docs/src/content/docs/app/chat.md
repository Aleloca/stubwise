---
title: Chat
description: Channels, direct messages and threads between people — per project and company-wide — with questions, project events, attachments and @Claude.
---

**Chat** is where people talk: project channels, company channels and direct
messages, all in one place. Open it from the rail (`https://DOMAIN/#/chat`),
or from a project's **Chat** section (`https://DOMAIN/#/p/AUD/chat`). They are
the same channels with the same read state: the project section just shows that
project's channels.

`#/chat` opens the last channel you were in. A project's Chat section opens its
**general** channel. A channel has its own address
(`https://DOMAIN/#/chat/<channel>`), and a link to a message opens it in its
channel or thread.

## Kinds of channel

- **The project's general channel.** Every project has one, created
  automatically and named `general`. Everyone who can see the project is in
  it — nobody joins, leaves or is invited by hand — and it can't be renamed,
  archived or deleted.
- **Other project channels**, **open** or **private**. An open channel can be
  found, read and joined by anyone who can see the project.
- **Company channels**, under **Company** in the column, not tied to a project.
  Open ones are visible to everyone. There is none by default: they are
  created by people who have `chat.general.create`.
- **Private channels** — only their members can read the messages. People who
  manage channels in that project (or in the company) can see that the channel
  exists and who is in it, archive or delete it, but **can't read it** — a
  full admin included. A channel's visibility can't be changed after it is
  created.
- **Direct messages**, between 2 and 8 people (you included). A direct message
  exists only for its participants: nobody else can open it, administrators
  included. Starting one with the same people reopens the existing
  conversation. A two-person conversation can't be left; a group one can.

**Archived** channels are read-only: you can read and search them, nobody can
write, react or upload. They leave the column but stay reachable from
**Browse channels** and from search.

## The column

At the top: **New message** (⌘N), **Search messages** (⌘F), **Threads** and
**Mentions**. Then **Channels**, grouped by project (projects you haven't
pinned and with nothing unread fold into **Other projects**), then **Company**
and **Browse channels**, and **Direct messages**.

Unread channels are in bold, mentions show a count, muted channels are dimmed,
and a pencil marks a channel with a draft. The dot on the rail's Chat lights up
only for what is for you — mentions, unread direct messages and new replies in
threads you follow — not for ordinary channel traffic.

**Browse channels** lists the channels you can see (**All**, **Project**,
**Company**, **Archived**), with **Join** on the open ones you aren't in. You
can read an open channel without joining; to write in it, **Join channel**.
**Leave channel** is in the channel's **⋯** menu, with **Undo**.

## Creating a channel

**New channel** (the **+** in the column, the menu of a project group, or ⌘K):

- **Where** — one of your projects, or **Company-wide**;
- **Name** — lowercase letters, numbers and dashes, up to 40 characters,
  unique in the project (or among company channels);
- **Description (optional)**;
- **Visibility** — **Open** or **Private**; a private channel asks whom to
  **Add members** (only people who can see the project).

Creating a project channel needs `chat.channels.create` in that project (the
Project Lead and Developer roles have it). Creating a company channel needs
`chat.general.create`, which every user has by default. See
[Roles and members](/docs/admin/roles-and-members/).

## Channel settings

The channel's **⋯** menu has **Settings**, **Copy link**, **Mark as read** and
**Leave channel**. **Channel settings** has:

- **About** — **Name**, **Description** and **Topic**. Name and description
  can be changed by the channel's creator or by someone who manages channels
  there; the topic by any member.
- **Notifications** — yours only: **All messages**, **Mentions only**, or
  **Muted** (mentions still reach you).
- **Published events** — see [Project events](#project-events-in-channels).
- **Members** — **Add people** and **Remove**. In an open channel any member can
  add people; in a private one only the creator or a manager. A private channel
  can't be left empty, and a manager who isn't a member can't add themselves:
  they ask a member.
- **Archive channel** — by the creator or a manager; members can still read
  and search it. **Unarchive** brings it back.
- **Delete channel** — only by someone who manages channels in that project
  (`chat.channels.manage`, the Project Lead) or, for company channels,
  `chat.general.manage` (full admins). It deletes every message and attachment
  for everyone, can't be undone, and asks you to type the channel name.

## Messages

Write in the composer: Enter sends, Shift+Enter adds a line. A message can be
up to 20,000 characters.

- **@** mentions a person, a department, **@channel** (everyone in the channel)
  or **@Claude**.
- **#** cites a task, request, project, person, doc or Drive file; a code typed
  by hand (`AUD-88`) becomes a link too. Each reader sees a citation as far as
  they can see the object — otherwise just its code.
- **Reply in thread** opens the thread panel. Replies go one level deep. In a
  reply, **Also send to …** posts it into the channel as well.
- **Reactions**: three quick ones on hover, or **Add reaction**.
- **Edit** and **Delete** are for **your own messages only** — there is no
  moderation delete, for admins or Project Leads either. ↑ in an empty
  composer edits your last message, which then shows **(edited)**. Editing
  doesn't notify again, except people newly mentioned, and adding @Claude in
  an edit doesn't call Claude. A deleted message loses its text, reactions and
  attachments; if it had replies, a placeholder stays.
- **Create task** and **Create request** (message **⋯**) open the usual dialog,
  prefilled with the message text and a link back to it; the message then shows
  **Created from this message:** with the code. The normal create permissions
  apply.
- **Mark unread from here** puts later messages back to unread.

A channel is marked read when you reach its bottom; Esc marks it read and
Shift+Esc marks every channel read. Drafts are kept per channel while the app
is open, but not across a reload or on other devices.

## Mentions, threads and notifications

- A direct **@name** always notifies that person (if they can read the
  channel), whatever their channel setting, and makes them follow the thread.
- **@channel** and **@department** notify only members whose setting is **All
  messages**; **Mentions only** and **Muted** switch group mentions off.
- You follow a thread if you started it, replied in it, or were mentioned by
  name. **Threads** lists the threads you follow with replies you haven't read;
  **Follow thread** / **Unfollow thread** are in the thread's menu.
- **Mentions** lists messages that mention you, your department or the whole
  channel.

Mentions reach your inbox and push notifications. Their volume is set per
channel (**Notifications** in channel settings), not in
[notification preferences](/docs/notifications/).

### Questions

A message becomes a **question** when it mentions someone and ends with "?",
or when you choose **Ask for a reply** in the composer's **Message options**.
Each mentioned member gets it in **Decide** on their Home, with **Reply** and
**Ignore**, until they answer, ignore it, or the message is deleted, the
channel archived, or an edit no longer names them. Under the message,
**Asks … for a reply** becomes **Answered**.

## Project events in channels

Project channels can post cards when something happens in the project. Seven
kinds can be switched on or off in **Channel settings → Published events**:
**Release pages**, **Milestones reached**, **Weekly brief** (on by default),
**PRs opened**, **PRs merged**, **New requests** and **Tasks closed**. Company
channels and direct messages don't post events. The creator or a manager can
change the list; others see it read-only.

Every card shows the object's code; its title only to people who can see it.
**People only** in the channel header hides these system messages.

## Attachments

**Attach files** (or drag and drop, or paste) adds up to **10 files of up to
25 MB each** to a message. Allowed types are images (not SVG), PDF, text,
office documents, archives, audio and video; executables are refused. Files
are kept in the instance's storage, not in the Drive, and always download as
files. They are deleted with their message or their channel. Files uploaded
but never sent are removed after 24 hours.

**Attach → From the project's Drive** attaches files that are already in a
Drive, as a **copy**: everyone in the channel gets the file, including people
who join later, and hiding or deleting it in the Drive afterwards doesn't
remove it from messages already sent. So what you can pick depends on where
you write:

- in a **project channel** (the general one, open or private), only files of
  **that project's** Drive;
- in a **direct message**, only files that everyone in it can see;
- in a **company channel**, none (*Drive files go in project channels and
  direct messages, not here*).

Only uploaded files can be copied — not Google Drive files, nor hidden ones —
and each still has to fit the limits above (25 MB, an allowed type).

**Save to Drive** on an attachment copies it into a project's Drive, for files
up to 100 MB, if you can upload there (`drive.upload`): the project of the
channel, or one you choose in direct messages and company channels. See
[Drive](/docs/app/drive/).

## Search

**Search messages** (⌘F) searches every channel **you can read**, archived ones
included — never a private channel you aren't in, even if you manage it, and
never other people's direct messages. It matches message text and attachment
names (at least two characters, every word must appear, accents and case
ignored), newest first.

Filters: **In** (a channel), **From** (a person, or Claude), **Date**, **With
attachments**, **With citations**, **People only**. A search has its own link,
and whoever opens it sees only what they can read. ⌘K also has **Channels**
and **Messages** groups, and **Search all messages for "…"**.

## @Claude in a channel

Writing **@Claude** in a message calls Claude **as you, with your
permissions**. Claude answers in that message's thread, labelled **Claude ·
called by …**, visible to everyone in the channel — the composer warns you.
Claude never answers unless called.

- Claude reads only the thread it was called in, as you can read it, plus what
  it looks up with your permissions. In channels it never reads mail,
  calendar or AI usage.
- Anything that changes something is a **proposal only you can confirm**
  (**Confirm**, **Edit**, **Cancel**); others see it read-only. A sensitive
  change, such as changing a project's members, asks you to confirm your
  identity. A proposal expires after 24 hours or 20 messages in the thread.
- Claude may ask you a question in the thread; only you answer it, and it also
  appears in your **Decide**.
- You can **Stop** it while it works, **Try again** once after a failure, or
  delete its reply (which cancels its open proposals).

If you can no longer read the channel, or it was archived, Claude's proposals
can't be confirmed and nothing is changed. Claude's work counts towards the
instance's monthly budget. See [Claude](/docs/app/working-with-claude/).

## Keyboard

- ⌘N — **New message** (outside Claude, Mail and Calendar, where ⌘N is theirs)
- ⌘F — **Search messages**
- ⌥↑ / ⌥↓ — previous / next channel; ⌥⇧↑ / ⌥⇧↓ — previous / next channel with
  news
- Esc — mark the channel read (closes the thread panel when it's open);
  Shift+Esc — mark all read
- ↑ in an empty composer — edit your last message
