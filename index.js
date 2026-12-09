"use strict";

// TFH Automation — Discord bot for Transport for Helsinki.
//
// Rules for every answer:
//   * it is an embed,
//   * it is public, never ephemeral (private),
//   * its footer is "TFH Automation | HH:MM | requested by <user>".

const http = require("node:http");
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
};

const ACTIVITY_NAMES = {
  [ActivityType.Playing]: "Playing",
  [ActivityType.Watching]: "Watching",
  [ActivityType.Listening]: "Listening",
  [ActivityType.Competing]: "Competing",
};

// The presence the bot rotates through. The panel can change this list.
const presence = {
  status: "online",
  rotating: true,
  index: 0,
  presets: [
    { type: ActivityType.Playing, name: "Transport for Helsinki" },
    { type: ActivityType.Watching, name: "the HSL network" },
    { type: ActivityType.Listening, name: "tram announcements" },
  ],
};

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Show the bot's latency.").toJSON(),
  new SlashCommandBuilder()
    .setName("admin")
    .setDescription("Open the presence and status panel.")
    .toJSON(),
];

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

/** Only members with Manage Server may use the panel. */
function isAdmin(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild));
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

function panelEmbed(user) {
  const preset = currentPreset();
  const list = presence.presets.length
    ? presence.presets
        .map((p, i) => `${i === presence.index % presence.presets.length ? "▶ " : ""}${ACTIVITY_NAMES[p.type]} ${p.name}`)
        .join("\n")
    : "No presets yet.";

  return embedFor(user)
    .setTitle("TFH Automation admin")
    .addFields(
      { name: "Status", value: presence.status, inline: true },
      { name: "Rotation", value: presence.rotating ? "on, every 30 seconds" : "off", inline: true },
      {
        name: "Showing now",
        value: preset ? `${ACTIVITY_NAMES[preset.type]} ${preset.name}` : "nothing",
      },
      { name: "Presets", value: list },
    )
    .setDescription("Use the menu and the buttons below. Only members with **Manage Server** can use them.");
}

function panelComponents() {
  const statusMenu = new StringSelectMenuBuilder()
    .setCustomId("admin:status")
    .setPlaceholder("Set the bot status")
    .addOptions(
      { label: "Online", value: "online", default: presence.status === "online" },
      { label: "Idle", value: "idle", default: presence.status === "idle" },
      { label: "Do Not Disturb", value: "dnd", default: presence.status === "dnd" },
    );

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("admin:toggle")
      .setLabel(presence.rotating ? "Turn rotation off" : "Turn rotation on")
      .setStyle(presence.rotating ? ButtonStyle.Secondary : ButtonStyle.Success),
    new ButtonBuilder()
      .setCustomId("admin:next")
      .setLabel("Next presence")
      .setStyle(ButtonStyle.Primary)
      .setDisabled(presence.presets.length < 2),
    new ButtonBuilder()
      .setCustomId("admin:add")
      .setLabel("Add presence")
      .setStyle(ButtonStyle.Secondary),
  );

  return [new ActionRowBuilder().addComponents(statusMenu), buttons];
}

function panelReply(interaction) {
  return { embeds: [panelEmbed(interaction.user.username)], components: panelComponents() };
}

/** The public "no permission" answer, still an embed with the footer. */
function denied(interaction) {
  return interaction.reply({
    embeds: [embedFor(interaction.user.username).setTitle("You need the Manage Server permission.")],
  });
}

async function openPanel(interaction) {
  if (!isAdmin(interaction)) {
    await denied(interaction);
    return;
  }

  await interaction.reply(panelReply(interaction));
}

async function handlePanel(interaction) {
  if (!isAdmin(interaction)) {
    await denied(interaction);
    return;
  }

  if (interaction.isStringSelectMenu() && interaction.customId === "admin:status") {
    presence.status = interaction.values[0];
    showPresence(interaction.client);
    await interaction.update(panelReply(interaction));
    return;
  }

  if (interaction.isButton() && interaction.customId === "admin:toggle") {
    presence.rotating = !presence.rotating;
    showPresence(interaction.client);
    await interaction.update(panelReply(interaction));
    return;
  }

  if (interaction.isButton() && interaction.customId === "admin:next") {
    presence.index = (presence.index + 1) % presence.presets.length;
    showPresence(interaction.client);
    await interaction.update(panelReply(interaction));
    return;
  }

  if (interaction.isButton() && interaction.customId === "admin:add") {
    const modal = new ModalBuilder()
      .setCustomId("admin:add-modal")
      .setTitle("Add a presence")
      .addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId("text")
            .setLabel("Text, for example: Watching the HSL network")
            .setStyle(TextInputStyle.Short)
            .setMaxLength(128)
            .setRequired(true),
        ),
      );

    await interaction.showModal(modal);
  }
}

