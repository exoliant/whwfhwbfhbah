// botManager.js
// Reads data/bots.json and starts a fully independent discord.js client
// for each bot. Each bot only responds in its own designated guild,
// has its own metadata fields, security codes, and user data.

require('dotenv').config();

const crypto = require('crypto');

const {
  Client,
  GatewayIntentBits,
  PermissionFlagsBits,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require('discord.js');

const {
  getUserToken,
  setUserMetadata,
  getUserMetadata,
  loadSecurityCode,
  saveSecurityCode,
} = require('./database/db');

const {
  readBotsConfig,
  getBotConfig,
  addMetadataField,
  registerMetadata,
  syncUserMetadata,
} = require('./linkedRoles');

const PUBLIC_URL = (process.env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, '');

// ── Security code helpers ─────────────────────────────────────────────────────

function generateCode() {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.randomBytes(128);
  let code = '';
  for (let i = 0; i < bytes.length && code.length < 32; i++) {
    if (bytes[i] < Math.floor(256 / chars.length) * chars.length) {
      code += chars[bytes[i] % chars.length];
    }
  }
  while (code.length < 32) code += chars[crypto.randomInt(chars.length)];
  return code;
}

async function rotateCode(botConfig, client) {
  const newCode = generateCode();
  saveSecurityCode(botConfig.id, newCode);

  if (!botConfig.codeChannelId) {
    console.warn(`[${botConfig.id}] No codeChannelId — new code saved to security file.`);
    return newCode;
  }

  let channel = null;
  for (const guild of client.guilds.cache.values()) {
    const found = guild.channels.cache.get(botConfig.codeChannelId);
    if (found) { channel = found; break; }
  }

  if (!channel) {
    console.error(`[${botConfig.id}] Channel ${botConfig.codeChannelId} not found.`);
    return newCode;
  }

  const prefix = botConfig.prefix || '!';
  await channel.send(
    '🔐 **New Security Code**\n' +
    'The previous code was just used. Here is the new one:\n' +
    `\`\`\`\n${newCode}\n\`\`\`\n` +
    `Required for \`${prefix}assign\`, \`${prefix}deassign\`, \`${prefix}addmeta\`.`
  );

  return newCode;
}

function verifyCode(botConfig, codeArg) {
  const current = loadSecurityCode(botConfig.id, botConfig.initialSecurityCode);
  if (!current) return `No security code configured for bot "${botConfig.id}".`;
  if (codeArg !== current) return 'Invalid security code.';
  return null; // null = valid
}

// ── Single bot client setup ───────────────────────────────────────────────────

function setupBotClient(botConfig) {
  const prefix = botConfig.prefix || '!';
  const botId  = botConfig.id;

  // Per-bot modal session tracking
  const pendingModalUsers = new Map();

  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  client.once('ready', async () => {
    console.log(`[${botId}] Logged in as ${client.user.tag}`);
    const code = loadSecurityCode(botId, botConfig.initialSecurityCode);
    if (!code) console.warn(`[${botId}] ⚠️  No security code set`);
    else console.log(`[${botId}] Security code loaded`);

    if (botConfig.fields && botConfig.fields.length > 0) {
      try { await registerMetadata(botConfig); }
      catch (err) { console.error(`[${botId}] Metadata registration failed:`, err.message); }
    }
  });

  // ── Interactions (buttons + modals) ──────────────────────────────────────
  client.on('interactionCreate', async (interaction) => {

    // Button: open addmeta modal
    if (interaction.isButton() && interaction.customId.startsWith(`addmeta_btn_${botId}_`)) {
      const authorizedId = interaction.customId.replace(`addmeta_btn_${botId}_`, '');

      if (interaction.user.id !== authorizedId) {
        return interaction.reply({ content: '❌ This button is not for you.', ephemeral: true });
      }

      const expiry = pendingModalUsers.get(authorizedId);
      if (!expiry || Date.now() > expiry) {
        pendingModalUsers.delete(authorizedId);
        return interaction.reply({ content: '❌ Session expired. Run the command again.', ephemeral: true });
      }

      // Discord automatically shows the personal info warning on all modals
      const modal = new ModalBuilder()
        .setCustomId(`addmeta_modal_${botId}_${authorizedId}`)
        .setTitle(`Add Metadata Field — ${botConfig.name || botId}`);

      modal.addComponents(
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('field_key')
            .setLabel('Variable Name (lowercase + underscores only)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('is_leader')
            .setMinLength(1).setMaxLength(50).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('field_name')
            .setLabel('Display Name (shown in Discord role settings)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Leader')
            .setMinLength(1).setMaxLength(100).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('field_description')
            .setLabel('Description (shown to server admins)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('User holds a leadership position')
            .setMinLength(1).setMaxLength(200).setRequired(true)
        ),
        new ActionRowBuilder().addComponents(
          new TextInputBuilder()
            .setCustomId('platform_name')
            .setLabel('Platform Name (shown on connection card)')
            .setStyle(TextInputStyle.Short)
            .setPlaceholder('Exoliantian Management')
            .setMinLength(1).setMaxLength(100).setRequired(true)
        ),
      );

      return interaction.showModal(modal);
    }

    // Modal submit: validate and save new field
    if (interaction.isModalSubmit() && interaction.customId.startsWith(`addmeta_modal_${botId}_`)) {
      const authorizedId = interaction.customId.replace(`addmeta_modal_${botId}_`, '');

      if (interaction.user.id !== authorizedId) {
        return interaction.reply({ content: '❌ Not authorised.', ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });

      const fieldKey     = interaction.fields.getTextInputValue('field_key').trim();
      const fieldName    = interaction.fields.getTextInputValue('field_name').trim();
      const fieldDesc    = interaction.fields.getTextInputValue('field_description').trim();
      const platformName = interaction.fields.getTextInputValue('platform_name').trim();

      // Reject any capital letters in variable name
      if (/[A-Z]/.test(fieldKey)) {
        return interaction.editReply(
          `❌ Variable name cannot contain capitals.\nTry: \`${fieldKey.toLowerCase()}\``
        );
      }

      if (!/^[a-z][a-z0-9_]*$/.test(fieldKey)) {
        return interaction.editReply(
          '❌ Variable name must start with a letter and only use `a-z`, `0-9`, `_`'
        );
      }

      try {
        addMetadataField(botId, { key: fieldKey, name: fieldName, description: fieldDesc, type: 7, platformName });

        // Re-read updated config and push to Discord
        const updatedConfig = getBotConfig(botId);
        await registerMetadata(updatedConfig);

        pendingModalUsers.delete(authorizedId);
        await rotateCode(botConfig, client);

        return interaction.editReply(
          `✅ Field added to **${botConfig.name || botId}**!\n` +
          '```\n' +
          `Variable Name : ${fieldKey}\n` +
          `Display Name  : ${fieldName}\n` +
          `Description   : ${fieldDesc}\n` +
          `Platform Name : ${platformName}\n` +
          '```\n' +
          `Use \`${prefix}assign @user ${fieldKey} true <code>\` to assign it.`
        );
      } catch (err) {
        return interaction.editReply(`❌ Failed: ${err.message}`);
      }
    }
  });

  // ── Prefix commands ───────────────────────────────────────────────────────
  client.on('messageCreate', async (message) => {
    if (message.author.bot) return;
    if (!message.content.startsWith(prefix)) return;

    // No guild restriction — bot responds in any server it's added to

    const args    = message.content.slice(prefix.length).trim().split(/\s+/);
    const command = args.shift().toLowerCase();

    // !help ──────────────────────────────────────────────────────────────────
    if (command === 'help') {
      return message.reply(
        `**${botConfig.name || botId} Commands**\n` +
        '```\n' +
        `${prefix}verify\n` +
        `  Link your account or refresh your Linked Role.\n\n` +
        `${prefix}assign @user <field> <true/false> <code>\n` +
        `  Set a metadata field for a user.\n\n` +
        `${prefix}assign @user username <name> <code>\n` +
        `  Set the platform username shown in Discord Connections.\n\n` +
        `${prefix}deassign @user <code>\n` +
        `  Remove all roles from a user.\n\n` +
        `${prefix}addmeta <code>\n` +
        `  Add a new metadata field via Discord form.\n\n` +
        `${prefix}listmeta\n` +
        `  Show all registered metadata fields for this bot.\n\n` +
        `${prefix}roles @user\n` +
        `  Show current metadata values for a user.\n` +
        '```'
      );
    }

    // !verify ────────────────────────────────────────────────────────────────
    if (command === 'verify') {
      const userId = message.author.id;
      const token  = await getUserToken(botId, userId);

      if (!token) {
        return message.reply(
          `You haven't linked your account yet.\n` +
          `Click here to verify: **${PUBLIC_URL}/linked-role/${botId}**`
        );
      }

      try {
        const currentConfig = getBotConfig(botId);
        await syncUserMetadata(currentConfig, userId);
        return message.reply('✅ Your Linked Role has been refreshed!');
      } catch (err) {
        console.error(`[${botId}] Sync error:`, err);
        return message.reply(
          `⚠️ Couldn't refresh. Token may have expired.\n` +
          `Re-link here: **${PUBLIC_URL}/linked-role/${botId}**`
        );
      }
    }

    // !listmeta ──────────────────────────────────────────────────────────────
    if (command === 'listmeta') {
      const config = getBotConfig(botId);
      const fields = config?.fields || [];

      if (fields.length === 0) {
        return message.reply(`No fields registered yet. Use \`${prefix}addmeta <code>\` to add one.`);
      }

      const lines = fields.map((f) => `• \`${f.key}\` — **${f.name}**: ${f.description}`).join('\n');
      return message.reply(`**${config.platformName} — Metadata Fields**\n${lines}`);
    }

    // !roles @user ───────────────────────────────────────────────────────────
    if (command === 'roles') {
      const target = message.mentions.users.first();
      if (!target) return message.reply(`Usage: ${prefix}roles @user`);

      const meta = getUserMetadata(botId, target.id);
      if (!meta) return message.reply(`${target.username} hasn't linked yet.`);

      const config = getBotConfig(botId);
      const lines  = (config?.fields || []).map(
        (f) => `${f.name.padEnd(20)}: ${meta[f.key] ? 'Yes' : 'No'}`
      ).join('\n');

      return message.reply(
        `**${target.username}'s roles on ${config?.platformName}:**\n` +
        '```\n' +
        `Platform Username    : ${meta.platform_username}\n` +
        (lines || '(no fields registered yet)') + '\n' +
        '```'
      );
    }

    // !addmeta <code> ────────────────────────────────────────────────────────
    if (command === 'addmeta') {
      const codeArg = args[0];
      if (!codeArg) return message.reply(`Usage: ${prefix}addmeta <code>`);

      const codeError = verifyCode(botConfig, codeArg);
      if (codeError) return message.reply(`❌ ${codeError}`);

      const userId = message.author.id;
      try { await message.delete(); } catch {}

      pendingModalUsers.set(userId, Date.now() + 5 * 60 * 1000);

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`addmeta_btn_${botId}_${userId}`)
          .setLabel('📝 Open Metadata Form')
          .setStyle(ButtonStyle.Primary)
      );

      const reply = await message.channel.send({
        content: `<@${userId}> Click below to open the form. Expires in 5 minutes.`,
        components: [row],
      });

      setTimeout(() => {
        reply.delete().catch(() => {});
        pendingModalUsers.delete(userId);
      }, 5 * 60 * 1000);
    }

    // !assign @user <field> <value> <code> ───────────────────────────────────
    if (command === 'assign') {
      const target   = message.mentions.users.first();
      const fieldArg = args[1]?.toLowerCase();
      const valueArg = args[2]?.toLowerCase();
      const codeArg  = args[3];

      if (!target || !fieldArg || !valueArg || !codeArg) {
        return message.reply(`Usage: ${prefix}assign @user <field> <value> <code>`);
      }

      const codeError = verifyCode(botConfig, codeArg);
      if (codeError) return message.reply(`❌ ${codeError}`);

      try { await message.delete(); } catch {}

      const token = await getUserToken(botId, target.id);
      if (!token) {
        return message.channel.send(
          `❌ ${target.username} hasn't linked yet. They need to run \`${prefix}verify\` first.`
        );
      }

      if (fieldArg === 'username') {
        const displayName = args[2];
        setUserMetadata(botId, target.id, { platform_username: displayName });
        const currentConfig = getBotConfig(botId);
        await syncUserMetadata(currentConfig, target.id);
        await rotateCode(botConfig, client);
        return message.channel.send(
          `✅ Updated **${target.username}**'s platform username to **${displayName}**.\n` +
          `🔐 Code rotated. Check <#${botConfig.codeChannelId}> for the new one.`
        );
      }

      const config = getBotConfig(botId);
      const field  = (config?.fields || []).find((f) => f.key === fieldArg);
      if (!field) {
        const keys = (config?.fields || []).map((f) => `\`${f.key}\``).join(', ') || 'none';
        return message.channel.send(
          `❌ Unknown field \`${fieldArg}\`.\nRegistered fields: ${keys}`
        );
      }

      const value = valueArg === 'true' || valueArg === '1' || valueArg === 'yes';
      setUserMetadata(botId, target.id, { [fieldArg]: value });
      await syncUserMetadata(config, target.id);
      await rotateCode(botConfig, client);

      return message.channel.send(
        `✅ Set **${field.name}** to **${value}** for **${target.username}**.\n` +
        `🔐 Code rotated. Check <#${botConfig.codeChannelId}> for the new one.`
      );
    }

    // !deassign @user <code> ─────────────────────────────────────────────────
    if (command === 'deassign') {
      const target  = message.mentions.users.first();
      const codeArg = args[1];

      if (!target || !codeArg) {
        return message.reply(`Usage: ${prefix}deassign @user <code>`);
      }

      const codeError = verifyCode(botConfig, codeArg);
      if (codeError) return message.reply(`❌ ${codeError}`);

      try { await message.delete(); } catch {}

      const token = await getUserToken(botId, target.id);
      if (!token) return message.channel.send(`❌ ${target.username} hasn't linked yet.`);

      const config  = getBotConfig(botId);
      const updates = {};
      for (const field of config?.fields || []) updates[field.key] = false;
      setUserMetadata(botId, target.id, updates);
      await syncUserMetadata(config, target.id);
      await rotateCode(botConfig, client);

      return message.channel.send(
        `✅ All roles removed from **${target.username}**.\n` +
        `🔐 Code rotated. Check <#${botConfig.codeChannelId}> for the new one.`
      );
    }
  });

  client.login(botConfig.botToken);
  return client;
}

// ── Start all bots ────────────────────────────────────────────────────────────

function startAllBots() {
  const { bots } = readBotsConfig();

  if (!bots || bots.length === 0) {
    console.log('[botManager] No bots in data/bots.json — add a bot config to get started.');
    return [];
  }

  const clients = [];
  for (const botConfig of bots) {
    try {
      clients.push(setupBotClient(botConfig));
      console.log(`[botManager] Starting: ${botConfig.id} (${botConfig.name || 'unnamed'})`);
    } catch (err) {
      console.error(`[botManager] Failed to start ${botConfig.id}:`, err.message);
    }
  }

  console.log(`[botManager] ${clients.length} bot(s) running.`);
  return clients;
}

module.exports = { startAllBots };
