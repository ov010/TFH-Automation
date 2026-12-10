"use strict";

// TFH Automation — Discord bot for Transport for Helsinki.
//
// Rules for every answer:
//   * it is an embed,
//   * it is public, never ephemeral (private),
//   * its footer is "TFH Automation | HH:MM | requested by <user>".

const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  ActionRowBuilder,
  ActivityType,
  ButtonBuilder,
  ButtonStyle,
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  ModalBuilder,
  PermissionFlagsBits,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");

const CONFIG = {
  // Role that every new member gets after the waiting time.
  memberRoleId: "1580361242751672470",
  // Role that may use the bot, together with the server administrators.
  accessRoleId: "1580378286167429250",
  // Channel that receives the startup embed.
  startupChannelId: "1580366913958187079",
  // How long a new member waits without access.
  joinWaitMs: 3 * 60 * 1000,
  // How often the rotating presence changes.
  presenceIntervalMs: 30 * 1000,
  // How long an admin sub panel stays before it deletes itself.
  panelLifetimeMs: 10 * 1000,
  // Homedroid Deploy gives $PORT and expects the app to listen on it.
  healthPort: Number(process.env.PORT) || 8080,
  // The app runs on a UTC clock, so the footer names its own time zone.
  timeZone: "Europe/Helsinki",
  // Google Apps Script web app that appends a row to the LOGS sheet.
  logUrl: process.env.LOG_WEBHOOK_URL || "",
  // Status and presence are saved here, so they survive a restart.
  stateFile: stateFile(),
  // Address that Discord returns to after the OAuth sign in.
  publicUrl: (process.env.PUBLIC_URL || "http://192.168.68.50:8099").replace(/\/$/, ""),
  clientSecret: process.env.CLIENT_SECRET || "",
};

/** Picks a place for the saved state that a new deploy does not replace. */
function stateFile() {
  try {
    fs.accessSync(os.homedir(), fs.constants.W_OK);
    return path.join(os.homedir(), "tfh-automation-state.json");
  } catch {
    return path.join(__dirname, "state.json");
  }
}

// Status codes of every action. They go in column E of the LOGS sheet.
const CODE = {
  CLEAR: "101",
  WARNING: "202",
  ERROR: "303",
  DENIED: "404",
};

const ACTIVITY_NAMES = {
  [ActivityType.Playing]: "Playing",
  [ActivityType.Watching]: "Watching",
  [ActivityType.Listening]: "Listening",
  [ActivityType.Competing]: "Competing",
};

const TYPE_BY_NAME = {
  playing: ActivityType.Playing,
  watching: ActivityType.Watching,
  listening: ActivityType.Listening,
  competing: ActivityType.Competing,
};

const DEFAULT_PRESETS = [
  { type: ActivityType.Playing, name: "Transport for Helsinki" },
  { type: ActivityType.Watching, name: "the HSL network" },
  { type: ActivityType.Listening, name: "tram announcements" },
];

// ---- Saved state ------------------------------------------------------------------------

const presence = {
  status: "online",
  rotating: true,
  index: 0,
  presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
};

/** Reads the saved status and presences, if the file exists and is valid. */
function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG.stateFile, "utf8"));

    if (["online", "idle", "dnd"].includes(saved.status)) {
      presence.status = saved.status;
    }

    if (Array.isArray(saved.presets) && saved.presets.length) {
      presence.presets = saved.presets
        .filter((p) => p && typeof p.name === "string" && p.name.trim())
        .map((p) => ({
          type: Number.isInteger(p.type) && ACTIVITY_NAMES[p.type] ? p.type : ActivityType.Playing,
          name: p.name.slice(0, 128),
        }));
    }

    console.log(`loaded ${presence.presets.length} presence message(s), status ${presence.status}`);
  } catch (err) {
    if (err.code !== "ENOENT") {
      console.error("Could not read the saved state:", err.message);
    }
  }
}

