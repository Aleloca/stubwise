---
title: Mail and Calendar
description: Your Gmail and Google Calendar inside Stubwise — reading, writing, proposals you decide next to the email, meetings, and who sees what.
---

**Mail** and **Calendar** are two destinations on the left rail of the app.
They show your own Gmail and Google Calendar, kept in step with Google, and
Stubwise reads what arrives to suggest work for your projects: a task, a
request, a comment, a decision, a milestone. A suggestion is a **proposal**,
and nothing happens until someone decides it.

Both are **personal**. You see only your own mailboxes and calendars: there is
no shared mailbox, and no role — administrators included — that lets one
person read another person's mail.

## Before you start: connect your Google account

Mail and Calendar need a Google account connected to Stubwise. Your instance
first needs a Google app registered by an administrator (see
[Google Workspace](/docs/integrations/google-workspace/)); until then the
connection page says **Google isn't set up on this instance yet.**

There are two ways in, and they lead to the same mailboxes:

- **Preferences → Account → Google mailboxes** (`https://DOMAIN/#/preferences/account`):
  **Connect a mailbox**, pick the **Workspace** if there is more than one, and
  continue on Google.
- The profile menu → **Google account**, or **Connect Google account** on the
  empty Mail or Calendar page.

The dialog tells you what you are agreeing to: Stubwise reads the subject and
body of the emails in that mailbox and sends them to the AI analysis provider
configured on this instance, to suggest tasks and requests. Then you grant
consent on Google's own screen. Keep every requested permission ticked: if
you leave some out, the connection either fails with **Permissions left out**
or works with less (see [Permissions](#permissions-google-asks-for) below).

The connection is refused, with a reason, when:

- the Google account is not on one of the Workspace's domains (**Wrong
  domain**) — a personal `@gmail.com` account can't join a company Workspace;
- the mailbox is already connected to a different Stubwise account
  (**Mailbox owned by someone else**): that person has to disconnect it first.

In the **desktop app** the consent happens in your system browser. When Google
is done, the browser lands on a short Stubwise page (`/#/desktop-google`) that
sends you back to the app with **Open Stubwise**; the app then re-reads your
mailboxes to confirm the connection.

### Managing a mailbox

In **Preferences → Account → Google mailboxes** each mailbox shows whether it
is connected and when it last synced, and offers:

- **Proposals** — a switch. Off, the mailbox is still read and shown in Mail
  and Calendar, but its emails and events no longer turn into proposals.
  Proposals that colleagues share with you still reach you. Turning it back
  on does not produce proposals for mail that arrived while it was off.
- **Reconnect** — repeats the consent, for example after access was revoked
  on Google or when Stubwise asks for new permissions (**Reconnect to give
  Stubwise the new permissions**).
- **Disconnect…** — Mail and Calendar stop showing that address. Mail already
  received and proposals already made stay. It is the same Google account
  your Drive uses, so the Google folders you linked to projects stop updating
  too (see [Drive](/docs/app/drive/)).

Nobody else can disconnect your mailbox, administrators included.

## Mail

Open **Mail** from the rail (`https://DOMAIN/#/mail`). The page has three
parts.

**The column on the left**:

- **All mail**, **Important** and **No project**;
- **Mailboxes** — one row per connected mailbox, with its sync state, and
  **All mailboxes** when you have more than one;
- **Projects** — the projects your mail of the last 90 days is about, most
  recent first (**Show all** for the rest);
- **Google account** at the bottom.

**The list of conversations.** Mail is listed by **conversation**, not by
single message: one row per exchange, newest first. A row tells you who is in
it, how many messages it holds, the subject, the project, a due date if the
email has one (**Due today**, **Overdue**), and whether there is something
for you (**2 to decide**, **Analysing…**, **Analysis failed**, **Draft**).
High-importance conversations carry an "Important" mark; low-importance ones
are dimmed. Importance filters, it never reorders.

At the top of the list: **Search mail** (⌘F), the **Importance** and
**Project** filters, and **Clear filters**. The status line under them says
how fresh the list is (**Updated 2 min ago · Refresh**).

**The reading pane** shows the whole conversation, message by message, with
**Reply**, **Reply all**, **Forward** and a **⋯** menu (**Open in Gmail**,
**Mark as unread**, **Repropose**, **Copy link**). Quoted text is folded
(**Show quoted text**); long conversations fold older messages into
"N earlier messages".

Stubwise keeps the **last 90 days** of mail. Older mail is on Gmail (**Open
Gmail** at the bottom of the list).

### Read and unread follow Gmail

Opening a conversation marks it as read — after a second on it, not while you
scroll past with the keyboard — and Stubwise marks it read **on Gmail too**.
**Mark as unread** does the same in reverse. Stubwise changes the state only
after Gmail accepts it; a mailbox connected before this permission existed
asks you to **Reconnect** first.

### Staying in step with Google

Every mailbox is synced in the background, every few minutes. **Refresh**
asks for a sync right away. When the data is older than five minutes the
status line says it **may be behind Gmail** and offers **Refresh now**. If the
connection has expired, a banner says so — new mail isn't arriving and you
can't send from that address — with **Reconnect**; what Stubwise already had
stays readable.

### The original message

By default you read the **clean text** of each message. When a message has an
HTML version, **Show original** opens it inside an isolated frame:

- the HTML is cleaned on an allowlist — scripts, forms, embedded objects and
  `javascript:` links never survive — and the frame can't run scripts or
  reach the rest of the page;
- **remote images are blocked** until you click **Show images**, so a sender
  can't learn when you opened the message. The choice holds for that message,
  that time only.

**Show text** goes back to the clean text.

### Attachments

A message's attachments are listed under it. Clicking one opens it in Gmail:
Stubwise doesn't keep attachments, only their name and type.

**Save to Drive** (on the attachment, when the conversation is about a single
project) puts the file in that project's [Drive](/docs/app/drive/), where the team finds
it with everything else. Stubwise fetches it from Gmail at that moment, with
the mailbox's account, and the Drive is the only place it's kept. Only the
owner of the mailbox can do it — never an administrator — and only with
`drive.upload` in the project. Files over 100 MB can't go in the Drive.

In the Drive it becomes a file like the others, which Claude can read and
cite — but its content comes from whoever sent the email, outside your team,
just like the email itself.

Messages marked **Earlier in the conversation · Stubwise didn't make
proposals from this message** came in as context for the rest of the
exchange: they are there to be read and never produce a proposal.

### Writing

**Reply**, **Reply all** and **Forward** open the composer at the bottom of
the conversation; **New email** (⌘N in Mail) starts a new one.

- **Drafts are Gmail drafts.** They are saved as you type and you find them in
  Gmail too. If a draft was changed in Gmail meanwhile, Stubwise doesn't
  overwrite it silently: it tells you and offers **Keep mine**.
- **From** lets you pick one of your Gmail aliases. Your Gmail signature is
  added under the text.
- **Attach** uploads from your computer, or takes files **From the Drive** of
  a project (up to 10 files and 25 MB per email). A file uploaded to Stubwise
  is sent as a copy; a Google Drive file is sent as a **link**, and recipients
  need access on Google to open it.
- **Ask Claude** writes a draft for you from the conversation, optionally
  following a hint ("tell them it slips to Thursday"). Claude only writes
  text in the composer: it never saves or sends anything, and you choose
  whether to **Replace** your text or **Add below**. There is a daily limit
  on Claude drafts.
- **Send** waits **10 seconds** before the email goes out: **Undo** in that
  window always stops it. A failed send is never retried on its own — you
  choose **Retry** or **Edit**.

### Keyboard

With the focus in the list or the reading pane (never inside a text field):
↑/↓ or J/K to move between conversations, Enter to go into the pane, Esc to
come back, N/P for the next/previous message, O to open or close a message,
R/A/F to reply, reply all and forward, U to mark as unread.

## Proposals from your mail

Stubwise reads incoming mail with the analysis model and, when an email asks
for something, puts a **proposal** right under the message it came from. The
same card appears in **Decide** on your Home and in your inbox, with **Open
email** for whoever has the email.

A proposal is **for one project** and lists one or more changes, each as a
line you can read:

- **Create task in AUD: "…"** (with assignee and due date);
- **Create request in AUD: "…"**;
- **Update AUD-88: due …**, **Comment on AUD-88: "…"**;
- **Record decision in AUD: "…"**;
- **Create milestone in AUD: "…"**.

**Show what Stubwise read** opens the text the model read to make it.

### Deciding

- **Confirm** carries out every change; with several lines you can untick
  some and **Confirm 2 of 3**.
- **Edit** opens a line in place so you can fix the title, description,
  assignee or date before confirming; **Reset** goes back to what was
  proposed. Your edits apply only to your confirmation.
- **Already done** is for work that already happened: it carries out the
  same changes, but everything is created **already closed** — the task done,
  the milestone completed, the request archived. With several lines it reads
  **Already done: 2 of 3**. It's recorded in the project's decision log, and
  the project's product documentation still learns about it, but nothing
  born closed starts an [automation](/docs/app/automations/) or posts in the
  [Chat](/docs/app/chat/). Like **Confirm**, the first person who decides
  closes it for everyone. It's also the way to clear a proposal about a
  meeting that is already past.
- **Ignore** closes it without doing anything.
- **Move to another project** (in the card's **⋯**) when it landed on the wrong
  project.
- **Repropose** on a message whose analysis failed, or whose proposal was
  ignored by mistake, sends it back to the model.

Each change needs its permission **in the project**: `tickets.create` for a
task, `backlog.edit` or `backlog.create` for a request, `tickets.edit` for an
update or a milestone, `tickets.comment` for a comment, `decisions.record` for
a decision. If you don't have it, the card says so — **You can't create tasks
in AUD. Hand it to the project and someone who can will decide.** — and
offers **Hand to the project** instead of **Confirm**. A handed proposal
reaches the people of the project who can confirm all of it; they see the
text Stubwise read, never your email.

When a task would go to someone who isn't in the project, the line says
**not in AUD** before you confirm. At confirmation Stubwise asks whether to
add them as a **Contributor** (only if you have `project.members.manage`
there, and after re-confirming your identity), to **Choose someone else**, or
to **Leave unassigned**. It is all or nothing: if adding the person fails,
nothing is created.

When Stubwise isn't sure which project an email is about, the card asks
**Which project is this about?** with a few candidates. Picking one analyses
the email again for that project. If the right project isn't among them,
**Another project…** lists the other projects you can see: picking one works
the same way, and the proposal comes back once Stubwise has read the email
for that project. **Nothing to do** closes the card without doing anything,
like **Ignore**. A proposal from the calendar offers only its candidates.

### Shared proposals

A proposal belongs to the **email**, not to a mailbox: everyone on it —
sender, recipients and people in copy, never blind copy — who is a person on
Stubwise and can see the project gets the **same proposal**. The card says
**Also for …**, and the first person who decides closes it for everyone — the
others see **Confirmed by …**, **Ignored by …**, **Handed to the project by
…** or **Marked as already done by …**. If someone decided while you had it
open, the card tells you nothing was created twice, and your edits are
dropped.

A recipient who hasn't connected their mailbox still gets the proposal, with
the excerpt Stubwise read, but never the email itself. An administrator gets
it only as a recipient, like anyone else.

### Which emails become proposals

Every email you **receive** is read by the analysis model — once per email,
even when several colleagues got it. There are no mail rules and no
exclusion lists to maintain: the model itself tells a request from a
newsletter. Newsletters, notifications and personal mail stay in the list
without a project and without proposals (**Not about any of your
projects**).

- **The project** is chosen among the projects of the people on the email:
  the ones where at least one of them is a member. An email with no such
  project still gets read, for its importance, but proposes nothing. When
  the model can't tell between a few projects, you get **Which project is
  this about?** (above).
- **One proposal per request, not per message.** Of a conversation, Stubwise
  reads the latest email with the rest as context, so a five-email thread
  gives one proposal, not five. When the conversation already has a proposal
  waiting, a new email either updates it — the old card closes and a
  rewritten one takes its place — or, when it asks for something else, adds a
  second proposal. A card that a later email replaced says **No longer to
  decide: it expired, or a later email replaced it.**
- **Your own messages are context.** Mail you send, and the earlier messages
  of a conversation that came in with it, are there to be read (**Earlier in
  the conversation**) and never produce a proposal.
- **Only from now on.** Connecting a mailbox, or turning its **Proposals**
  back on, doesn't make proposals from mail already received.
- **An email can also close work.** When a later email in the conversation
  says that something is done, Stubwise can close the task, request or
  proposal it came from, or ask you first. See
  [Closing what's done](/docs/app/closures/).

The analysis has no tools and no access to files: it reads the text,
proposes, and Stubwise's own code checks every proposal against real data
(the project, the assignee, the task it names, the date) before anyone sees
it. There are daily and per-sync limits on how many emails a mailbox sends to
the model, and the instance's monthly AI budget applies.

## Calendar

Open **Calendar** from the rail (`https://DOMAIN/#/calendar`). Choose **Day**,
**Week** or **Month**, move with **Today** and the arrows, or jump from the
mini-month in the column. The column also lists your **Calendars** (one per
connected mailbox, each can be hidden) and your **Recurring series**. Times are
shown in your time zone.

Stubwise reads your primary calendar from **30 days back to 60 days ahead**.
Outside that window the grid says so (**Days after … aren't read from
Google**) instead of looking empty.

Selecting an event opens its detail: time, **Join Google Meet**, guests and
their answers, place, description, reminders, **Open in Google Calendar**, and
the **Project** of the event — **Suggested by Stubwise** or **Set manually**,
and you can **Change** it. A project you can't see is never shown to you.

### Answering, creating, changing

- **Going?** — answer **Yes**, **Maybe** or **No**, optionally with a note
  that goes with your answer.
- **New meeting** — title, date and time, guests, **Add Google Meet**,
  project, description, reminders, then **Send invitations**. Under
  **Availability**, **Find a time** looks for a slot free for everyone
  between 8 and 20. Stubwise can schedule up to the end of its 60-day window;
  for later dates use Google Calendar.
- **Edit**, **Delete** and dragging an event to a new time are only for
  events **you organize**. For an event someone else organizes you can only
  change your answer.
- On a recurring event you choose **This event** or **All events in the
  series**.

Every change goes to Google first, and Stubwise shows it only after Google
accepts it. If the event changed in Google Calendar meanwhile, you get **This
meeting changed in Google Calendar. Reload it and try again.**

**Availability of colleagues.** When you organize a meeting you see whether
each colleague is free or busy, from the calendars connected to Stubwise.
This is the one place where someone else's calendar shows up for you, and it
is only busy intervals: never a title, a place, a guest or any other detail.
Guests outside the team show **Availability unknown**.

### Recurring series

A normal meeting produces no proposal. A recurring series can, but every
series starts **Off**. Select an occurrence and open **Series settings**:

- choose the **Project** first;
- the **Action**: **Create a milestone**, **Open a request**, or **Just remind
  me**;
- **Days ahead** (0–30, default 2): how long before each date the proposal
  arrives;
- **Act automatically**: creates it without asking you. It never starts
  Claude's work.

Only one proposal per series is open at a time. **Past or declined dates
never become proposals.**

### Proposals from the calendar

Besides series, an upcoming event that Stubwise recognizes as a deadline can
propose something; it is decided from its card like a mail proposal. A past
event, or one you declined, never becomes a proposal.

## Meetings

**Prepare.** An event with a project has a **Prepare** section in its detail:
**Recent email** with you about the project, **Last meetings** on the project
and what came out of them, and **Project status** (the same numbers as the
project's Overview). The mail part is yours only, so two people at the same
meeting see different cards.

**Recorded meetings.** When Google Meet's notes (the email from Gemini) reach
your mailbox, Stubwise reads the meeting document with your account and shows
a **Meeting summary** — marked as **Generated by Stubwise from the transcript** —
and **Tasks from this meeting**, with proposals to decide. The summary and its
proposals are visible to **the people invited to that meeting**, whatever
their answer, and to nobody else: not a project member who wasn't invited,
not an administrator. Someone who received a forwarded copy without being in
the meeting sees **The summary and the transcript are visible only to the
people who were in the meeting.** The summary is narrative and never goes
into the project's decision register. Reading the document needs the Google
Drive permission: without it, **Reconnect**.

## On the Home

Two Home blocks come from here: **Important email** (unread high-importance
conversations) and **Upcoming** (your next meetings, with **Join**). Mail
proposals waiting for you are in **Decide**. See [Home](/docs/app/home/).

Search (⌘K) has a **Mail** group: it finds conversations, from your own
mailboxes only, and mail never goes into the search's recent items.

## Privacy

- **Only you see your mail.** Every read is filtered on the mailbox owner;
  a shared proposal reaches only recipients of that email who can see the
  project, and an administrator gets it only if they were a recipient too.
- **Mail proposals never go to outgoing webhooks.** A proposal from your
  mailbox reaches you — inbox and push notifications — and nobody's shared
  channel.
- **The subject and body of analysed emails go to the AI analysis provider**
  configured on this instance (**Administration → AI**), and nowhere else.
- **Stubwise writes to Google only when you act**: marking read or unread,
  saving a draft, sending, answering or changing an event. No background job
  writes to your mailbox or calendar, and Claude never sends an email.
- **Email text stays out of the logs**; diagnostics carry message ids, not
  content.
- **Retention**: fully handled mail is deleted after 90 days by default
  (`GMAIL_RETENTION_DAYS`, self-hosting only); open proposals are kept.
- **Tokens**: Stubwise keeps only an encrypted refresh token per mailbox and
  asks Google for a short-lived access token when it needs one.

## Permissions Google asks for

When you connect, Google asks for these permissions:

| Permission | What Stubwise does with it |
|---|---|
| Read, compose and send Gmail (`gmail.modify`) | read your mail, keep read and unread in step, save drafts, send |
| Read your calendars (`calendar.readonly`) | show your calendar |
| Edit events (`calendar.events`) | answer invitations, create and change meetings |
| Read Google Drive (`drive.readonly`) | your Drive files in projects, meeting documents |

Reading mail and calendar is required. If a mailbox lacks one of the others —
for example a mailbox connected before they existed — it still works, and
Stubwise says what it can't do until you **Reconnect** (mark mail as read or
unread, create or change your meetings, use your Google Drive files and
meeting notes).
