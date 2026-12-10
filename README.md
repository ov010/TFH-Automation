# TFH Automation

The Discord bot of Transport for Helsinki. It runs on an Android phone through
Homedroid Deploy.

## Commands

| Command | What it does |
| --- | --- |
| `/ping` | Shows the round trip and the API latency in an embed. |
| `/shift data` | Shows the average speed, the top speed, the distance and a speed chart image. The dashed lines in the chart are the speed limits. |
| `/admin` | Opens the panel for the bot status and the rotating presence. Administrators only. |

## Rules for every answer

- Every answer is an embed.
- Never a private (ephemeral) embed.
- Every embed ends with the footer `TFH Automation | HH:MM | requested by <user>`.

## What the bot does by itself

- A new member waits 3 minutes with no access, then the bot adds both roles:
  `1580361242751672470` and the access role `1580378286167429250`.
- After a restart the bot checks the members again, so a member who joined
  before the restart still gets the roles.
- When the bot starts, it sends an embed to the channel `1580366913958187079`
  with the status code and the startup logs.

## Who may use the bot

The role `1580378286167429250` gives a member every normal command, such as
`/ping`. The admin commands, `/admin` and all its menus, need the
**Administrator** permission.

Every embed has its own color. In `/admin`, choose **Change embed colors**. Pick
the embed, then pick a color from the list, or press **Custom color** and type a
hex value such as `#5865f2`. **Back** returns to the list of embeds. The colors
are saved with the other settings and survive a restart.

| Embed | Default color |
| --- | --- |
| Startup | Green |
| Ping | Teal |
| Shift Data | Blue |
| Access Denied | Red |
| Admin Panel | Blurple |
| Bot Status | Teal |
| Rotating Presence | Blue |
| Change Embed Colors | Blurple |
| Choose Embed Color | Blurple |
| Embed Colors Updated | Green |
| Invalid Color | Orange |
| Command Error | Red |

The colors are named: Blurple `#5865f2`, Blue `#3498db`, Green `#57f287`,
Yellow `#fee75c`, Orange `#e67e22`, Red `#ed4245`, Teal `#1abc9c`, Purple
`#9b59b6`, Pink `#eb459e` and Grey `#95a5a6`.

Everyone else gets an embed that says what is missing, and the try is logged
with code `404`. Give the role in the server settings; the bot has no other
sign in.

## The chart of `/shift data`

The bot draws the chart itself in `chart.js` and sends it as `shift.png`: time on
the X axis, speed in km/h on the Y axis, a smooth red curve with a dot every
5 seconds, and a dashed line at every speed limit (40, 80, 120 and 160 km/h).
No image package is needed; Node has `zlib`, which writes the PNG.

The curve is a monotone cubic curve, so it runs without corners and never goes
past the samples. The picture is 1440 x 800, drawn three times too large and
averaged down, which makes the lines smooth. The text uses a stroke font, so
the letters stay clean at that size.

The marks:

- **Stop**: a dotted grey line and a small square on the time axis, at every
  place where the train comes to a full stop.
- **Signal**: a coloured triangle, a faint dashed line and the name of the
  signal. Green is clear, yellow is caution and red is stop.

The samples are now a test run with one sample per second: 0 to 40, coast,
stop; 0 to 80 to 120 to 40, stop; 0 to 160, stop. The speed changes are eased,
like a real train. The list is `shift.samples` in `index.js`, and the signals
are `shift.signals`, so a live train feed only has to add samples there.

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

The status, the embed colors and the rotating messages are written to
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

## Discord settings

- Turn on **Server Members Intent** in the Discord Developer Portal, otherwise
  the bot never sees joins.
- Give the bot **Manage Roles**, and put its role above the two roles it gives.

## Deploy

Homedroid Deploy builds this repository with `npm install` and starts it with
`node index.js`. Every push to `main` deploys again after about 5 minutes.

The app also listens on `$PORT` and answers the health check there, because
Homedroid Deploy expects a port.