/** Writes the status and presences to disk, so a restart keeps them. */
function saveState() {
  try {
    fs.writeFileSync(
      CONFIG.stateFile,
      JSON.stringify({ status: presence.status, presets: presence.presets }, null, 2),
    );
    logState.saveError = "";
  } catch (err) {
    logState.saveError = err.message;
    console.error("Could not save the state:", err.message);
  }
}

// ---- Logging ----------------------------------------------------------------------------

/** Timestamp for the sheet, for example "10.12.2026 01:57". */
function nowStamp() {
  const parts = new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: CONFIG.timeZone,
  }).formatToParts(new Date());

  const part = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("day")}.${part("month")}.${part("year")} ${part("hour")}:${part("minute")}`;
}

/** Footer of every embed: "TFH Automation | time | requested by". */
function footer(user) {
  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
    timeZone: CONFIG.timeZone,
  }).format(new Date());

  return `TFH Automation | ${time} | requested by ${user}`;
}

/** A public embed with the standard footer. */
function embedFor(user) {
  return new EmbedBuilder().setFooter({ text: footer(user) });
}

/** The status of the last log write and of the last save, for the health check. */
const logState = { lastError: "", lastOk: "", saveError: "" };
let warnedNoLogUrl = false;

/**
 * Adds one row to the LOGS sheet: author, action, timestamp, status.
 * Logging never stops the bot: a failed write only prints a line.
 */
async function logAction(author, action, code = CODE.CLEAR) {
  if (!CONFIG.logUrl) {
    if (!warnedNoLogUrl) {
      console.warn("LOG_WEBHOOK_URL is not set, so nothing is logged.");
      warnedNoLogUrl = true;
    }
    return;
  }

  try {
    await fetch(CONFIG.logUrl, {
      method: "POST",
      headers: { "content-type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ author, action, timestamp: nowStamp(), status: code }),
    });
    logState.lastOk = nowStamp();
    logState.lastError = "";
  } catch (err) {
    logState.lastError = err.message;
    console.error("Could not write the log:", err.message);
  }
}

// ---- Access -----------------------------------------------------------------------------
// Discord sends the member and their roles with every interaction, so the check
// always uses the roles the member has at that moment.

function canUse(interaction) {
  const member = interaction.member;
  if (!member) {
    return false;
  }

  if (member.permissions?.has(PermissionFlagsBits.Administrator)) {
    return true;
  }

  return Boolean(member.roles?.cache?.has(CONFIG.accessRoleId));
}

/** The public "no access" answer, still an embed with the footer. */
function denied(interaction) {
  void logAction(interaction.user.username, "Tried to use the bot without access", CODE.DENIED);

  const embed = embedFor(interaction.user.username)
    .setTitle("You have no access to TFH Automation")
    .setDescription(
      [
        `You need the <@&${CONFIG.accessRoleId}> role.`,
        "",
        "Run `/authorize` to give it to yourself, or ask an administrator.",
      ].join("\n"),
    );

  if (!interaction.isRepliable() || interaction.deferred || interaction.replied) {
    return Promise.resolve();
  }

  return interaction.reply({ embeds: [embed] });
}

// ---- Presence ---------------------------------------------------------------------------

function currentPreset() {
  return presence.presets[presence.index % presence.presets.length];
}

function showPresence(client) {
  const preset = currentPreset();
  if (!preset) {
    client.user.setPresence({ status: presence.status, activities: [] });
    return;
  }

  client.user.setPresence({
    status: presence.status,
    activities: [{ type: preset.type, name: preset.name }],
  });
}

function startPresence(client) {
  showPresence(client);

  setInterval(() => {
    if (!presence.rotating || presence.presets.length < 2) {
      return;
    }

    presence.index = (presence.index + 1) % presence.presets.length;
    showPresence(client);
  }, CONFIG.presenceIntervalMs);
}

// ---- Admin panels -----------------------------------------------------------------------
// The main panel stays. Every sub panel deletes itself after 10 seconds without
// use, and each use starts the wait again.

const panelTimers = new Map();

function clearPanelTimer(messageId) {
  const timer = panelTimers.get(messageId);
  if (timer) {
    clearTimeout(timer);
    panelTimers.delete(messageId);
  }
}

function schedulePanelDelete(message) {
  if (!message) {
    return;
  }

  clearPanelTimer(message.id);

  const timer = setTimeout(() => {
    panelTimers.delete(message.id);
    message.delete().catch(() => {});
  }, CONFIG.panelLifetimeMs);

  panelTimers.set(message.id, timer);
}

function panelEmbed(user) {
  const preset = currentPreset();
  const list = presence.presets.length
    ? presence.presets
        .map((p, i) => {
          const mark = i === presence.index % presence.presets.length ? "▶ " : "";
          return `${mark}${ACTIVITY_NAMES[p.type]} ${p.name}`;
        })
        .join("\n")
        .slice(0, 1024)
    : "No status messages yet. Use **Change rotating presence** to add them.";

  return embedFor(user)
    .setTitle("TFH Automation admin")
    .setDescription("Choose an action in the menu below.")
    .addFields(
      { name: "Status", value: presence.status, inline: true },
      {
        name: "Showing now",
        value: preset ? `${ACTIVITY_NAMES[preset.type]} ${preset.name}` : "Nothing",
        inline: true,
      },
      { name: `Rotating messages (${presence.presets.length})`, value: list },
    );
}

function actionsMenu() {
  return new StringSelectMenuBuilder()
    .setCustomId("admin:menu")
    .setPlaceholder("More admin actions")
    .addOptions(
      {
        label: "Change bot status",
        description: "Set Online, Idle or Do Not Disturb.",
        value: "status",
      },
      {
        label: "Change rotating presence",
        description: "Edit the rotating status messages.",
        value: "presence",
      },
    );
}

function statusMenu() {
  return new StringSelectMenuBuilder()
    .setCustomId("admin:status")
    .setPlaceholder("Choose a status")
    .addOptions(
      { label: "Online", value: "online", default: presence.status === "online" },
      { label: "Idle", value: "idle", default: presence.status === "idle" },
      { label: "Do Not Disturb", value: "dnd", default: presence.status === "dnd" },
    );
}

function presenceLines() {
  return presence.presets.length
    ? presence.presets.map((p) => `${ACTIVITY_NAMES[p.type]} ${p.name}`).join("\n").slice(0, 1024)
    : "No status messages yet.";
}

function statusEmbed(user) {
  return embedFor(user)
    .setTitle("Change bot status")
    .setDescription(
      [
        `**Now:** ${presence.status}`,
        "",
        "Pick a status in the menu below.",
        "This panel deletes itself after 10 seconds without use.",
      ].join("\n"),
    );
}

function presenceEmbed(user) {
  return embedFor(user)
    .setTitle("Change rotating presence")
    .setDescription(
      [
        "**Current status messages:**",
        presenceLines(),
        "",
        "Press **Edit** to change the lines, one message per line.",
        "This panel deletes itself after 10 seconds without use.",
      ].join("\n"),
    );
}

function presenceButton() {
  return new ButtonBuilder()
    .setCustomId("admin:presence-open")
    .setLabel("Edit")
    .setStyle(ButtonStyle.Primary);
}

async function openPanel(interaction) {
  void logAction(interaction.user.username, "Opened the admin panel", CODE.CLEAR);

  await interaction.reply({
    embeds: [panelEmbed(interaction.user.username)],
    components: [new ActionRowBuilder().addComponents(actionsMenu())],
  });
}

async function handleMenu(interaction) {
  const choice = interaction.values[0];

  if (choice === "status") {
    await interaction.reply({
      embeds: [statusEmbed(interaction.user.username)],
      components: [new ActionRowBuilder().addComponents(statusMenu())],
    });
    schedulePanelDelete(await interaction.fetchReply());
    return;
  }

  if (choice === "presence") {
    await interaction.reply({
      embeds: [presenceEmbed(interaction.user.username)],
      components: [new ActionRowBuilder().addComponents(presenceButton())],
    });
    schedulePanelDelete(await interaction.fetchReply());
  }
}

async function handleStatusChoice(interaction) {
  presence.status = interaction.values[0];
  showPresence(interaction.client);
  saveState();

  void logAction(
    interaction.user.username,
    `Changed the status to ${presence.status}`,
    CODE.CLEAR,
  );

  await interaction.update({
    embeds: [statusEmbed(interaction.user.username)],
    components: [new ActionRowBuilder().addComponents(statusMenu())],
  });
  schedulePanelDelete(interaction.message);
}

async function handlePresenceButton(interaction) {
  // The form can take a moment, so the panel stays while it is open.
  clearPanelTimer(interaction.message.id);

  const current = presence.presets
    .map((p) => `${ACTIVITY_NAMES[p.type]} ${p.name}`)
    .join("\n")
    .slice(0, 4000);

  const modal = new ModalBuilder()
    .setCustomId("admin:presence-modal")
    .setTitle("Rotating presence")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("lines")
          .setLabel("One status message per line")
          .setStyle(TextInputStyle.Paragraph)
          .setValue(current)
          .setMaxLength(4000)
          .setRequired(false),
      ),
    );

  await interaction.showModal(modal);
}

/** Turns one line into a presence. "Watching x" sets the type, otherwise Playing. */
function parsePresence(line) {
  const match = /^(playing|watching|listening|competing)\s+(.+)$/i.exec(line);
  if (!match) {
    return { type: ActivityType.Playing, name: line.slice(0, 128) };
  }

  return { type: TYPE_BY_NAME[match[1].toLowerCase()], name: match[2].slice(0, 128) };
}

async function handlePresenceModal(interaction) {
  const lines = interaction.fields
    .getTextInputValue("lines")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 20);

  const before = presence.presets.length;
  presence.presets = lines.map(parsePresence);
  presence.index = 0;
  showPresence(interaction.client);
  saveState();

  void logAction(
    interaction.user.username,
    `Changed the rotating presence from ${before} to ${presence.presets.length} message(s)`,
    CODE.CLEAR,
  );

  await interaction.update({
    embeds: [presenceEmbed(interaction.user.username)],
    components: [new ActionRowBuilder().addComponents(presenceButton())],
  });
  schedulePanelDelete(interaction.message);
}

// ---- /ping ------------------------------------------------------------------------------

async function handlePing(interaction) {
  const apiStart = Date.now();
  let api = "failed";
  try {
    await interaction.client.user.fetch();
    api = `${Date.now() - apiStart} ms`;
  } catch {
    // Keep "failed".
  }

  const start = Date.now();
  await interaction.reply({ embeds: [new EmbedBuilder().setDescription("Pong! 🏓")] });
  const roundTrip = Date.now() - start;

  // Embed body text is smaller than normal message text, so the result goes in
  // the title, which is the largest text an embed can show.
  const embed = embedFor(interaction.user.username).setTitle(
    `Pong! 🏓 round trip: ${roundTrip} ms · API: ${api}`,
  );

  await interaction.editReply({ embeds: [embed] });

  void logAction(interaction.user.username, "Ran /ping", CODE.CLEAR);
}

// ---- /authorize -------------------------------------------------------------------------
// A member signs in with Discord once. The bot then reads the Discord user and
// gives that member the access role. The flow uses PKCE, so no client secret is
// needed.

// state -> { userId, verifier, expires }, kept for 10 minutes.
const pendingSignIns = new Map();

function base64Url(buffer) {
  return buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function clientId() {
  return process.env.CLIENT_ID || client.application?.id || "";
}

function redirectUri() {
  return `${CONFIG.publicUrl}/oauth/callback`;
}

/** Makes a sign in link for one member, and remembers how to check it. */
function authorizeUrl(userId) {
  // Drop the sign ins that were never finished.
  for (const [key, value] of pendingSignIns) {
    if (value.expires < Date.now()) {
      pendingSignIns.delete(key);
    }
  }

  const verifier = base64Url(crypto.randomBytes(32));
  const challenge = base64Url(crypto.createHash("sha256").update(verifier).digest());
  const state = base64Url(crypto.randomBytes(16));

  pendingSignIns.set(state, { userId, verifier, expires: Date.now() + 10 * 60 * 1000 });

  const params = new URLSearchParams({
    client_id: clientId(),
    response_type: "code",
    scope: "identify",
    redirect_uri: redirectUri(),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    prompt: "consent",
  });

  return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

async function handleAuthorize(interaction) {
  if (!clientId()) {
    void logAction(
      interaction.user.username,
      "Tried /authorize while the application id is not known",
      CODE.WARNING,
    );

    await interaction.reply({
      embeds: [
        embedFor(interaction.user.username)
          .setTitle("Sign in is not ready")
          .setDescription("The bot cannot read its application id yet. Try again in a minute."),
      ],
    });
    return;
  }

  const button = new ButtonBuilder()
    .setLabel("Sign in with Discord")
    .setStyle(ButtonStyle.Link)
    .setURL(authorizeUrl(interaction.user.id));

  await interaction.reply({
    embeds: [
      embedFor(interaction.user.username)
        .setTitle("Authorize TFH Automation")
        .setDescription(
          [
            "Press the button and sign in with your Discord account.",
            "The bot then gives you the access role.",
          ].join("\n"),
        ),
    ],
    components: [new ActionRowBuilder().addComponents(button)],
  });
}

/** Answers the browser after Discord sends the member back. */
function page(res, status, title, text) {
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(
    `<!doctype html><html lang="en"><head><meta charset="utf-8">` +
      `<title>${title}</title>` +
      `<style>body{font-family:system-ui,sans-serif;background:#1e1f22;color:#e6e6e6;` +
      `display:grid;place-items:center;height:100vh;margin:0}` +
      `div{background:#2b2d31;padding:32px 40px;border-radius:12px;max-width:520px}` +
      `h1{font-size:20px;margin:0 0 12px}p{line-height:1.5;color:#b5bac1;margin:0}</style>` +
      `</head><body><div><h1>${title}</h1><p>${text}</p></div></body></html>`,
  );
}

