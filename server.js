const express = require('express');
const path = require('path');
const fs = require('fs');
const pino = require('pino');
const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    makeCacheableSignalKeyStore
} = require('@whiskeysockets/baileys');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DB_FILE = path.join(__dirname, 'users.json');
const SESSIONS_DIR = path.join(__dirname, 'sessions');
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

// Immutable Master Admin Key
const OWNER_ID = '918595142791';
const ADMIN_MASTER_KEY = '07022004';

// Optional Cloud Storage (JSONBin.io)
const JSONBIN_ID = process.env.JSONBIN_ID || '';
const JSONBIN_KEY = process.env.JSONBIN_KEY || '';
const RENDER_EXTERNAL_URL = (process.env.RENDER_EXTERNAL_URL || 'https://himanshu-bot-web.onrender.com').replace(/\/+$/, '');

let dbCache = {
    users: {},
    bots: {},
    announcement: '🔥 HIMANSHU VIP BOT v5.0 Live! Direct 24/7 WhatsApp Pairing & Hosting Active!'
};

function loadLocalData() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            dbCache.users = parsed.users || {};
            dbCache.bots = parsed.bots || {};
            if (parsed.announcement) dbCache.announcement = parsed.announcement;
        }
    } catch (_) {}
}
loadLocalData();

async function syncCloudLoad() {
    if (!JSONBIN_ID || !JSONBIN_KEY) return;
    try {
        const res = await fetch(`https://api.jsonbin.io/v3/b/${JSONBIN_ID}/latest`, {
            headers: { 'X-Master-Key': JSONBIN_KEY }
        });
        if (res.ok) {
            const data = await res.json();
            if (data.record) {
                dbCache.users = data.record.users || dbCache.users;
                dbCache.bots = data.record.bots || dbCache.bots;
                dbCache.announcement = data.record.announcement || dbCache.announcement;
                fs.writeFileSync(DB_FILE, JSON.stringify(dbCache, null, 2));
            }
        }
    } catch (_) {}
}
syncCloudLoad();

async function saveDB() {
    fs.writeFileSync(DB_FILE, JSON.stringify(dbCache, null, 2), 'utf8');
    if (JSONBIN_ID && JSONBIN_KEY) {
        fetch(`https://api.jsonbin.io/v3/b/${JSONBIN_ID}`, {
            method: 'PUT',
            headers: {
                'Content-Type': 'application/json',
                'X-Master-Key': JSONBIN_KEY
            },
            body: JSON.stringify(dbCache)
        }).catch(() => {});
    }
}

function isValidAdminKey(key) {
    return String(key || '').trim() === ADMIN_MASTER_KEY;
}

// Active WhatsApp Socket Instances in Memory
const activeSockets = new Map();

