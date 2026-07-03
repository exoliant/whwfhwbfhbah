// bot.js
require('dotenv').config();

const crypto = require('crypto');
const fs     = require('fs');
const path   = require('path');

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

const { getUserToken, setUserMetadata, getUserMetadata } = require('./database/db');
const { syncUserMetadata, addMetadataField, registerMetadata, readMetadataConfig } = require('./linkedRoles');

const {
  DISCORD_BOT_TOKEN,
  PUBLIC_URL   = 'http://localhost:3000',
  PREFIX       = '!',
  SECURITY_CODE,
  CODE_CHANNEL_ID,
} = process.env;

const SECURITY_FILE = path.join(__dirname, 'data', 'security.json');

// Tracks users who have been authorized to open the addmeta modal
// Map<userId, expiryTimestamp>
const pendingModalUsers = new Map();

// ── Security code helpers ─────────────────────────────────────────────────────

function loadSecurityCode() {
  try {
    const raw  = fs.readFileSync(SECURITY_FILE, 'utf8').trim();
    const data = raw ? JSON.parse(raw) : {};
    if (data.code) return data.code;
  } catch {}
  return SECURITY_CODE || null;
}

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

function saveSecurityCode(code) {
  fs.writeFileSync(SECURITY_FILE, JSON.stringify({ code }, null, 2), 'utf8');
}

async function rotateCode(client) {
  const newCode = generateCode();
  saveSecurityCode(newCode);

  if (!CODE_CHANNEL_ID) {
    console.warn(`[security] No CODE_CHANNEL_ID set. New code: ${newCode}`);
    return newCode;
  }

  let targetChannel = null;
  for (const guild of client.guilds.cache.values()) {
    const found = guild.channels.cache.get(CODE_CHANNEL_ID);
    if (found) { targetChannel = found; break; }
  }

  if (!targetChannel) {
    console.error(`[security] Channel ${CODE_CHANNEL_ID} not found. New code saved to security.json.`);
    return newCode;
  }

  await targetChannel.send(
    '🔐 **New Security Code**\n' +
    'The previous code was just used. Here is the new one:\n' +
    `\`\`\`\n${newCode}\n\`\`\`\n` +
    `Keep this private. Required for \`${PREFIX}assign\`, \`${PREFIX}deassign\`, and \`${PREFIX}addmeta\`.`
  );

  return newCode;
}

function verifyCode(codeArg) {
  const current = loadSecurityCode();
  if (!current) return 'No security code is configured. Set `SECURITY_CODE` in your environment.';
  if (codeArg !== current) return 'Invalid security code.';
  return null; // null = valid
}

// ── Bot startup ───────────────────────────────────────────────────────────────