async function handleOAuthCallback(res, url) {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const pending = state ? pendingSignIns.get(state) : null;

  if (url.searchParams.get("error")) {
    page(res, 400, "Sign in cancelled", "Discord did not finish the sign in. Try /authorize again.");
    return;
  }

  if (!code || !state || !pending || pending.expires < Date.now()) {
    page(res, 400, "Sign in failed", "This link is old. Run /authorize in Discord again.");
    return;
  }

  pendingSignIns.delete(state);

  try {
    const body = new URLSearchParams({
      client_id: clientId(),
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri(),
      code_verifier: pending.verifier,
    });

    if (CONFIG.clientSecret) {
      body.set("client_secret", CONFIG.clientSecret);
    }

    const tokenResponse = await fetch("https://discord.com/api/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
    });

    if (!tokenResponse.ok) {
      throw new Error(`token request failed with ${tokenResponse.status}`);
    }

    const { access_token: accessToken } = await tokenResponse.json();

    const userResponse = await fetch("https://discord.com/api/users/@me", {
      headers: { authorization: `Bearer ${accessToken}` },
    });

    if (!userResponse.ok) {
      throw new Error(`user request failed with ${userResponse.status}`);
    }

    const user = await userResponse.json();

    if (user.id !== pending.userId) {
      throw new Error("the sign in does not belong to the member who asked");
    }

    let given = false;
    for (const guild of client.guilds.cache.values()) {
      const member = await guild.members.fetch(user.id).catch(() => null);
      if (!member) {
        continue;
      }

      await member.roles.add(CONFIG.accessRoleId);
      given = true;
    }

    if (!given) {
      page(res, 200, "Not in the server", "Join the Transport For Helsinki server first, then try again.");
      void logAction(user.username, "Tried to authorize without being in the server", CODE.DENIED);
      return;
    }

    void logAction(user.username, "Authorized with Discord and got the access role", CODE.CLEAR);
    page(res, 200, "You are authorized", "You can go back to Discord and use the bot.");
  } catch (err) {
    console.error("Sign in failed:", err.message);
    void logAction("TFH Automation", `A sign in failed: ${err.message}`, CODE.ERROR);
    page(res, 500, "Sign in failed", "Please try again from Discord with /authorize.");
  }
}

