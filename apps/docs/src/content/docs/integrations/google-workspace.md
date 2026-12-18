---
title: Google Workspace
description: Create the internal OAuth app your organization needs, and register it under Administration → Google Workspace, so people can connect Gmail, Calendar and Google Drive.
---

Stubwise can show each person's **Gmail** and **Google Calendar** inside the
app, turn what arrives into proposals, and bring **Google Drive** files into
projects (see [Mail and Calendar](/docs/app/mail-calendar/) and
[Drive](/docs/app/drive/)). Nothing is read until two things happen, in this
order:

1. an administrator **registers a Google app** in Stubwise — the *internal*
   OAuth app of your organization (this page);
2. each person **connects their own Google account**, from **Preferences →
   Account** or from the profile menu → **Google account**, with Google's
   consent screen.

:::caution[One OAuth app per organization, created by you]
Stubwise does **not** ship a Google client of its own: a self-hosted instance
gets its own OAuth app, created in **your** Google Cloud project, so the
credentials and the data never leave your organization. The app is of type
**Internal**: only accounts of your Workspace can grant it consent, and Google
does **not** require the verification that public apps go through.
:::

## What you need

- A Google **Workspace** (not a personal Gmail account): the *Internal* app type
  only exists inside an organization.
- Access to the [Google Cloud Console](https://console.cloud.google.com/) with
  permission to create a project and OAuth credentials.
- The `integrations.manage` permission in Stubwise (a full admin has it).

## 1. Create (or pick) a Google Cloud project

In the Google Cloud Console, use the project picker in the top bar and choose
**New Project**. Name it something recognizable — `stubwise-integration` — and
create it. Everything below happens inside that project; keep it selected.

## 2. Enable the APIs

Go to **APIs & Services → Library** and enable:

- **Gmail API**
- **Google Calendar API**
- **Google Drive API** — Stubwise reads Google Drive files for project Drives
  and meeting notes. Without it, the rest works but those parts fail.

Enabling only some of them makes part of the integration fail later, so enable
all of them now even if you only care about email today.

## 3. Configure the OAuth consent screen as *Internal*

Go to **APIs & Services → OAuth consent screen**:

1. Choose the **Internal** user type. This is the important choice: an internal
   app is limited to accounts of your Workspace and needs no Google review.
2. Fill in the app name (for example `Stubwise`), the support email and the
   developer contact email. These are what people see on the consent screen.
3. On the **Scopes** step you do not have to pre-declare anything: Stubwise
   requests its scopes when someone connects. For the record, they are the ones
   shown under **Scopes** in Stubwise's dialog (step 5):

   ```
   openid
   email
   https://www.googleapis.com/auth/gmail.modify
   https://www.googleapis.com/auth/calendar.readonly
   https://www.googleapis.com/auth/calendar.events
   https://www.googleapis.com/auth/drive.readonly
   ```

   What they allow:

   - `gmail.modify` — read mail, keep read and unread in step with Gmail, save
     drafts and send email. It does **not** allow deleting mail permanently.
   - `calendar.readonly` and `calendar.events` — read calendars, answer
     invitations, create and change meetings.
   - `drive.readonly` — read Google Drive files: Stubwise never changes them.

   Stubwise writes to Google only when a person acts in the app (marks a
   conversation as read, saves a draft, sends, answers or changes an event).
   No background process writes to a mailbox or a calendar.

## 4. Create the OAuth client

Go to **APIs & Services → Credentials → Create credentials → OAuth client ID**:

1. Application type: **Web application**.
2. Name: anything, for example `Stubwise server`.
3. Under **Authorized redirect URIs** add exactly the URI that Stubwise shows
   in the dialog of step 5, under **Authorized redirect URI**:

   ```
   {publicUrl}/api/me/google/callback
   ```

   `{publicUrl}` is your instance's public URL (`PUBLIC_URL`). Use **Copy**
   rather than typing it: Google compares the redirect URI **character by
   character**, and a missing `https://`, an extra trailing slash or the wrong
   host all produce the same `redirect_uri_mismatch` error at consent time.

   There is one redirect URI for the instance, and it serves the browser and
   the desktop app alike: when someone connects from the desktop app, the
   consent opens in the system browser, comes back to this URI, and then to a
   short Stubwise page (`https://DOMAIN/#/desktop-google`) that sends them back
   to the app. Nothing else needs registering for the desktop app.

4. Create, then copy the **Client ID** and the **Client secret**.

## 5. Register the app in Stubwise

Open **Administration → Google Workspace** (`https://DOMAIN/#/admin/google`)
and choose **Add an app**:

- **Name** — how you want to see it in the list, for example the company name.
- **Email domains** — the email domains of your Workspace (`acme.com`,
  `mail.acme.com`); press Enter or a comma after each one. A domain can belong
  to one app only.
- **Client ID** and **Client secret** — the two values from step 4.

The dialog also has a **How to set it up in Google Cloud** section with the
**Authorized redirect URI** and the **Scopes** to copy. Saving asks you to
confirm your identity again. The new app appears in the list with its domains,
the end of its secret and how many mailboxes are connected.

:::note[The domains are a boundary, not a label]
When someone connects a Google account, Stubwise checks its domain against
this list and **refuses** anything outside it (**Wrong domain**). This is what
keeps a personal `@gmail.com` account out of a company Workspace. If someone
reports that connecting fails with a wrong domain, the missing entry is
almost always here.
:::

## 6. Let people connect

Registering the app connects nothing by itself: it only makes the option
available. Each person connects their own account — see
[Mail and Calendar](/docs/app/mail-calendar/#before-you-start-connect-your-google-account).
A mailbox is always personal: only its owner reads its mail, and only its
owner can disconnect it. Administrators can't see or disconnect someone
else's mailbox.

## The service account for milestone folders

Milestone folders (see [Drive](/docs/app/drive/)) are created by a **service
account of the instance**, not by anyone's mailbox. It's optional: without it,
people can still link folders by hand.

1. In the Google Cloud project, **create a service account** and a **JSON
   key** for it. Don't enable domain-wide delegation: Stubwise never uses it.
2. Enable the **Google Drive API** in the same project.
3. In **Administration → Integrations → Google**, under **Service account**,
   paste the JSON key. Stubwise checks it with Google before saving it, keeps
   it encrypted and never shows it again: you see the account's email and
   when it was set.
4. In Google Drive, add the service account's email to the **shared drive**
   that holds the projects' folders, as **Content manager**. The service
   account sees only the shared drives you add it to.

Setting or removing the key asks you to confirm your identity again, like the
other secrets of the instance.

## Maintenance

From the **⋯** menu of an app:

- **Edit…** — change the name, the domains or the client ID. Adding a domain
  doesn't affect connected mailboxes. A domain that connected mailboxes still
  use can't be removed: the dialog says who uses it.
- **Replace secret…** — paste a new client secret after creating it in the
  Google Cloud Console. People who already connected a mailbox stay connected.
  It asks you to confirm your identity again.
- **Delete…** — afterwards no one can connect a mailbox on its domains. It is
  refused while mailboxes are still connected: each person disconnects their
  own in **Preferences → Account**.

When Stubwise starts asking for a new permission (as happened when sending
mail, calendar changes and Google Drive arrived), existing mailboxes keep
working with what they have, and each person is invited to **Reconnect** to
grant the rest.

## Security notes

- The **client secret is encrypted at rest** with the instance encryption key
  and is never returned by the API: the interface only shows its last
  characters.
- Stubwise stores **no access token**: for each mailbox it keeps only the
  encrypted refresh token and obtains a short-lived access token when it needs
  one. A database dump without the encryption key gives access to no mailbox.
- Disconnecting a mailbox revokes Stubwise's access on Google (best effort).
