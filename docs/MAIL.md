# Lined Mail

Staff get one address, `<local>@<domain>`, and a mailbox at `/mail`. They can
read, send and delete. Only staff accounts (the staff flag, `is_admin`) can use
it: the page and every `/api/mail` route refuse anyone else. Mail between two
staff accounts is delivered by this server. Mail
to the wider internet leaves through the same provider that sends account
verification mail. Mail from the internet arrives through a webhook.

Code: `server/mailbox.ts` (routes), the mailbox helpers at the end of
`server/db.ts`, and `src/mail/MailPage.tsx` (the page).

## Addresses

- A staff account claims one address, once. A second claim is refused, so an address
  already given out keeps working.
- The local part is 3 to 32 characters: letters, digits, dot, dash, underscore.
  It starts with a letter or digit, and two dots in a row are refused.
- Names the team keeps are refused: `admin`, `postmaster`, `abuse`, `support`,
  `no-reply`, `security` and the rest of the list at the top of
  `server/mailbox.ts`.
- The domain is `lineddots.win`. It is a constant in `server/mail.ts`, not a
  variable, because the site has only one mail domain.

## What works with no extra setup

- Claiming an address.
- Sending to another staff account, and reading it on the other side.
- Inbox, Sent, unread count, delete.
- Every read and delete is scoped to the signed-in account, so no staff member
  can open or remove another member's message.
- A guest answers `401 login_required`; a signed-in account without the staff
  flag answers `403 staff_only`. The inbound webhook has its own secret check.

## Outside mail out

Only one variable is needed:

```
RESEND_API_KEY=re_...
```

Mail leaves from `Lined <no-reply@lineddots.win>` by default. Set `MAIL_FROM`
to use another sender:

```
MAIL_FROM="Lined <no-reply@lineddots.win>"
```

Either way, the sender's domain must be verified at Resend.

Without them, sending to an outside address answers `503 mail_not_configured`
and the page says "Sending outside Lined is not set up yet." Nothing is lost: the
message is not stored in Sent either.

## Outside mail in

The server cannot listen for SMTP: hosting blocks port 25. A provider that
accepts inbound mail for the domain calls this endpoint instead:

```
POST https://lineddots.win/api/mail/inbound
x-lined-mail-secret: <MAIL_INBOUND_SECRET>
{ "to": "alice@lineddots.win", "from": "someone@example.com",
  "subject": "Hello", "text": "The body" }
```

Rules:

- Without `MAIL_INBOUND_SECRET` the route answers `404`, so an unconfigured
  deployment has no writable endpoint.
- A wrong or missing header answers `401`.
- Mail for an address nobody claimed answers `200 {"delivered":false}` and is
  dropped, the way an SMTP server accepts and discards. A sender cannot use this
  to learn which addresses exist.
- `subject` is cut to 200 characters and `text` to 20 000. The body is stored as
  text and shown as text, never as HTML.

Setup, once the domain's MX record points at the provider:

1. Add the MX record the provider gives you for `lineddots.win`.
2. Add the `TXT` records it asks for (SPF, DKIM, and DMARC at `_dmarc`) so
   outside mail is not filed as spam and your outbound mail passes.
3. Turn on the provider's inbound webhook and point it at the URL above.
4. Put a long random value in `MAIL_INBOUND_SECRET` on the web service.

The inbound shape above is the minimum this server needs. A provider that posts
another shape needs a small change in `server/mailbox.ts`: read its fields and
pass `to`, `from`, `subject` and `text` to the same insert.

## Limits

- 30 sends per account per 10 minutes, and 60 per address per 10 minutes.
- Subject 200 characters, body 20 000. A longer subject is cut, not refused.
- No attachments, no threads, no forwarding, no drafts.