// ---- Member role ------------------------------------------------------------------------

async function giveMemberRole(member) {
  try {
    await member.roles.add(CONFIG.memberRoleId);
    console.log(`Gave ${CONFIG.memberRoleId} to ${member.user.tag} in ${member.guild.id}`);
    void logAction("TFH Automation", `Gave the member role to ${member.user.tag}`, CODE.CLEAR);
  } catch (err) {
    console.error(
      `Could not give ${CONFIG.memberRoleId} to ${member.user.tag} in ${member.guild.id}:`,
      err.message,
    );

    // A missing permission is an access problem, any other failure is an error.
    const code = err.code === 50013 ? CODE.DENIED : CODE.ERROR;
    void logAction("TFH Automation", `Could not give the member role to ${member.user.tag}`, code);
  }
}

/** Gives the role after `delay` ms, unless the member already has it. */
function scheduleMemberRole(member, delay) {
  if (member.roles.cache.has(CONFIG.memberRoleId)) {
    return false;
  }

  setTimeout(() => giveMemberRole(member), Math.max(delay, 0));
  return true;
}

/**
 * After a restart the timers are gone. Look at every member without the role:
 * add it at once when the wait has passed, otherwise schedule the rest.
 */
async function catchUpMemberRoles(guild) {
  let members;
  try {
    members = await guild.members.fetch();
  } catch (err) {
    console.error(`Could not read the members of ${guild.id}:`, err.message);
    throw err;
  }

  let immediate = 0;
  let scheduled = 0;

  for (const member of members.values()) {
    if (member.user.bot || member.roles.cache.has(CONFIG.memberRoleId)) {
      continue;
    }

    const wait = CONFIG.joinWaitMs - (Date.now() - member.joinedTimestamp);
    if (scheduleMemberRole(member, wait)) {
      if (wait <= 0) {
        immediate += 1;
      } else {
        scheduled += 1;
      }
    }
  }

  return { immediate, scheduled };
}