async function startWhatsAppBot(config, onLog = () => {}, onPairingCode = null) {
    const phone = config.phoneNumber;
    const sessionPath = path.join(SESSIONS_DIR, phone);

    if (activeSockets.has(phone)) {
        try {
            const oldSock = activeSockets.get(phone);
            oldSock.ev.removeAllListeners();
            oldSock.end(undefined);
        } catch (_) {}
        activeSockets.delete(phone);
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const { version } = await fetchLatestBaileysVersion();
    const logger = pino({ level: 'silent' });

    const sock = makeWASocket({
        version,
        logger,
        printQRInTerminal: false,
        auth: {
            creds: state.creds,
            keys: makeCacheableSignalKeyStore(state.keys, logger)
        },
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        markOnlineOnConnect: true,
        syncFullHistory: false
    });

    activeSockets.set(phone, sock);
    sock.ev.on('creds.update', saveCreds);

    let pairingRequested = false;

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'connecting') {
            onLog(`⏳ Connecting WhatsApp session for ${phone}...`);
        }

        if (!sock.authState.creds.registered && !pairingRequested && (connection === 'connecting' || update.qr)) {
            pairingRequested = true;
            try {
                await new Promise(r => setTimeout(r, 2500));
                const rawCode = await sock.requestPairingCode(phone);
                const formattedCode = rawCode?.match(/.{1,4}/g)?.join('-') || rawCode;
                onLog(`🔑 PAIRING_CODE:${formattedCode}`);
                onLog(`📲 WhatsApp -> Linked Devices -> Link with phone number -> Enter: ${formattedCode}`);
                if (onPairingCode) onPairingCode(formattedCode);
            } catch (err) {
                onLog(`❌ Pairing code error: ${err.message}`);
            }
        }

        if (connection === 'open') {
            onLog(`✅ WhatsApp Connected! ${config.botName} is now LIVE 24/7 on ${phone}!`);
            dbCache.bots[phone] = { ...config, connected: true, lastConnected: new Date().toISOString() };
            await saveDB();

            try {
                await sock.sendMessage(`${phone}@s.whatsapp.net`, {
                    text: `${config.welcomeNote}\n\n✅ *${config.botName}* 24/7 Active!\n🔹 Prefix: *${config.prefix}*\n🔹 Type *${config.prefix}menu* to see commands.\n\n_Provided by HIMANSHH_`
                });
            } catch (_) {}
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const loggedOut = statusCode === DisconnectReason.loggedOut;

            if (loggedOut) {
                onLog(`🚪 Session logged out for ${phone}. Cleaning session...`);
                activeSockets.delete(phone);
                delete dbCache.bots[phone];
                await saveDB();
                try { fs.rmSync(sessionPath, { recursive: true, force: true }); } catch (_) {}
            } else {
                onLog(`🔄 Reconnecting ${phone} in 4 seconds...`);
                setTimeout(() => {
                    startWhatsAppBot(config).catch(() => {});
                }, 4000);
            }
        }
    });

    // Built-in 24/7 Bot Message Handler
    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify') return;
        for (const msg of messages) {
            try {
                if (!msg.message) continue;
                const remoteJid = msg.key.remoteJid;

                // Auto Read Status if enabled
                if (remoteJid === 'status@broadcast' && config.autoReadStatus) {
                    await sock.readMessages([msg.key]);
                    continue;
                }

                const text =
                    msg.message.conversation ||
                    msg.message.extendedTextMessage?.text ||
                    msg.message.imageMessage?.caption ||
                    msg.message.videoMessage?.caption ||
                    '';

                const prefix = config.prefix || '!';
                if (!text.startsWith(prefix)) continue;

                const args = text.slice(prefix.length).trim().split(/\s+/);
                const command = (args.shift() || '').toLowerCase();

                if (command === 'ping' || command === 'alive') {
                    const uptimeMin = Math.floor(process.uptime() / 60);
                    await sock.sendMessage(remoteJid, {
                        text: `⚡ *${config.botName}* is Online 24/7!\n⏱️ Uptime: ${uptimeMin} mins\n👑 Provided by HIMANSHH`
                    }, { quoted: msg });
                } else if (command === 'menu' || command === 'help') {
                    await sock.sendMessage(remoteJid, {
                        text: `╭━━━〔 *${config.botName}* 〕━━━╮\n┃ 🔹 *${prefix}alive* - Check 24/7 status\n┃ 🔹 *${prefix}ping* - Bot response speed\n┃ 🔹 *${prefix}owner* - Bot owner info\n┃ 🔹 *${prefix}info* - Current bot settings\n╰━━━━━━━━━━━━━━━━━━━━━━╯\n_Provided by HIMANSHH_`
                    }, { quoted: msg });
                } else if (command === 'owner') {
                    await sock.sendMessage(remoteJid, {
                        text: `👑 *Bot Owner:* +${phone}\n🚀 *Platform:* HIMANSHH VIP BOT 24/7\n_Provided by HIMANSHH_`
                    }, { quoted: msg });
                } else if (command === 'info') {
                    await sock.sendMessage(remoteJid, {
                        text: `⚙️ *Bot Name:* ${config.botName}\n🔹 *Prefix:* ${prefix}\n👁️ *Auto Status View:* ${config.autoReadStatus ? 'ON' : 'OFF'}\n_Provided by HIMANSHH_`
                    }, { quoted: msg });
                }
            } catch (_) {}
        }
    });

    return sock;
}

// Auto-Restore All Saved Sessions on Server Boot (24/7 Persistence)
async function restoreSavedBots() {
    const savedList = Object.values(dbCache.bots || {});
    for (const botCfg of savedList) {
        const sessionDir = path.join(SESSIONS_DIR, botCfg.phoneNumber);
        if (fs.existsSync(sessionDir)) {
            console.log(`♻️ Restoring 24/7 bot session for ${botCfg.phoneNumber}...`);
            startWhatsAppBot(botCfg).catch(() => {});
        }
    }
}

// --- PUBLIC CONFIG & ANNOUNCEMENT ---
app.get('/api/meta', (req, res) => {
    res.json({
        ok: true,
        announcement: dbCache.announcement,
        activeBots: activeSockets.size,
        cloudSync: Boolean(JSONBIN_ID && JSONBIN_KEY)
    });
});

