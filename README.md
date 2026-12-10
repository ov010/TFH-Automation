# TFH Automation

The Discord bot of Transport for Helsinki. It runs on an Android phone through
Homedroid Deploy.

## Commands

| Command | What it does |
| --- | --- |
| `/ping` | Shows the round trip and the API latency in an embed. |
| `/admin` | Opens the panel for the bot status and the rotating presence. |
| `/authorize` | Signs a member in with Discord and gives them the access role. |

## Rules for every answer

- Every answer is an embed.
- Never a private (ephemeral) embed.
- Every embed ends with the footer `TFH Automation | HH:MM | requested by <user>`.

## What the bot does by itself

- A new member waits 3 minutes with no access, then the bot adds the role
  `1580361242751672470`.
- After a restart the bot checks the members again, so a member who joined
  before the restart still gets the role.
- When the bot starts, it sends an embed to the channel `1580366913958187079`
  with the status code and the startup logs.

## Who may use the bot

Members with the access role `1580378286167429250`, and the server
administrators. Everyone else gets an embed that says so, and the try is logged
with code `404`.

`/authorize` gives the access role to a member who signs in with Discord. It
does not need the role itself.

## Status codes

| Code | Meaning |
| --- | --- |
| `101` | Clear. The action worked. |
| `202` | Warning. Something needs a look. |
| `303` | Error. An action failed. |
| `404` | Access denied. |

## Logs

Every action goes to the Google Sheet, tab **LOGS**: B = author, C = action,
D = timestamp, E = status code. The first row used is row 4.

The bot cannot log in to Google, so a small Apps Script app in the sheet does
the writing. See `apps-script/Code.gs` and the steps at the top of that file.

Without `LOG_WEBHOOK_URL` the bot still works, but it logs nothing.

## Saved state

The status and the rotating messages are written to
`tfh-automation-state.json` in the home folder, outside the deploy folder, on
every change. They come back at start, so a restart, a phone reboot and a new
deploy all keep them.

The health check shows the path and what is loaded, for example
`status: idle, presences: 3`.

## Run it

```sh
npm install
DISCORD_TOKEN=... npm start
```

## Environment variables

| Name | Needed for |
| --- | --- |
| `DISCORD_TOKEN` | The bot login. Always needed. |
| `LOG_WEBHOOK_URL` | The Google Sheet logs. |
| `CLIENT_SECRET` | Optional. The sign in uses PKCE, so it works without this. |
| `CLIENT_ID` | Only if the bot cannot read its own application id. |
| `PUBLIC_URL` | The address Discord returns to. Default `http://192.168.68.50:8099`. |

## Discord settings

- Turn on **Server Members Intent** in the Discord Developer Portal, otherwise
  the bot never sees joins.
- Give the bot **Manage Roles**, and put its role above the two roles it gives.
- For `/authorize`, open **OAuth2 → General** and add the redirect
  `http://192.168.68.50:8099/oauth/callback`. A client secret is not needed:
  the sign in uses PKCE.

## Deploy

Homedroid Deploy builds this repository with `npm install` and starts it with
`node index.js`. Every push to `main` deploys again after about 5 minutes.

The app also listens on `$PORT` and answers the health check there, because
Homedroid Deploy expects a port.