async function announceStartup(client, code, notes) {
  const channel = await client.channels.fetch(CONFIG.startupChannelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.error(`The startup channel ${CONFIG.startupChannelId} is not reachable.`);
    return;
  }

  const changes = notes.length ? notes.join("\n") : "No changes.";

  const embed = embedFor("TFH Automation")
    .setTitle("TFH Automation is online")
    .setDescription(
      ["TFH Automation started successfully.", `Status: ${code}`, "Startup logs:", changes].join(
        "\n",
      ),
    );

  await channel.send({ embeds: [embed] }).catch((err) => {
    console.error("Could not send the startup embed:", err.message);
  });
}

// ---- Discord client ---------------------------------------------------------------------

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Show the bot's latency.").toJSON(),
  new SlashCommandBuilder()
    .setName("admin")
    .setDescription("Open the status and presence panel.")
    .toJSON(),
  new SlashCommandBuilder()
    .setName("authorize")
    .setDescription("Sign in with Discord and get access to the bot.")
    .toJSON(),
];

loadState();

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`TFH Automation online as ${readyClient.user.tag}`);

  startPresence(readyClient);

  const notes = [`${presence.presets.length} rotating status message(s) loaded`];
  let code = CODE.CLEAR;

  for (const [guildId, guild] of readyClient.guilds.cache) {
    try {
      await guild.commands.set(commands);
      console.log(`Registered ${commands.length} slash command(s) in ${guildId}`);
      notes.push(`Registered ${commands.length} slash commands in ${guild.name}`);
    } catch (err) {
      console.error(`Could not register the slash commands in ${guildId}:`, err.message);
      notes.push(`Could not register the slash commands in ${guild.name}`);
      code = CODE.WARNING;
    }

    try {
      const { immediate, scheduled } = await catchUpMemberRoles(guild);
      if (immediate) {
        notes.push(`Gave the member role to ${immediate} member(s)`);
      }
      if (scheduled) {
        notes.push(`Waiting to give the member role to ${scheduled} member(s)`);
      }
    } catch {
      notes.push(`Could not read the members of ${guild.name}`);
      code = CODE.WARNING;
    }
  }

  await announceStartup(readyClient, code, notes);
  void logAction("TFH Automation", "Bot started", code);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand() && interaction.commandName === "authorize") {
      await handleAuthorize(interaction);
      return;
    }

    // Every other command and control needs the access role or an administrator.
    if (!canUse(interaction)) {
      await denied(interaction);
      return;
    }

    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "ping") {
        await handlePing(interaction);
      } else if (interaction.commandName === "admin") {
        await openPanel(interaction);
      }
      return;
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === "admin:menu") {
        await handleMenu(interaction);
      } else if (interaction.customId === "admin:status") {
        await handleStatusChoice(interaction);
      }
      return;
    }

    if (interaction.isButton() && interaction.customId === "admin:presence-open") {
      await handlePresenceButton(interaction);
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === "admin:presence-modal") {
      await handlePresenceModal(interaction);
    }
  } catch (err) {
    console.error("Could not handle an interaction:", err.message);
  }
});