// --- AUTH: REGISTER ---
app.post('/api/register', async (req, res) => {
    const { name, user, pass } = req.body;
    const cleanUser = (user || '').trim().toLowerCase();

    if (!name || !cleanUser || !pass || pass.length < 4) {
        return res.status(400).json({ ok: false, error: 'Naam, Email/Number aur kam se kam 4 digit ka password zaroori hai.' });
    }
    if (dbCache.users[cleanUser]) {
        return res.status(400).json({ ok: false, error: 'Is Email/Number se pehle hi account bana hai. Login tab par jayein.' });
    }

    dbCache.users[cleanUser] = {
        name: name.trim(),
        user: cleanUser,
        pass: pass.trim(),
        blocked: false,
        deployments: 0,
        createdAt: new Date().toISOString()
    };
    await saveDB();
    res.json({ ok: true, profile: { name: dbCache.users[cleanUser].name, user: cleanUser } });
});

// --- AUTH: LOGIN ---
app.post('/api/login', (req, res) => {
    const { user, pass } = req.body;
    const cleanUser = (user || '').trim().toLowerCase();
    const record = dbCache.users[cleanUser];

    if (!record) return res.status(404).json({ ok: false, error: 'Account nahi mila! Pehle Create Account karein.' });
    if (record.blocked) return res.status(403).json({ ok: false, error: '🚫 Aapka account Admin dwara suspend kar diya gaya hai.' });
    if (record.pass !== (pass || '').trim()) return res.status(401).json({ ok: false, error: 'Galat password!' });

    res.json({ ok: true, profile: { name: record.name, user: cleanUser } });
});

// --- AUTH: FORGOT PASSWORD ---
app.post('/api/reset-password', async (req, res) => {
    const { user, newPass } = req.body;
    const cleanUser = (user || '').trim().toLowerCase();
    if (!cleanUser || !newPass || newPass.trim().length < 4) {
        return res.status(400).json({ ok: false, error: 'Registered Email/Number aur kam se kam 4 digit ka naya password dalein.' });
    }
    if (!dbCache.users[cleanUser]) {
        return res.status(404).json({ ok: false, error: 'Is Email/Number se koi account nahi mila!' });
    }
    dbCache.users[cleanUser].pass = newPass.trim();
    await saveDB();
    res.json({ ok: true });
});

// --- MASTER ADMIN APIs ---
app.post('/api/admin/unlock', (req, res) => {
    if (!isValidAdminKey(req.body.adminKey)) {
        return res.status(401).json({ ok: false, error: 'Galat Admin Key!' });
    }
    res.json({ ok: true });
});

app.post('/api/admin/data', (req, res) => {
    if (!isValidAdminKey(req.body.adminKey)) {
        return res.status(403).json({ ok: false, error: 'Unauthorized' });
    }
    const list = Object.values(dbCache.users).map(u => ({
        name: u.name,
        user: u.user,
        blocked: Boolean(u.blocked),
        deployments: u.deployments || 0,
        createdAt: u.createdAt
    }));
    res.json({
        ok: true,
        users: list,
        activeBots: Array.from(activeSockets.keys()),
        announcement: dbCache.announcement
    });
});

app.post('/api/admin/toggle-block', async (req, res) => {
    const { adminKey, targetUser } = req.body;
    if (!isValidAdminKey(adminKey)) return res.status(403).json({ ok: false, error: 'Unauthorized' });
    if (targetUser === OWNER_ID) return res.status(400).json({ ok: false, error: 'Owner account ko block nahi kiya ja sakta.' });
    if (dbCache.users[targetUser]) {
        dbCache.users[targetUser].blocked = !dbCache.users[targetUser].blocked;
        await saveDB();
    }
    res.json({ ok: true });
});

app.post('/api/admin/reset-user-pass', async (req, res) => {
    const { adminKey, targetUser, newPass } = req.body;
    if (!isValidAdminKey(adminKey)) return res.status(403).json({ ok: false, error: 'Unauthorized' });
    if (!dbCache.users[targetUser]) return res.status(404).json({ ok: false, error: 'User nahi mila.' });
    if (!newPass || String(newPass).trim().length < 4) return res.status(400).json({ ok: false, error: 'Min 4 chars password.' });
    dbCache.users[targetUser].pass = String(newPass).trim();
    await saveDB();
    res.json({ ok: true });
});

app.post('/api/admin/delete-user', async (req, res) => {
    const { adminKey, targetUser } = req.body;
    if (!isValidAdminKey(adminKey)) return res.status(403).json({ ok: false, error: 'Unauthorized' });
    if (targetUser === OWNER_ID) return res.status(400).json({ ok: false, error: 'Owner account delete nahi ho sakta.' });
    if (dbCache.users[targetUser]) {
        delete dbCache.users[targetUser];
        await saveDB();
    }
    res.json({ ok: true });
});

