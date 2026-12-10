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
const { renderShiftChart } = require("./chart");

const CONFIG = {
  // Role that every new member gets after the waiting time.
  memberRoleId: "1580361242751672470",
  // Role that may use the bot, together with the server administrators.
  // A new member gets this role too, after the same wait.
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
const DEFAULT_PRESENCE_STATUS = "online";

// The colors a name can stand for. A hex value can also be typed in the panel.
const COLOR_NAMES = {
  Blurple: "#5865f2",
  Blue: "#3498db",
  Green: "#57f287",
  Yellow: "#fee75c",
  Orange: "#e67e22",
  Red: "#ed4245",
  Teal: "#1abc9c",
  Purple: "#9b59b6",
  Pink: "#eb459e",
  Grey: "#95a5a6",
};

// Every embed has a saved color key and a default color name: [key, default].
const EMBED_ROLES = {
  Startup: ["embed_color_startup", "Green"],
  Ping: ["embed_color_ping", "Teal"],
  "Shift Data": ["embed_color_shift_data", "Blue"],
  "Access Denied": ["embed_color_access_denied", "Red"],
  "Admin Panel": ["embed_color_admin_panel", "Blurple"],
  "Bot Status": ["embed_color_bot_status", "Teal"],
  "Rotating Presence": ["embed_color_presence", "Blue"],
  "Change Embed Colors": ["embed_color_admin_color_menu", "Blurple"],
  "Choose Embed Color": ["embed_color_admin_choose_color", "Blurple"],
  "Embed Colors Updated": ["embed_color_admin_color_result", "Green"],
  "Invalid Color": ["embed_color_invalid_color", "Orange"],
  "Command Error": ["embed_color_command_error", "Red"],
};

// An embed name that uses the colors of another embed.
const EMBED_TITLE_ROLES = {
  "TFH Automation is online": "Startup",
  "TFH Automation admin": "Admin Panel",
  "Administrators only": "Access Denied",
  "You have no access to TFH Automation": "Access Denied",
  "Change bot status": "Bot Status",
  "Change rotating presence": "Rotating Presence",
  "That is not a color": "Invalid Color",
};

// The roles a member gets after the wait.
const JOIN_ROLES = [CONFIG.memberRoleId, CONFIG.accessRoleId];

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
  status: DEFAULT_PRESENCE_STATUS,
  rotating: true,
  index: 0,
  presets: DEFAULT_PRESETS.map((p) => ({ ...p })),
};

// Saved colors, by state key. An embed with no key here uses its default color.
const colors = {};

/** Accepts "5865f2" and "#5865F2", and returns "#5865f2". */
function cleanColor(value) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(value).trim());
  return match ? `#${match[1].toLowerCase()}` : "";
}

/** The name of a saved color, or the hex value when it has no name. */
function colorName(hex) {
  const pair = Object.entries(COLOR_NAMES).find(([, value]) => value === hex);
  return pair ? pair[0] : hex;
}

/** The color of one embed, by its embed name. */
function embedColor(name) {
  const role = EMBED_TITLE_ROLES[name] || name;
  const entry = EMBED_ROLES[role];
  if (!entry) {
    return COLOR_NAMES.Blurple;
  }

  return colors[entry[0]] || COLOR_NAMES[entry[1]] || COLOR_NAMES.Blurple;
}