// A new member has no access at first. After the wait, give them the role.
client.on(Events.GuildMemberAdd, (member) => scheduleMemberRole(member, CONFIG.joinWaitMs));

client.on(Events.Error, (err) => console.error("Client error:", err.message));

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("DISCORD_TOKEN is not set. Add it in the deploy environment variables.");
  process.exit(1);
}

client.login(token).catch((err) => {
  console.error("Could not log in:", err.message);
  process.exit(1);
});

// The bot needs no port of its own. Homedroid Deploy expects one, so this small
// server answers the health check and the sign in callback.
http
  .createServer((req, res) => {
    const url = new URL(req.url, CONFIG.publicUrl);

    if (url.pathname === "/oauth/callback") {
      handleOAuthCallback(res, url).catch((err) => {
        console.error("Could not finish the sign in:", err.message);
        page(res, 500, "Sign in failed", "Please try again from Discord with /authorize.");
      });
      return;
    }

    res.writeHead(200, { "content-type": "text/plain" });
    const state = client.isReady() ? "TFH Automation online" : "TFH Automation starting";
    const log = CONFIG.logUrl
      ? `logging: on, last ok: ${logState.lastOk || "none"}`
      : "logging: off";
    const saved = `status: ${presence.status}, presences: ${presence.presets.length}, file: ${CONFIG.stateFile}`;
    const errors = `log error: ${logState.lastError || "none"}, save error: ${logState.saveError || "none"}`;
    const oauth = `sign in: ${clientId() ? "ready" : "not ready"}`;
    res.end(`${state} | ${log} | ${saved} | ${oauth} | ${errors}`);
  })
  .listen(CONFIG.healthPort, () => console.log(`Listening on port ${CONFIG.healthPort}`));

// Stop cleanly, so Homedroid can restart the bot without a hanging process.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    client.destroy();
    process.exit(0);
  });
}
