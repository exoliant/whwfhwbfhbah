// auth.js
// OAuth2 helpers — credentials passed as parameters (not from env)
// so each bot can use its own clientId/clientSecret.

const fetch = require('node-fetch');

const API_BASE = 'https://discord.com/api/v10';

async function getOAuthTokens(code, clientId, clientSecret, redirectUri) {
  const body = new URLSearchParams({
    client_id:     clientId,
    client_secret: clientSecret,
    grant_type:    'authorization_code',
    code,
    redirect_uri:  redirectUri,
  });

  const response = await fetch(`${API_BASE}/oauth2/token`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  if (!response.ok) {
    throw new Error(`Error fetching OAuth tokens: [${response.status}] ${await response.text()}`);
  }

  return response.json();
}

async function refreshOAuthTokens(refreshToken, clientId, clientSecret) {
  const body = new URLSearchParams({
    client_id:     clientId,
    client_secret: clientSecret,
    grant_type:    'refresh_token',
    refresh_token: refreshToken,
  });

  const response = await fetch(`${API_BASE}/oauth2/token`, {
    method: 'POST',
    body,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
  });

  if (!response.ok) {
    throw new Error(`Error refreshing OAuth tokens: [${response.status}] ${await response.text()}`);
  }

  return response.json();
}

async function getUserData(accessToken) {
  const response = await fetch(`${API_BASE}/oauth2/@me`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });

  if (!response.ok) {
    throw new Error(`Error fetching user data: [${response.status}] ${await response.text()}`);
  }

  return response.json();
}

module.exports = { getOAuthTokens, refreshOAuthTokens, getUserData, API_BASE };
