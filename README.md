# TFH Automation

The Discord bot of Transport for Helsinki. It runs on an Android phone through
Homedroid Deploy.

## What it does

- `/ping` — answers with an embed that shows the round trip and the API latency.
- `/admin` — an embed panel. Under it, one dropdown, **More admin actions**, does
  both jobs. **Change bot status** shows online, idle and do not disturb.
  **Change rotating presence** opens a form with one status message per line. It
  needs **Manage Server**.
- When a member joins, the member waits 3 minutes with no access, then the bot
  adds the role `1580361242751672470`.
- After a restart, the bot checks members again and gives the role to the ones
  that already waited.
- When the bot starts, it sends an embed to the channel `1580366913958187079`.

## Rules for answers

- Every answer is an embed.
- Never a private (ephemeral) embed.
- Every embed footer is `TFH Automation | HH:MM | requested by <user>`.

## Run it

```sh
npm install
DISCORD_TOKEN=... npm start
```

`DISCORD_TOKEN` comes from the deploy environment variables in Homedroid. Do not
commit it.

The app also listens on `$PORT` and answers a plain text health check there,
because Homedroid Deploy expects a port.

## Deploy

Homedroid Deploy builds this repository with `npm install` and starts it with
`node index.js`. Every push to `main` deploys again after about 5 minutes.

## Logs

Every action goes to the Google Sheet, tab **LOGS**: B = author, C = action,
D = timestamp, E = status code. The first row used is row 4. Example:

| B | C | D | E |
| --- | --- | --- | --- |
| guru_guru1x | Ran /ping | 10.12.2026 02:15 | 101 |

Status codes:

- `101` clear: the action worked.
- `202` warning: something needs a look, for example a failed command
  registration or a failed member read.
- `303` error: an action failed.
- `404` access denied: the member had no right, or the bot had no permission.

The bot cannot log in to Google, so a small Apps Script app in the sheet does
the writing:

1. Open the sheet, then **Extensions → Apps Script**.
2. Replace the code with `apps-script/Code.gs` from this folder, and save.
3. **Deploy → New deployment → Web app**. Execute as **Me**, access **Anyone**.
4. Copy the web app URL and set it as `LOG_WEBHOOK_URL` in the Homedroid deploy
   environment variables.

Without `LOG_WEBHOOK_URL` the bot still works, but it logs nothing.

## Discord settings

- Turn on **Server Members Intent** in the Discord Developer Portal, otherwise
  the bot never sees joins.
- Give the bot **Manage Roles**, and put its role above the member role.
