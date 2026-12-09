"use strict";

// TFH Automation — Discord bot for Transport for Helsinki.
//
// Rules for every answer:
//   * it is an embed,
//   * it is public, never ephemeral (private),
//   * its footer is "TFH Automation | HH:MM | requested by <user>".

const http = require("node:http");
const {
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  SlashCommandBuilder,
} = require("discord.js");

const CONFIG = {
  // Role every new member gets after the waiting time.
  memberRoleId: "1580361242751672470",
  // Channel that gets an embed when the bot starts.
  startupChannelId: "1580366913958187079",
  // How long a new member waits without access.
  joinWaitMs: 3 * 60 * 1000,
  // Homedroid Deploy gives $PORT and expects the app to listen on it.
  healthPort: Number(process.env.PORT) || 8080,
  // The app runs with a UTC clock, so the footer time names the zone itself.
  timeZone: "Europe/Helsinki",
};

const commands = [
  new SlashCommandBuilder().setName("ping").setDescription("Show the bot's latency.").toJSON(),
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
    console.error(`failed to send the startup embed:`, err.message);
  });
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`TFH Automation online as ${readyClient.user.tag}`);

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
  if (!interaction.isChatInputCommand() || interaction.commandName !== "ping") {
    return;
  }

  const apiStart = Date.now();
  let api = "failed";
  try {
    await client.user.fetch();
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

  await interaction.editReply({ embeds: [embed] }).catch((err) => {
    console.error("failed to update the /ping answer:", err.message);
  });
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
