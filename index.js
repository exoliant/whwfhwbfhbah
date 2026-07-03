// index.js
require('dotenv').config();

const express      = require('express');
const path         = require('path');
const cookieParser = require('cookie-parser');
const fetch        = require('node-fetch');

if (!process.env.COOKIE_SECRET) {
  console.error('\n❌ Missing COOKIE_SECRET in environment variables.\n');
  process.exit(1);
}

const { router: loginRoute } = require('./routes/login');
const callbackRoute   = require('./routes/callback');
const disconnectRoute = require('./routes/disconnect');
const { startAllBots } = require('./botManager');

const PORT        = process.env.PORT || 3000;
const HOST        = '0.0.0.0';
const PUBLIC_URL  = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');

const app = express();
app.use(cookieParser(process.env.COOKIE_SECRET));
app.use(express.static(path.join(__dirname, 'public')));
app.use(loginRoute);
app.use(callbackRoute);
app.use(disconnectRoute);
app.get('/health', (_req, res) => res.json({ status: 'ok', uptime: process.uptime() }));

function startKeepAlive() {
  if (!process.env.PUBLIC_URL) {
    console.log('Keep-alive disabled (no PUBLIC_URL — running locally)');
    return;
  }
  const pingUrl = `${PUBLIC_URL}/health`;
  setInterval(async () => {
    try {
      const r = await fetch(pingUrl);
      console.log(`[keep-alive] ${pingUrl} → ${r.status}`);
    } catch (err) {
      console.error(`[keep-alive] Failed: ${err.message}`);
    }
  }, 14 * 60 * 1000);
  console.log(`Keep-alive active → pinging ${pingUrl} every 14 minutes`);
}

app.listen(PORT, HOST, () => {
  console.log(`Server running on http://${HOST}:${PORT}`);
  console.log(`Public URL: ${PUBLIC_URL}`);
  startKeepAlive();
  startAllBots();
});
