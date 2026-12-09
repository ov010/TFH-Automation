// TFH Automation — Node.js version for Homedroid Deploy.
// Rules: every answer is an embed, never a private embed, and every embed
// carries the footer "TFH Automation | HH:MM | requested by <user>".

const http = require("node:http");
const {
  Client,
  EmbedBuilder,
  Events,
  GatewayIntentBits,
  SlashCommandBuilder,
} = require("discord.js");

// Role every new member gets after the waiting time.
const MEMBER_ROLE = "1580361242751672470";
// How long a new member waits without access (3 minutes).
const JOIN_WAIT_MS = 3 * 60 * 1000;

const commands = [new SlashCommandBuilder().setName("ping").setDescription("Show the bot's latency.").toJSON()];

/** Footer of every embed: "TFH Automation | time | requested by". */
function footer(user) {
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date());

  return `TFH Automation | ${time} | requested by ${user}`;
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
});

client.once(Events.ClientReady, async (readyClient) => {
  console.log(`TFH Automation online as ${readyClient.user.tag}`);

  // Guild commands show up at once, unlike global ones.
  for (const [guildId, guild] of readyClient.guilds.cache) {
    try {
      await guild.commands.set(commands);
      console.log(`registered ${commands.length} slash command(s) in ${guildId}`);
    } catch (err) {
      console.error(`failed to register slash commands in ${guildId}:`, err.message);
    }
  }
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

  // Embed body text is smaller than normal message text, so the result goes
  // in the title, which is the largest text an embed can show.
  const embed = new EmbedBuilder()
    .setTitle(`Pong! 🏓 round trip: ${roundTrip} ms · API: ${api}`)
    .setFooter({ text: footer(interaction.user.username) });

  await interaction.editReply({ embeds: [embed] });
});

// A new member has no access at first. After the wait, give them MEMBER_ROLE.
client.on(Events.GuildMemberAdd, (member) => {
  const tag = member.user.tag;
  const guildId = member.guild.id;

  setTimeout(async () => {
    try {
      await member.roles.add(MEMBER_ROLE);
      console.log(`gave ${MEMBER_ROLE} to ${tag} in ${guildId}`);
    } catch (err) {
      console.error(`failed to give ${MEMBER_ROLE} to ${tag} in ${guildId}:`, err.message);
    }
  }, JOIN_WAIT_MS);
});

const token = process.env.DISCORD_TOKEN;
if (!token) {
  console.error("DISCORD_TOKEN is not set. Add it to the deployment environment variables.");
  process.exit(1);
}

client.login(token);

// Homedroid Deploy expects the app to listen on $PORT. The bot does not need
// a port, so this small server only reports that it is alive.
const port = Number(process.env.PORT) || 8080;
http
  .createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(client.isReady() ? "TFH Automation online" : "starting");
  })
  .listen(port, () => console.log(`health check on port ${port}`));
