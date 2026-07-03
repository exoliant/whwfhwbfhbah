# Discord Linked Roles — Node.js Implementation

A complete, working implementation of Discord's **Linked Roles** (Role Connections) feature using Express + SQLite. Lets server admins create roles that members can only get by "verifying" through your app/website and meeting metadata-based requirements (e.g. account age, points, premium status).

## How Linked Roles work (quick overview)

1. You register a **metadata schema** with Discord (e.g. `is_premium_member`, `total_points`) — done once via `npm run register-metadata`.
2. A server admin creates a role and attaches your app's "Linked Role" requirements to it (in Server Settings → Roles).
3. A user clicks **Verify** (from the role requirements card, or from a link you provide) → redirected to Discord OAuth2 → approves `identify` + `role_connections.write` scopes.
4. Discord redirects back to your `/discord-oauth-callback` with a `code`.
5. Your server exchanges the code for tokens, looks up the user's real data, and `PUT`s their metadata values to Discord.
6. Discord compares the values against the role's configured requirements and grants the role automatically if they pass.

## Project structure

```
linked-role-app/
├── package.json
├── .env.example
├── index.js            # Express app entry point
├── bot.js              # Optional: discord.js bot with /verify slash command
├── auth.js             # OAuth2 token exchange/refresh + user identify
├── linkedRoles.js       # Metadata schema, registration, push/fetch metadata
├── routes/
│   ├── login.js         # GET /linked-role — starts OAuth2 flow
│   ├── callback.js      # GET /discord-oauth-callback — handles redirect
│   └── disconnect.js    # POST /disconnect — forget a user locally
├── public/
│   └── index.html       # Simple landing page with a "Verify" button
├── database/
│   └── db.js            # SQLite storage for OAuth tokens
└── README.md
```

## Setup

### 1. Create a Discord Application

1. Go to the [Discord Developer Portal](https://discord.com/developers/applications) → **New Application**.
2. Under **OAuth2 → General**, add a redirect URL: `http://localhost:3000/discord-oauth-callback` (matches `.env`).
3. Under **OAuth2 → General**, note your **Client ID** and **Client Secret**.
4. Under **Bot**, create a bot and copy the **Bot Token** (only needed for metadata registration and the optional slash command).
5. Under **General Information**, you'll see a **Linked Roles Verification URL** field — set it to `http://localhost:3000/linked-role` (use your real public URL in production, e.g. via ngrok or a deployed host).

### 2. Install dependencies

```bash
cd linked-role-app
npm install
```

### 3. Configure environment

```bash
cp .env.example .env
```

Fill in `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN`, and adjust `DISCORD_REDIRECT_URI` / `PUBLIC_URL` if not running locally.

### 4. Register your metadata schema

Edit the `metadataConfig` array in `linkedRoles.js` to match whatever fields you want to gate roles on, then run:

```bash
npm run register-metadata
```

This is a **one-time** step (re-run whenever you change the schema). It tells Discord which fields exist so admins can pick them when configuring a Linked Role's requirements.

### 5. Run the app

```bash
npm start
```

Visit `http://localhost:3000` and click **Verify Account** to test the full OAuth + metadata push flow.

### 6. Configure the Linked Role in your server

In your Discord server: **Server Settings → Roles → Create Role → Links** (or **Add requirements** under an existing role) → select your application → choose conditions based on the metadata fields you registered (e.g. "Total Points is greater than or equal to 1000").

## Using real data

`linkedRoles.js`'s `syncUserMetadata(userId)` currently returns **hardcoded example values**. Replace that function body with real lookups against your platform's database/API — e.g.:

```js
async function syncUserMetadata(userId) {
  const profile = await db.getProfileByDiscordId(userId);
  return pushMetadata(userId, {
    is_premium_member: profile.isPremium,
    account_age_days: profile.accountAgeDays,
    total_points: profile.totalPoints,
    joined_at: profile.joinedAt.toISOString(),
  });
}
```

Call `syncUserMetadata(userId)` (or `pushMetadata` directly) anytime the user's underlying data changes — e.g. from a webhook, a cron job, or a "Refresh" button in your own app — so Discord's record stays current and roles update automatically.

## Optional: Discord bot with a `/verify` command

`bot.js` is an optional discord.js bot that registers a `/verify` slash command, replying with your verification link. To use it:

```bash
npm install discord.js
```

Then uncomment the two lines at the bottom of `index.js`:

```js
const { startBot } = require('./bot');
startBot();
```

This is purely a convenience — Discord already surfaces a "Verify" prompt natively whenever a user lacks a role's linked requirements, so the bot is not required for Linked Roles to function.

## Security notes

- The OAuth `state` parameter is generated per-request and stored in a signed, httpOnly cookie to prevent CSRF.
- Tokens are stored server-side in SQLite (`database/linked-roles.sqlite`), never exposed to the client.
- Access tokens are transparently refreshed via the stored refresh token whenever expired (`getAccessToken` in `linkedRoles.js`).
- Use HTTPS in production — Discord requires a secure redirect URI for the OAuth flow outside of `localhost`.

## Useful references

- Discord Developer Docs — [Linked Roles](https://discord.com/developers/docs/tutorials/configuring-app-metadata-for-linked-roles)
- Discord Developer Docs — [OAuth2](https://discord.com/developers/docs/topics/oauth2)
- Discord Developer Docs — [Role Connections (Metadata) API](https://discord.com/developers/docs/resources/application-role-connection-metadata)