async function handleAddPresence(interaction) {
  if (!isAdmin(interaction)) {
    await denied(interaction);
    return;
  }

  const text = interaction.fields.getTextInputValue("text").trim();
  const match = /^(playing|watching|listening|competing)\s+(.+)$/i.exec(text);

  const type = match
    ? {
        playing: ActivityType.Playing,
        watching: ActivityType.Watching,
        listening: ActivityType.Listening,
        competing: ActivityType.Competing,
      }[match[1].toLowerCase()]
    : ActivityType.Playing;
  const name = (match ? match[2] : text).slice(0, 128);

  presence.presets.push({ type, name });
  showPresence(interaction.client);

  await interaction.reply(panelReply(interaction));
}

// ---- Member role ------------------------------------------------------------------------

async function giveMemberRole(member) {
  try {
    await member.roles.add(CONFIG.memberRoleId);
    console.log(`gave ${CONFIG.memberRoleId} to ${member.user.tag} in ${member.guild.id}`);
  } catch (err) {
    console.error(
      `failed to give ${CONFIG.memberRoleId} to ${member.user.tag} in ${member.guild.id}:`,
      err.message,
    );
  }
}

/** Gives the role after `delay` ms, unless the member already has it. */
function scheduleMemberRole(member, delay) {
  if (member.roles.cache.has(CONFIG.memberRoleId)) {
    return;
  }

  setTimeout(() => giveMemberRole(member), Math.max(delay, 0));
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
    return;
  }

  for (const member of members.values()) {
    if (member.user.bot || member.roles.cache.has(CONFIG.memberRoleId)) {
      continue;
    }

    const waited = Date.now() - member.joinedTimestamp;
    scheduleMemberRole(member, CONFIG.joinWaitMs - waited);
  }
}

async function announceStartup(client) {
  const channel = await client.channels.fetch(CONFIG.startupChannelId).catch(() => null);
  if (!channel || !channel.isTextBased()) {
    console.error(`startup channel ${CONFIG.startupChannelId} is not reachable`);
    return;
  }

  const embed = embedFor("TFH Automation")
    .setTitle("TFH Automation is online")
    .setDescription(`Bot **${client.user.username}** started and is ready to use.`);

  await channel.send({ embeds: [embed] }).catch((err) => {
    console.error("failed to send the startup embed:", err.message);
  });
}

// ---- Discord client ---------------------------------------------------------------------

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`TFH Automation online as ${readyClient.user.tag}`);

  startPresence(readyClient);

  for (const [guildId, guild] of readyClient.guilds.cache) {
    try {
      await guild.commands.set(commands);
      console.log(`registered ${commands.length} slash command(s) in ${guildId}`);
    } catch (err) {
      console.error(`failed to register slash commands in ${guildId}:`, err.message);
    }

    catchUpMemberRoles(guild).catch((err) =>
      console.error(`failed to catch up member roles in ${guildId}:`, err.message),
    );
  }

  await announceStartup(readyClient);
});

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (interaction.isChatInputCommand()) {
      if (interaction.commandName === "ping") {
        await handlePing(interaction);
      } else if (interaction.commandName === "admin") {
        await openPanel(interaction);
      }
      return;
    }

    if (interaction.isModalSubmit() && interaction.customId === "admin:add-modal") {
      await handleAddPresence(interaction);
      return;
    }

    if (interaction.isStringSelectMenu() || interaction.isButton()) {
      await handlePanel(interaction);
    }
  } catch (err) {
    console.error("failed to handle an interaction:", err.message);
  }
});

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
}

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
    res.end(client.isReady() ? "TFH Automation online" : "starting");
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
