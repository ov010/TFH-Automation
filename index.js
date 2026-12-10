"use strict";

// TFH Automation — Discord bot for Transport for Helsinki.
//
// Rules for every answer:
//   * it is an embed,
//   * it is public, never ephemeral (private),
//   * its footer is "TFH Automation | HH:MM | requested by <user>".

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
  // Role every new member gets after the waiting time.
  memberRoleId: "1580361242751672470",
  // Role that may use the bot, together with the server administrators.
  accessRoleId: "1580378286167429250",
  // Channel that gets an embed when the bot starts.
  startupChannelId: "1580366913958187079",
  // How long a new member waits without access.
  joinWaitMs: 3 * 60 * 1000,
  // How often the rotating presence changes.
  presenceIntervalMs: 30 * 1000,
  // Homedroid Deploy gives $PORT and expects the app to listen on it.
  healthPort: Number(process.env.PORT) || 8080,
  // The app runs with a UTC clock, so the footer time names the zone itself.
  timeZone: "Europe/Helsinki",
  // Google Apps Script web app that appends a row to the LOGS sheet.
  logUrl: process.env.LOG_WEBHOOK_URL || "",
  // Status and presence are saved here, so they survive a restart.
  // The home folder is outside the deploy folder, so a new deploy keeps it too.
  stateFile: stateFile(),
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
      console.error("failed to read the saved state:", err.message);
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
    console.error("failed to save the state:", err.message);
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

let warnedNoLogUrl = false;
// Shown by the health check, so a failed log write can be seen from outside.
const logState = { lastError: "", lastOk: "", saveError: "" };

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
    console.error(`failed to write the log:`, err.message);
  }
}

// ---- Access -----------------------------------------------------------------------------
// The member object comes with every Discord interaction, so the role check uses
// the member's server roles. No separate sign-in is needed for a bot command.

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
      `You need the <@&${CONFIG.accessRoleId}> role, or an administrator must give it to you.`,
    );

  if (interaction.isRepliable() && !interaction.deferred && !interaction.replied) {
    return interaction.reply({ embeds: [embed] });
  }

  return Promise.resolve();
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

// ---- The /admin panel -------------------------------------------------------------------
// The panel is an embed with one menu. Each choice opens its own embed message,
// so the panel itself never changes.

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
    : "No presences yet. Use **Change rotating presence** to add lines.";

  return embedFor(user)
    .setTitle("TFH Automation admin")
    .addFields(
      { name: "Status", value: presence.status, inline: true },
      {
        name: "Showing now",
        value: preset ? `${ACTIVITY_NAMES[preset.type]} ${preset.name}` : "nothing",
        inline: true,
      },
      { name: `Presences (${presence.presets.length})`, value: list },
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
        description: "Edit the bot's rotating status messages.",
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
    : "No presences yet. Press the button and add one line per message.";
}

function statusEmbed(user) {
  return embedFor(user)
    .setTitle("Bot status")
    .setDescription(`Now: **${presence.status}**\nPick a new status in the menu below.`);
}

function presenceEmbed(user) {
  return embedFor(user)
    .setTitle("Rotating presence")
    .setDescription(`${presenceLines()}\n\nPress **Edit presences** to change the lines.`);
}

function presenceButton() {
  return new ButtonBuilder()
    .setCustomId("admin:presence-open")
    .setLabel("Edit presences")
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
    return;
  }

  if (choice === "presence") {
    await interaction.reply({
      embeds: [presenceEmbed(interaction.user.username)],
      components: [new ActionRowBuilder().addComponents(presenceButton())],
    });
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
}

async function handlePresenceButton(interaction) {
  const current = presence.presets
    .map((p) => `${ACTIVITY_NAMES[p.type]} ${p.name}`)
    .join("\n")
    .slice(0, 4000);

  const modal = new ModalBuilder()
    .setCustomId("admin:presence-modal")
    .setTitle("Status messages")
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
    `Changed the rotating presence from ${before} to ${presence.presets.length} entries`,
    CODE.CLEAR,
  );

  await interaction.update({
    embeds: [presenceEmbed(interaction.user.username)],
    components: [new ActionRowBuilder().addComponents(presenceButton())],
  });
}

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