/** Reads the saved status and presences, if the file exists and is valid. */
function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(CONFIG.stateFile, "utf8"));

    if (["online", "idle", "dnd"].includes(saved.status)) {
      presence.status = saved.status;
    }

    for (const [key, value] of Object.entries(saved.colors || {})) {
      const hex = cleanColor(value);
      if (key.startsWith("embed_color_") && hex) {
        colors[key] = hex;
      }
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
      JSON.stringify(
        { status: presence.status, colors, presets: presence.presets },
        null,
        2,
      ),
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

/** A public embed with the color of its own role and the standard footer. */
function embedFor(user, name) {
  return new EmbedBuilder().setColor(embedColor(name)).setFooter({ text: footer(user) });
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

/** Administrators may do everything, including the admin commands. */
function isAdmin(interaction) {
  return Boolean(interaction.member?.permissions?.has(PermissionFlagsBits.Administrator));
}

/** The access role, or an administrator, may use the normal commands. */
function canUse(interaction) {
  if (isAdmin(interaction)) {
    return true;
  }

  return Boolean(interaction.member?.roles?.cache?.has(CONFIG.accessRoleId));
}

/** The public "no access" answer, still an embed with the footer. */
function denied(interaction) {
  void logAction(interaction.user.username, "Tried to use the bot without access", CODE.DENIED);

  const embed = embedFor(interaction.user.username, "Access Denied")
    .setTitle("You have no access to TFH Automation")
    .setDescription(`You need the <@&${CONFIG.accessRoleId}> role to use this command.`);

  if (!interaction.isRepliable() || interaction.deferred || interaction.replied) {
    return Promise.resolve();
  }

  return interaction.reply({ embeds: [embed] });
}

/** The public "administrators only" answer for the admin commands. */
function adminOnly(interaction) {
  void logAction(
    interaction.user.username,
    "Tried to use an admin command without being an administrator",
    CODE.DENIED,
  );

  const embed = embedFor(interaction.user.username, "Access Denied")
    .setTitle("Administrators only")
    .setDescription("The admin panel is for the server administrators.");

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

  return embedFor(user, "Admin Panel")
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
      {
        name: "Embed colors",
        value: `${Object.keys(colors).length} changed of ${Object.keys(EMBED_ROLES).length}`,
        inline: true,
      },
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
      {
        label: "Change embed colors",
        description: "Set the color of each embed.",
        value: "colors",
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
  return embedFor(user, "Bot Status")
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
  return embedFor(user, "Rotating Presence")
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

function embedNames() {
  return Object.keys(EMBED_ROLES);
}

function colorListEmbed(user) {
  const lines = embedNames()
    .map((name) => {
      const hex = embedColor(name);
      return `**${name}** — ${colorName(hex)} \`${hex}\``;
    })
    .join("\n");

  return embedFor(user, "Change Embed Colors")
    .setTitle("Change Embed Colors")
    .setDescription(
      [
        "Every embed has its own color.",
        "",
        lines,
        "",
        "Pick an embed in the menu below to change its color.",
        "This panel deletes itself after 10 seconds without use.",
      ].join("\n"),
    );
}

function colorListMenu() {
  return new StringSelectMenuBuilder()
    .setCustomId("admin:color-role")
    .setPlaceholder("Choose an embed")
    .addOptions(
      embedNames().map((name) => ({
        label: name,
        value: name,
        description: `Now ${colorName(embedColor(name))}`,
      })),
    );
}

function chooseColorEmbed(user, embedName) {
  const hex = embedColor(embedName);

  return embedFor(user, "Choose Embed Color")
    .setTitle("Choose Embed Color")
    .setDescription(
      [
        `**Embed:** ${embedName}`,
        `**Now:** ${colorName(hex)} — ${hex}`,
        "",
        "Pick a color in the menu, or press **Custom color** and type a hex value such as `#5865f2`.",
        "This panel deletes itself after 10 seconds without use.",
      ].join("\n"),
    );
}

function chooseColorMenu(embedName) {
  return new StringSelectMenuBuilder()
    .setCustomId(`admin:color-pick:${embedName}`)
    .setPlaceholder("Choose a color")
    .addOptions(
      Object.entries(COLOR_NAMES).map(([label, value]) => ({
        label,
        value,
        default: embedColor(embedName) === value,
      })),
    );
}

function backButton() {
  return new ButtonBuilder()
    .setCustomId("admin:color-back")
    .setLabel("Back")
    .setStyle(ButtonStyle.Secondary);
}

function colorListComponents() {
  return [new ActionRowBuilder().addComponents(colorListMenu())];
}

function chooseColorComponents(embedName) {
  return [
    new ActionRowBuilder().addComponents(chooseColorMenu(embedName)),
    new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`admin:color-custom:${embedName}`)
        .setLabel("Custom color")
        .setStyle(ButtonStyle.Secondary),
      backButton(),
    ),
  ];
}

function updatedEmbed(user, embedName, hex) {
  return embedFor(user, "Embed Colors Updated")
    .setTitle("Embed Colors Updated")
    .setDescription(
      [
        `**Embed:** ${embedName}`,
        `**Color:** ${colorName(hex)} — ${hex}`,
        "",
        "Press **Back** to change another embed.",
      ].join("\n"),
    );
}

function invalidColorEmbed(user) {
  return embedFor(user, "Invalid Color")
    .setTitle("That is not a color")
    .setDescription("Type six hex characters, for example `#5865f2`.");
}

async function openColorList(interaction, update = false) {
  const embeds = [colorListEmbed(interaction.user.username)];
  const components = colorListComponents();

  if (update) {
    await interaction.update({ embeds, components });
    schedulePanelDelete(interaction.message);
    return;
  }

  await interaction.reply({ embeds, components });
  schedulePanelDelete(await interaction.fetchReply());
}

async function openChooseColor(interaction, embedName) {
  if (!EMBED_ROLES[embedName]) {
    await interaction.reply({ embeds: [invalidColorEmbed(interaction.user.username)] });
    return;
  }

  await interaction.update({
    embeds: [chooseColorEmbed(interaction.user.username, embedName)],
    components: chooseColorComponents(embedName),
  });
  schedulePanelDelete(interaction.message);
}

/** Saves one color, logs it, and shows the result panel. */
async function applyEmbedColor(interaction, embedName, hex) {
  const entry = EMBED_ROLES[embedName];
  if (!entry) {
    await interaction.reply({ embeds: [invalidColorEmbed(interaction.user.username)] });
    return;
  }

  colors[entry[0]] = hex;
  saveState();

  void logAction(
    interaction.user.username,
    `Changed the color of ${embedName} to ${hex}`,
    CODE.CLEAR,
  );

  await interaction.update({
    embeds: [updatedEmbed(interaction.user.username, embedName, hex)],
    components: [new ActionRowBuilder().addComponents(backButton())],
  });
  schedulePanelDelete(interaction.message);
}

async function handleColorPick(interaction, embedName) {
  const hex = cleanColor(interaction.values[0]);
  if (!hex) {
    await interaction.reply({ embeds: [invalidColorEmbed(interaction.user.username)] });
    return;
  }

  await applyEmbedColor(interaction, embedName, hex);
}

async function handleColorButton(interaction, embedName) {
  // The form can take a moment, so the panel stays while it is open.
  clearPanelTimer(interaction.message.id);

  const modal = new ModalBuilder()
    .setCustomId(`admin:color-modal:${embedName}`)
    .setTitle("Embed color")
    .addComponents(
      new ActionRowBuilder().addComponents(
        new TextInputBuilder()
          .setCustomId("color")
          .setLabel("Hex color, for example #5865f2")
          .setStyle(TextInputStyle.Short)
          .setValue(embedColor(embedName))
          .setMinLength(6)
          .setMaxLength(7)
          .setRequired(true),
      ),
    );

  await interaction.showModal(modal);
}

async function handleColorModal(interaction, embedName) {
  const value = cleanColor(interaction.fields.getTextInputValue("color"));

  if (!value) {
    await interaction.reply({ embeds: [invalidColorEmbed(interaction.user.username)] });
    return;
  }

  await applyEmbedColor(interaction, embedName, value);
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
    return;
  }

  if (choice === "colors") {
    await openColorList(interaction);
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
  const embed = embedFor(interaction.user.username, "Ping").setTitle(
    `Pong! 🏓 round trip: ${roundTrip} ms · API: ${api}`,
  );

  await interaction.editReply({ embeds: [embed] });

  void logAction(interaction.user.username, "Ran /ping", CODE.CLEAR);
}

// ---- /shift data ------------------------------------------------------------------------

// The speed limits the chart draws as dashed lines.
const SPEED_LIMITS = [40, 80, 120, 160];

/**
 * One test run of a train, in km/h, with one sample per second: start, coast,
 * stop, then start, 80, 120, 40, stop, then start, 160, stop.
 */
function testShiftSamples() {
  const samples = [];
  let t = 0;

  const add = (speed) => {
    samples.push({ t, speed: Math.max(0, Math.round(speed)) });
    t += 1;
  };

  const hold = (speed, seconds) => {
    for (let i = 0; i < seconds; i += 1) {
      add(speed);
    }
  };

  // A real train starts and ends a speed change slowly, so the ramp is eased.
  const ramp = (from, to, seconds) => {
    for (let i = 1; i <= seconds; i += 1) {
      const share = (1 - Math.cos((Math.PI * i) / seconds)) / 2;
      add(from + (to - from) * share);
    }
  };

  // Run one: start, 40, coast, stop.
  add(0);
  ramp(0, 40, 8);
  hold(40, 12);
  ramp(40, 0, 6);
  hold(0, 4);

  // Run two: 80, 120, 40, stop.
  ramp(0, 80, 12);
  ramp(80, 120, 8);
  hold(120, 8);
  ramp(120, 40, 10);
  hold(40, 5);
  ramp(40, 0, 6);
  hold(0, 4);

  // Run three: 160, stop.
  ramp(0, 160, 24);
  hold(160, 10);
  ramp(160, 0, 22);
  add(0);

  return samples;
}

// The signals of the test run, with the aspect each one shows.
const testShiftSignals = [
  { t: 6, name: "S1", state: "clear" },
  { t: 24, name: "S2", state: "caution" },
  { t: 40, name: "S3", state: "clear" },
  { t: 66, name: "S4", state: "caution" },
  { t: 95, name: "S5", state: "clear" },
  { t: 128, name: "S6", state: "caution" },
];

// The recorded speed of the shift. The chart reads this list, so a live train
// feed only has to add samples here.
const shift = { samples: testShiftSamples(), signals: testShiftSignals };

/** Average speed, top speed, distance, run time and stops of the samples. */
function shiftStats(samples) {
  if (!samples.length) {
    return { average: 0, peak: 0, distance: 0, duration: 0, stops: 0, count: 0 };
  }

  // One sample per second, so the sum of the speeds is the distance in km/h·s.
  const total = samples.reduce((sum, sample) => sum + sample.speed, 0);

  let stops = 0;
  for (let i = 1; i < samples.length; i += 1) {
    if (samples[i].speed === 0 && samples[i - 1].speed > 0) {
      stops += 1;
    }
  }

  return {
    average: total / samples.length,
    peak: samples.reduce((max, sample) => Math.max(max, sample.speed), 0),
    distance: total / 3600,
    duration: samples[samples.length - 1].t,
    stops,
    count: samples.length,
  };
}

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return minutes ? `${minutes} min ${rest} s` : `${rest} s`;
}

async function handleShiftData(interaction) {
  await interaction.deferReply();

  const samples = shift.samples;
  const stats = shiftStats(samples);
  const png = renderShiftChart(samples, { limits: SPEED_LIMITS, signals: shift.signals });

  const aspects = shift.signals.reduce((count, signal) => {
    const state = signal.state || "clear";
    count[state] = (count[state] || 0) + 1;
    return count;
  }, {});

  const embed = embedFor(interaction.user.username, "Shift Data")
    .setTitle("Shift data")
    .setDescription(
      [
        "The red curve is the speed of the train, with a dot every 5 seconds.",
        "The dashed lines are the speed limits. The dotted lines mark the stops.",
        "The triangles are the signals, in the colour of the aspect they show.",
        "The data is a test run: 0–40, coast, stop; 0–80–120–40, stop; 0–160, stop.",
      ].join("\n"),
    )
    .addFields(
      { name: "Average speed", value: `${stats.average.toFixed(1)} km/h`, inline: true },
      { name: "Top speed", value: `${stats.peak} km/h`, inline: true },
      { name: "Distance", value: `${stats.distance.toFixed(1)} km`, inline: true },
      { name: "Run time", value: formatDuration(stats.duration), inline: true },
      { name: "Stops", value: `${stats.stops}`, inline: true },
      {
        name: "Speed limits",
        value: SPEED_LIMITS.map((limit) => `${limit}`).join(" / ") + " km/h",
        inline: true,
      },
      {
        name: "Signals",
        value: `${shift.signals.length} marked: ${aspects.clear || 0} clear, ${aspects.caution || 0} caution, ${aspects.stop || 0} stop`,
        inline: true,
      },
      { name: "Samples", value: `${stats.count}, one per second (test data)`, inline: true },
    )
    .setImage("attachment://shift.png");

  await interaction.editReply({
    embeds: [embed],
    files: [{ attachment: png, name: "shift.png" }],
  });

  void logAction(interaction.user.username, "Ran /shift data", CODE.CLEAR);
}

// ---- Member role ------------------------------------------------------------------------

/** The roles of JOIN_ROLES that the member does not have yet. */
function missingRoles(member) {
  return JOIN_ROLES.filter((id) => !member.roles.cache.has(id));
}

/** Gives both member roles at once. */
async function giveMemberRoles(member) {
  const missing = missingRoles(member);
  if (!missing.length) {
    return;
  }

  try {
    await member.roles.add(missing);
    console.log(`Gave ${missing.join(", ")} to ${member.user.tag} in ${member.guild.id}`);
    void logAction(
      "TFH Automation",
      `Gave the member roles to ${member.user.tag}`,
      CODE.CLEAR,
    );
  } catch (err) {
    console.error(
      `Could not give ${missing.join(", ")} to ${member.user.tag} in ${member.guild.id}:`,
      err.message,
    );

    // A missing permission is an access problem, any other failure is an error.
    const code = err.code === 50013 ? CODE.DENIED : CODE.ERROR;
    void logAction(
      "TFH Automation",
      `Could not give the member roles to ${member.user.tag}`,
      code,
    );
  }
}

/** Gives the roles after `delay` ms, unless the member has them all. */
function scheduleMemberRoles(member, delay) {
  if (!missingRoles(member).length) {
    return false;
  }

  setTimeout(() => giveMemberRoles(member), Math.max(delay, 0));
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
    if (member.user.bot || !missingRoles(member).length) {
      continue;
    }

    const wait = CONFIG.joinWaitMs - (Date.now() - member.joinedTimestamp);
    if (scheduleMemberRoles(member, wait)) {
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

  const embed = embedFor("TFH Automation", "Startup")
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
    .setName("shift")
    .setDescription("Train shift data.")
    .addSubcommand((sub) =>
      sub.setName("data").setDescription("Show the average speed and a speed chart."),
    )
    .toJSON(),
  new SlashCommandBuilder()
    .setName("admin")
    .setDescription("Open the status and presence panel.")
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
        notes.push(`Gave the member roles to ${immediate} member(s)`);
      }
      if (scheduled) {
        notes.push(`Waiting to give the member roles to ${scheduled} member(s)`);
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
    // The access role, or an administrator, may use the normal commands.
    if (!canUse(interaction)) {
      await denied(interaction);
      return;
    }

    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "ping") {
        await handlePing(interaction);
      } else if (interaction.commandName === "shift") {
        if (interaction.options.getSubcommand() === "data") {
          await handleShiftData(interaction);
        }
      } else if (interaction.commandName === "admin") {
        // The admin commands are for administrators only.
        if (!isAdmin(interaction)) {
          await adminOnly(interaction);
          return;
        }
        await openPanel(interaction);
      }
      return;
    }

    // Every control of the admin panel needs an administrator too.
    if (!isAdmin(interaction)) {
      await adminOnly(interaction);
      return;
    }

    if (interaction.isStringSelectMenu()) {
      if (interaction.customId === "admin:menu") {
        await handleMenu(interaction);
      } else if (interaction.customId === "admin:status") {
        await handleStatusChoice(interaction);
      } else if (interaction.customId === "admin:color-role") {
        await openChooseColor(interaction, interaction.values[0]);
      } else if (interaction.customId.startsWith("admin:color-pick:")) {
        await handleColorPick(interaction, interaction.customId.slice("admin:color-pick:".length));
      }
      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId === "admin:presence-open") {
        await handlePresenceButton(interaction);
      } else if (interaction.customId === "admin:color-back") {
        await openColorList(interaction, true);
      } else if (interaction.customId.startsWith("admin:color-custom:")) {
        await handleColorButton(
          interaction,
          interaction.customId.slice("admin:color-custom:".length),
        );
      }
      return;
    }

    if (interaction.isModalSubmit()) {
      if (interaction.customId === "admin:presence-modal") {
        await handlePresenceModal(interaction);
      } else if (interaction.customId.startsWith("admin:color-modal:")) {
        await handleColorModal(
          interaction,
          interaction.customId.slice("admin:color-modal:".length),
        );
      }
    }
  } catch (err) {
    console.error("Could not handle an interaction:", err.message);
  }
});

// A new member has no access at first. After the wait, give them the role.
client.on(Events.GuildMemberAdd, (member) => scheduleMemberRoles(member, CONFIG.joinWaitMs));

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
    res.writeHead(200, { "content-type": "text/plain" });
    const state = client.isReady() ? "TFH Automation online" : "TFH Automation starting";
    const log = CONFIG.logUrl
      ? `logging: on, last ok: ${logState.lastOk || "none"}`
      : "logging: off";
    const changed = Object.keys(colors).length;
    const saved = `status: ${presence.status}, presets: ${presence.presets.length}, colors: ${changed} changed, file: ${CONFIG.stateFile}`;
    const errors = `log error: ${logState.lastError || "none"}, save error: ${logState.saveError || "none"}`;
    res.end(`${state} | ${log} | ${saved} | ${errors}`);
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