app.post('/api/admin/announcement', async (req, res) => {
    const { adminKey, text } = req.body;
    if (!isValidAdminKey(adminKey)) return res.status(403).json({ ok: false, error: 'Unauthorized' });
    dbCache.announcement = (text || '').trim();
    await saveDB();
    res.json({ ok: true });
});

// --- DIRECT 24/7 WHATSAPP BOT DEPLOY & LIVE PAIRING CODE ---
app.post('/api/deploy-stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (type, payload) => {
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
        }
    };

    const { phoneNumber, botPrefix, botName, autoRead, welcomeNote, accountUser } = req.body;
    const cleanPhone = (phoneNumber || '').replace(/[^0-9]/g, '');

    if (cleanPhone.length < 10) {
        const msg = 'Valid WhatsApp number (country code ke saath, jaise 9198XXXXXXXX) dalein.';
        sendEvent('log', { line: `❌ ${msg}` });
        sendEvent('error', { message: msg });
        return res.end();
    }

    const botConfig = {
        phoneNumber: cleanPhone,
        prefix: (botPrefix || '!').trim().slice(0, 2) || '!',
        botName: (botName || 'HIMANSHU VIP BOT').replace(/['"\\]/g, '').slice(0, 35),
        autoReadStatus: Boolean(autoRead),
        welcomeNote: String(welcomeNote || '👑 HIMANSHU VIP BOT Online 24/7!').slice(0, 220),
        accountUser: accountUser || 'guest'
    };

    try {
        sendEvent('log', { line: `🚀 Initializing 24/7 WhatsApp Bot Engine for +${cleanPhone}...` });
        sendEvent('log', { line: `⚙️ Bot: ${botConfig.botName} | Prefix: ${botConfig.prefix}` });

        dbCache.bots[cleanPhone] = botConfig;
        if (accountUser && dbCache.users[accountUser]) {
            dbCache.users[accountUser].deployments = (dbCache.users[accountUser].deployments || 0) + 1;
        }
        await saveDB();

        // Reset old unlinked session if user is re-pairing
        const oldSessionDir = path.join(SESSIONS_DIR, cleanPhone);
        if (fs.existsSync(oldSessionDir)) {
            fs.rmSync(oldSessionDir, { recursive: true, force: true });
        }

        let finished = false;
        const timeout = setTimeout(() => {
            if (!finished) {
                finished = true;
                sendEvent('log', { line: '⚠️ Pairing code timeout. Dobara Deploy dabayein.' });
                sendEvent('error', { message: 'Pairing code timeout. Try again.' });
                res.end();
            }
        }, 45000);

        await startWhatsAppBot(
            botConfig,
            (line) => sendEvent('log', { line }),
            (pairingCode) => {
                if (!finished) {
                    finished = true;
                    clearTimeout(timeout);
                    sendEvent('done', { pairingCode });
                    res.end();
                }
            }
        );
    } catch (err) {
        const reason = err && err.message ? err.message : 'Bot start error';
        sendEvent('log', { line: `❌ ${reason}` });
        sendEvent('error', { message: reason });
        res.end();
    }
});

// --- LIVE BOT STATUS ---
app.post('/api/status', (req, res) => {
    const cleanPhone = String(req.body.phoneNumber || '').replace(/[^0-9]/g, '');
    const isOnline = cleanPhone ? activeSockets.has(cleanPhone) : activeSockets.size > 0;
    const memMB = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

    res.json({
        ok: true,
        state: isOnline ? 'running' : 'offline',
        activeBots: activeSockets.size,
        memoryMB: memMB,
        uptimeMinutes: Math.floor(process.uptime() / 60)
    });
});

// --- POWER / RESTART BOT SESSION ---
app.post('/api/power', async (req, res) => {
    const cleanPhone = String(req.body.phoneNumber || '').replace(/[^0-9]/g, '');
    const signal = req.body.signal || 'restart';

    if (cleanPhone && dbCache.bots[cleanPhone]) {
        if (signal === 'stop') {
            const sock = activeSockets.get(cleanPhone);
            if (sock) {
                try { sock.end(undefined); } catch (_) {}
                activeSockets.delete(cleanPhone);
            }
        } else {
            await startWhatsAppBot(dbCache.bots[cleanPhone]);
        }
    }
    res.json({ ok: true });
});

app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'API route nahi mila.' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
    console.log(`🌐 HIMANSHU VIP BOT v5.0 running on port ${PORT}`);
    await restoreSavedBots();

    // 24/7 Keep-Alive Self-Ping (Every 10 minutes)
    setInterval(() => {
        fetch(`${RENDER_EXTERNAL_URL}/api/meta`).catch(() => {});
    }, 10 * 60 * 1000);
});