// ---- Member role ------------------------------------------------------------------------

async function giveMemberRole(member) {
  try {
    await member.roles.add(CONFIG.memberRoleId);
    console.log(`gave ${CONFIG.memberRoleId} to ${member.user.tag} in ${member.guild.id}`);
    void logAction("TFH Automation", `Gave the member role to ${member.user.tag}`, CODE.CLEAR);
  } catch (err) {
    console.error(
      `failed to give ${CONFIG.memberRoleId} to ${member.user.tag} in ${member.guild.id}:`,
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
    console.error(`failed to fetch members of ${guild.id}:`, err.message);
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
    console.error(`startup channel ${CONFIG.startupChannelId} is not reachable`);
    return;
  }

  const changes = notes.length ? notes.join("\n") : "No changes.";

  const embed = embedFor("TFH Automation")
    .setTitle("TFH Automation is online")
    .setDescription(
      [
        "TFH Automation started succesfully.",
        `Status: ${code}`,
        "Startup logs:",
        changes,
      ].join("\n"),
    );

  await channel.send({ embeds: [embed] }).catch((err) => {
    console.error("failed to send the startup embed:", err.message);
  });
}

// ---- Discord client ---------------------------------------------------------------------

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Show the bot's latency.").toJSON(),
  new SlashCommandBuilder()
    .setName("admin")
    .setDescription("Open the presence and status panel.")
    .toJSON(),
];

loadState();

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`TFH Automation online as ${readyClient.user.tag}`);

  startPresence(readyClient);

  const notes = [`${presence.presets.length} rotating presence message(s) loaded`];
  let code = CODE.CLEAR;

  for (const [guildId, guild] of readyClient.guilds.cache) {
    try {
      await guild.commands.set(commands);
      console.log(`registered ${commands.length} slash command(s) in ${guildId}`);
      notes.push(`Registered ${commands.length} slash commands in ${guild.name}`);
    } catch (err) {
      console.error(`failed to register slash commands in ${guildId}:`, err.message);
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
    } catch (err) {
      console.error(`failed to catch up member roles in ${guildId}:`, err.message);
      notes.push(`Could not read the members of ${guild.name}`);
      code = CODE.WARNING;
    }
  }

  await announceStartup(readyClient, code, notes);
  void logAction("TFH Automation", "Bot started", code);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    // Every command and control of the bot needs the access role or an admin.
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
    console.error("failed to handle an interaction:", err.message);
  }
});

// A new member has no access at first. After the wait, give them the role.
client.on(Events.GuildMemberAdd, (member) => scheduleMemberRole(member, CONFIG.joinWaitMs));

client.on(Events.Error, (err) => console.error("client error:", err.message));

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("DISCORD_TOKEN is not set. Add it to the deployment environment variables.");
  process.exit(1);
}

client.login(token).catch((err) => {
  console.error("failed to log in:", err.message);
  process.exit(1);
});

// The bot needs no port of its own. Homedroid Deploy expects one, so this
// small server reports that the app is alive.
http
  .createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    const state = client.isReady() ? "TFH Automation online" : "starting";
    const log = CONFIG.logUrl
      ? `logging: on, last ok: ${logState.lastOk || "none"}`
      : "logging: off";
    const saved = `status: ${presence.status}, presences: ${presence.presets.length}, file: ${CONFIG.stateFile}`;
    const errors = `log error: ${logState.lastError || "none"}, save error: ${logState.saveError || "none"}`;
    res.end(`${state} | ${log} | ${saved} | ${errors}`);
  })
  .listen(CONFIG.healthPort, () => console.log(`health check on port ${CONFIG.healthPort}`));

// Stop cleanly, so Homedroid can restart the bot without a hanging process.
for (const signal of ["SIGTERM", "SIGINT"]) {
  process.on(signal, () => {
    console.log(`${signal} received, shutting down`);
    client.destroy();
    process.exit(0);
  });
}