function startBot() {
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
    ],
  });

  client.once('ready', () => {
    console.log(`Bot logged in as ${client.user.tag}`);
    console.log(`Prefix: ${PREFIX}  |  Commands: verify, assign, deassign, addmeta, listmeta, roles, help`);
    const code = loadSecurityCode();
    if (!code) console.warn('[security] ⚠️  No security code set. Add SECURITY_CODE to .env');
    else console.log('[security] Security code loaded.');
  });

  // ── Interaction handler (buttons + modals) ──────────────────────────────────
  client.on('interactionCreate', async (interaction) => {

    // ── Button: open the addmeta modal ────────────────────────────────────────
    if (interaction.isButton() && interaction.customId.startsWith('addmeta_btn_')) {
      const authorizedUserId = interaction.customId.replace('addmeta_btn_', '');

      // Only the user who ran !addmeta can open this
      if (interaction.user.id !== authorizedUserId) {
        return interaction.reply({ content: '❌ This button is not for you.', ephemeral: true });
      }

      // Check the pending auth hasn't expired
      const expiry = pendingModalUsers.get(authorizedUserId);
      if (!expiry || Date.now() > expiry) {
        pendingModalUsers.delete(authorizedUserId);
        return interaction.reply({ content: '❌ This session has expired. Run the command again.', ephemeral: true });
      }

      // Build the modal — Discord automatically shows the personal info warning
      const modal = new ModalBuilder()
        .setCustomId(`addmeta_modal_${authorizedUserId}`)
        .setTitle('Add Metadata Field');

      const keyInput = new TextInputBuilder()
        .setCustomId('field_key')
        .setLabel('Variable Name (lowercase, underscores only)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('is_leader')
        .setMinLength(1)
        .setMaxLength(50)
        .setRequired(true);

      const nameInput = new TextInputBuilder()
        .setCustomId('field_name')
        .setLabel('Display Name (shown in Discord role settings)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Leader')
        .setMinLength(1)
        .setMaxLength(100)
        .setRequired(true);

      const descInput = new TextInputBuilder()
        .setCustomId('field_description')
        .setLabel('Description (shown to server admins)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('User holds a leadership position on the platform')
        .setMinLength(1)
        .setMaxLength(200)
        .setRequired(true);

      const platformNameInput = new TextInputBuilder()
        .setCustomId('platform_name')
        .setLabel('Platform Name (shown on connection card)')
        .setStyle(TextInputStyle.Short)
        .setPlaceholder('Exoliantian Management')
        .setMinLength(1)
        .setMaxLength(100)
        .setRequired(true);

      modal.addComponents(
        new ActionRowBuilder().addComponents(keyInput),
        new ActionRowBuilder().addComponents(nameInput),
        new ActionRowBuilder().addComponents(descInput),
        new ActionRowBuilder().addComponents(platformNameInput),
      );

      return interaction.showModal(modal);
    }

    // ── Modal submit: validate and save the new field ─────────────────────────
    if (interaction.isModalSubmit() && interaction.customId.startsWith('addmeta_modal_')) {
      const authorizedUserId = interaction.customId.replace('addmeta_modal_', '');

      if (interaction.user.id !== authorizedUserId) {
        return interaction.reply({ content: '❌ Not authorised.', ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });

      const fieldKey      = interaction.fields.getTextInputValue('field_key').trim();
      const fieldName     = interaction.fields.getTextInputValue('field_name').trim();
      const fieldDesc     = interaction.fields.getTextInputValue('field_description').trim();
      const platformName  = interaction.fields.getTextInputValue('platform_name').trim();

      // ── Validate variable name ───────────────────────────────────────────────
      // No capitals allowed — reject immediately if any uppercase found
      if (/[A-Z]/.test(fieldKey)) {
        return interaction.editReply(
          '❌ Variable name cannot contain capital letters.\n' +
          `You typed: \`${fieldKey}\`\n` +
          `Try: \`${fieldKey.toLowerCase()}\``
        );
      }

      // Only allow lowercase letters, numbers, and underscores
      if (!/^[a-z][a-z0-9_]*$/.test(fieldKey)) {
        return interaction.editReply(
          '❌ Variable name must start with a letter and contain only:\n' +
          '`a-z`, `0-9`, `_` (underscores)\n' +
          `You typed: \`${fieldKey}\``
        );
      }

      // ── Save the field ───────────────────────────────────────────────────────
      try {
        addMetadataField({
          key:          fieldKey,
          name:         fieldName,
          description:  fieldDesc,
          type:         7,           // BOOLEAN_EQUAL — all fields are boolean
          platformName: platformName, // updates global platform name
        });

        // Re-register the updated schema with Discord
        await registerMetadata();

        // Clean up pending session
        pendingModalUsers.delete(authorizedUserId);

        // Rotate code after successful use
        await rotateCode(client);

        return interaction.editReply(
          `✅ Metadata field added successfully!\n` +
          '```\n' +
          `Variable Name  : ${fieldKey}\n` +
          `Display Name   : ${fieldName}\n` +
          `Description    : ${fieldDesc}\n` +
          `Platform Name  : ${platformName}\n` +
          '```\n' +
          `🔐 Security code rotated. Check <#${CODE_CHANNEL_ID}> for the new one.\n\n` +
          `You can now use \`${PREFIX}assign @user ${fieldKey} true <code>\` to assign it.`
        );
      } catch (err) {
        console.error('Error saving metadata field:', err);
        return interaction.editReply(`❌ Failed to save: ${err.message}`);
      }
    }
  });

  // ── Message command handler ───────────────────────────────────────────────
  client.on('messageCreate', async (message) => {
    if (message.author.bot) return;
    if (!message.content.startsWith(PREFIX)) return;

    const args    = message.content.slice(PREFIX.length).trim().split(/\s+/);
    const command = args.shift().toLowerCase();

    // ── !help ─────────────────────────────────────────────────────────────────
    if (command === 'help') {
      return message.reply(
        '**Linked Roles Commands**\n' +
        '```\n' +
        `${PREFIX}verify\n` +
        `  Link your account or refresh your Linked Role.\n\n` +
        `${PREFIX}assign @user <field> <true/false> <code>\n` +
        `  Set a metadata field for a user. Requires security code.\n` +
        `  Example: ${PREFIX}assign @Nova is_leader true <code>\n\n` +
        `${PREFIX}assign @user username <name> <code>\n` +
        `  Set the platform username shown in Discord Connections.\n\n` +
        `${PREFIX}deassign @user <code>\n` +
        `  Remove all roles from a user (sets everything to false).\n\n` +
        `${PREFIX}addmeta <code>\n` +
        `  Add a new metadata field via a Discord form.\n\n` +
        `${PREFIX}listmeta\n` +
        `  Show all currently registered metadata fields.\n\n` +
        `${PREFIX}roles @user\n` +
        `  Show the current metadata values for a user.\n` +
        '```'
      );
    }

    // ── !verify ───────────────────────────────────────────────────────────────
    if (command === 'verify') {
      const userId = message.author.id;
      const token  = await getUserToken(userId);

      if (!token) {
        return message.reply(
          `You haven't linked your account yet.\n` +
          `Click here to verify: **${PUBLIC_URL}/linked-role**`
        );
      }

      try {
        await syncUserMetadata(userId);
        return message.reply('✅ Your Linked Role has been refreshed!');
      } catch (err) {
        console.error('Sync error for', userId, err);
        return message.reply(
          `⚠️ Couldn't refresh your metadata. Your token may have expired.\n` +
          `Re-link here: **${PUBLIC_URL}/linked-role**`
        );
      }
    }

    // ── !listmeta ─────────────────────────────────────────────────────────────
    if (command === 'listmeta') {
      const config = readMetadataConfig();

      if (config.fields.length === 0) {
        return message.reply(
          `No metadata fields registered yet.\nUse \`${PREFIX}addmeta <code>\` to add one.`
        );
      }

      const lines = config.fields.map(
        (f) => `• \`${f.key}\` — ${f.name}: ${f.description}`
      ).join('\n');

      return message.reply(
        `**Registered Metadata Fields** (Platform: ${config.platformName})\n${lines}`
      );
    }

    // ── !roles @user ──────────────────────────────────────────────────────────
    if (command === 'roles') {
      const target = message.mentions.users.first();
      if (!target) return message.reply(`Usage: ${PREFIX}roles @user`);

      const meta = getUserMetadata(target.id);
      if (!meta) return message.reply(`${target.username} hasn't linked their account yet.`);

      const config = readMetadataConfig();
      const lines  = config.fields.map(
        (f) => `${f.name.padEnd(20)}: ${meta[f.key] ? 'Yes' : 'No'}`
      ).join('\n');

      return message.reply(
        `**${target.username}'s platform roles:**\n` +
        '```\n' +
        `Platform Username    : ${meta.platform_username}\n` +
        (lines || '(no fields registered yet)') + '\n' +
        '```'
      );
    }

    // ── !addmeta <code> ───────────────────────────────────────────────────────
    if (command === 'addmeta') {
      const codeArg = args[0];

      if (!codeArg) {
        return message.reply(`Usage: ${PREFIX}addmeta <code>`);
      }

      const codeError = verifyCode(codeArg);
      if (codeError) return message.reply(`❌ ${codeError}`);

      const userId = message.author.id;

      // Delete the command message to hide the security code from chat
      try { await message.delete(); } catch {}

      // Register this user as authorized to open the modal (5 min window)
      pendingModalUsers.set(userId, Date.now() + 5 * 60 * 1000);

      // NOTE: code rotates AFTER modal submit, not here
      // (so if they abandon the modal the code is still safe to use again)

      const row = new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(`addmeta_btn_${userId}`)
          .setLabel('📝 Open Metadata Form')
          .setStyle(ButtonStyle.Primary)
      );

      const reply = await message.channel.send({
        content: `<@${userId}> Click below to open the form. This expires in 5 minutes.`,
        components: [row],
      });

      // Auto-delete the button message after 5 minutes
      setTimeout(() => {
        reply.delete().catch(() => {});
        pendingModalUsers.delete(userId);
      }, 5 * 60 * 1000);
    }

    // ── !assign @user <field> <value> <code> ─────────────────────────────────
    if (command === 'assign') {
      const target    = message.mentions.users.first();
      const fieldArg  = args[1]?.toLowerCase();
      const valueArg  = args[2]?.toLowerCase();
      const codeArg   = args[3];

      if (!target || !fieldArg || !valueArg || !codeArg) {
        return message.reply(
          `Usage: ${PREFIX}assign @user <field> <value> <code>\n` +
          `Example: ${PREFIX}assign @Nova is_leader true <code>`
        );
      }

      const codeError = verifyCode(codeArg);
      if (codeError) return message.reply(`❌ ${codeError}`);

      // Delete to hide the code from chat
      try { await message.delete(); } catch {}

      const token = await getUserToken(target.id);
      if (!token) {
        return message.channel.send(
          `❌ ${target.username} hasn't linked their account yet.\n` +
          `They need to run \`${PREFIX}verify\` first.`
        );
      }

      // Handle platform username separately
      if (fieldArg === 'username') {
        const displayName = args[2];
        setUserMetadata(target.id, { platform_username: displayName });
        await syncUserMetadata(target.id);
        await rotateCode(client);
        return message.channel.send(
          `✅ Updated ${target.username}'s platform username to **${displayName}**.\n` +
          `🔐 Security code rotated. Check <#${CODE_CHANNEL_ID}> for the new one.`
        );
      }

      // Validate that the field exists in registered metadata
      const config = readMetadataConfig();
      const field  = config.fields.find((f) => f.key === fieldArg);
      if (!field) {
        return message.channel.send(
          `❌ Unknown field \`${fieldArg}\`.\n` +
          `Registered fields: ${config.fields.map((f) => `\`${f.key}\``).join(', ') || 'none'}\n` +
          `Use \`${PREFIX}listmeta\` to see all fields.`
        );
      }

      try {
        const value = valueArg === 'true' || valueArg === '1' || valueArg === 'yes';
        setUserMetadata(target.id, { [fieldArg]: value });
        await syncUserMetadata(target.id);
        await rotateCode(client);

        return message.channel.send(
          `✅ Set **${field.name}** to **${value}** for ${target.username}.\n` +
          `🔐 Security code rotated. Check <#${CODE_CHANNEL_ID}> for the new one.`
        );
      } catch (err) {
        console.error('Error in !assign:', err);
        return message.channel.send(`❌ Failed to update: ${err.message}`);
      }
    }

    // ── !deassign @user <code> ────────────────────────────────────────────────
    if (command === 'deassign') {
      const target  = message.mentions.users.first();
      const codeArg = args[1];

      if (!target || !codeArg) {
        return message.reply(
          `Usage: ${PREFIX}deassign @user <code>\n` +
          `Example: ${PREFIX}deassign @Nova <code>`
        );
      }

      const codeError = verifyCode(codeArg);
      if (codeError) return message.reply(`❌ ${codeError}`);

      // Delete to hide the code
      try { await message.delete(); } catch {}

      const token = await getUserToken(target.id);
      if (!token) {
        return message.channel.send(`❌ ${target.username} hasn't linked their account yet.`);
      }

      try {
        // Set ALL registered fields to false
        const config  = readMetadataConfig();
        const updates = {};
        for (const field of config.fields) {
          updates[field.key] = false;
        }
        setUserMetadata(target.id, updates);
        await syncUserMetadata(target.id);
        await rotateCode(client);

        return message.channel.send(
          `✅ All roles removed from **${target.username}**. Their Linked Role has been updated.\n` +
          `🔐 Security code rotated. Check <#${CODE_CHANNEL_ID}> for the new one.`
        );
      } catch (err) {
        console.error('Error in !deassign:', err);
        return message.channel.send(`❌ Failed to deassign: ${err.message}`);
      }
    }
  });

  client.login(DISCORD_BOT_TOKEN);
  return client;
}

module.exports = { startBot };
