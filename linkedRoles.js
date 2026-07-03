// linkedRoles.js
// All functions accept a botConfig object so each bot is fully independent.
// Bot configs and their metadata fields are stored in data/bots.json.

const fetch = require('node-fetch');
const fs    = require('fs');
const path  = require('path');

const { refreshOAuthTokens } = require('./auth');
const { getUserToken, storeUserToken, getUserMetadata } = require('./database/db');

const API_BASE   = 'https://discord.com/api/v10';
const BOTS_FILE  = path.join(__dirname, 'data', 'bots.json');

// ── Bot config helpers ────────────────────────────────────────────────────────

function readBotsConfig() {
  try {
    const raw = fs.readFileSync(BOTS_FILE, 'utf8').trim();
    return raw ? JSON.parse(raw) : { bots: [] };
  } catch { return { bots: [] }; }
}

function writeBotsConfig(config) {
  fs.writeFileSync(BOTS_FILE, JSON.stringify(config, null, 2), 'utf8');
}

function getBotConfig(botId) {
  return readBotsConfig().bots.find((b) => b.id === botId) || null;
}

/**
 * Add a new metadata field to a specific bot's config in bots.json.
 * Also updates platformName if provided.
 */
function addMetadataField(botId, field) {
  const config = readBotsConfig();
  const bot    = config.bots.find((b) => b.id === botId);
  if (!bot) throw new Error(`Bot "${botId}" not found in bots.json`);

  if ((bot.fields || []).find((f) => f.key === field.key)) {
    throw new Error(`Field "${field.key}" already exists for bot "${botId}"`);
  }

  if (field.platformName) {
    bot.platformName = field.platformName;
    delete field.platformName;
  }

  if (!bot.fields) bot.fields = [];
  bot.fields.push(field);
  writeBotsConfig(config);
  return bot;
}

// ── Token management ──────────────────────────────────────────────────────────

async function getAccessToken(botConfig, userId) {
  const tokenRow = await getUserToken(botConfig.id, userId);
  if (!tokenRow) throw new Error(`No stored token for user ${userId}`);

  if (Date.now() > tokenRow.expires_at) {
    const refreshed = await refreshOAuthTokens(
      tokenRow.refresh_token,
      botConfig.clientId,
      botConfig.clientSecret
    );
    await storeUserToken(botConfig.id, userId, {
      access_token:  refreshed.access_token,
      refresh_token: refreshed.refresh_token,
      expires_at:    Date.now() + refreshed.expires_in * 1000,
    });
    return refreshed.access_token;
  }

  return tokenRow.access_token;
}

// ── Metadata registration ─────────────────────────────────────────────────────

async function registerMetadata(botConfig) {
  const fields = botConfig.fields || [];

  if (fields.length === 0) {
    console.log(`[${botConfig.id}] No fields to register yet.`);
    return [];
  }

  const url      = `${API_BASE}/applications/${botConfig.clientId}/role-connections/metadata`;
  const response = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization:  `Bot ${botConfig.botToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(fields),
  });

  if (!response.ok) {
    throw new Error(`[${botConfig.id}] Register failed: [${response.status}] ${await response.text()}`);
  }

  const data = await response.json();
  console.log(`[${botConfig.id}] Registered fields:`, data.map((f) => f.key));
  return data;
}

// ── Push metadata ─────────────────────────────────────────────────────────────

async function pushMetadata(botConfig, userId, metadata, platformUsername) {
  const accessToken = await getAccessToken(botConfig, userId);

  const body = {
    platform_name:     botConfig.platformName || 'My Platform',
    platform_username: platformUsername || 'Unknown',
    metadata,
  };

  const response = await fetch(
    `${API_BASE}/users/@me/applications/${botConfig.clientId}/role-connection`,
    {
      method: 'PUT',
      headers: {
        Authorization:  `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
  );

  if (!response.ok) {
    throw new Error(`Push failed: [${response.status}] ${await response.text()}`);
  }

  return response.json();
}

/**
 * Read this user's values from data/users/{botId}.json and push to Discord.
 * Builds metadata dynamically from whatever fields are in bots.json.
 */
async function syncUserMetadata(botConfig, userId) {
  const userMeta = getUserMetadata(botConfig.id, userId);
  const metadata = {};

  for (const field of botConfig.fields || []) {
    metadata[field.key] = userMeta?.[field.key] ? 1 : 0;
  }

  return pushMetadata(botConfig, userId, metadata, userMeta?.platform_username);
}

module.exports = {
  readBotsConfig,
  writeBotsConfig,
  getBotConfig,
  addMetadataField,
  registerMetadata,
  getAccessToken,
  pushMetadata,
  syncUserMetadata,
};
