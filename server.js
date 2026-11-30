const express = require('express');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const PANEL_URL = (process.env.PANEL_URL || 'https://panel.katabump.com').replace(/\/+$/, '');
const GITHUB_TARBALL = 'https://api.github.com/repos/jsrhimanshh/himanshu-bot-release/tarball';
const DB_FILE = path.join(__dirname, 'users.json');

// Immutable Master Admin Key (No Forgot / No Change)
const OWNER_ID = '918595142791';
const ADMIN_MASTER_KEY = '07022004';

// Optional Cloud Storage (JSONBin.io) for Koyeb Restart Persistence
const JSONBIN_ID = process.env.JSONBIN_ID || '';
const JSONBIN_KEY = process.env.JSONBIN_KEY || '';

let dbCache = {
    users: {},
    announcement: '🔥 Welcome to HIMANSHU VIP BOT v4.2! Animated Themes, Multi-Server Switcher & Custom Bot Note Live!'
};

function loadLocalDB() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            if (parsed.users) dbCache = parsed;
            else dbCache.users = parsed;
        }
    } catch (_) {}
}
loadLocalDB();

async function syncCloudLoad() {
    if (!JSONBIN_ID || !JSONBIN_KEY) return;
    try {
        const res = await fetch(`https://api.jsonbin.io/v3/b/${JSONBIN_ID}/latest`, {
            headers: { 'X-Master-Key': JSONBIN_KEY }
        });
        if (res.ok) {
            const data = await res.json();
            if (data.record && data.record.users) {
                dbCache = data.record;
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

async function requestKataUrl(fullUrl, apiKey, options = {}) {
    const cleanKey = String(apiKey || '').trim();
    const mergedHeaders = {
        'Authorization': `Bearer ${cleanKey}`,
        'Accept': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        ...(options.headers || {})
    };

    const res = await fetch(fullUrl, {
        ...options,
        headers: mergedHeaders
    });

    const rawText = await res.text().catch(() => '');
    const trimmed = rawText.trim();
    const looksLikeHtml = trimmed.startsWith('<');

    if (!res.ok) {
        throw new Error(`KataBump [${res.status}] (${fullUrl}): ${trimmed.slice(0, 140) || res.statusText}`);
    }

    if (!trimmed) return null;
    if (looksLikeHtml) {
        throw new Error(
            `KataBump (${PANEL_URL}) external API ke bajaye web UI HTML bhej raha hai. Is panel par external API file-write/websocket access available nahi hai.`
        );
    }

    try {
        return JSON.parse(trimmed);
    } catch (_) {
        throw new Error(`Invalid JSON from ${fullUrl}: ${trimmed.slice(0, 120)}`);
    }
}

async function kataFetch(endpoint, apiKey, options = {}) {
    const cleanEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
    const primaryUrl = `${PANEL_URL}/api/client${cleanEndpoint}`;

    try {
        return await requestKataUrl(primaryUrl, apiKey, options);
    } catch (err) {
        const msg = String(err.message || '');
        if (msg.includes('external API ke bajaye web UI HTML') || msg.includes('[404]')) {
            const fallbackUrl = `${PANEL_URL}/api${cleanEndpoint}`;
            return await requestKataUrl(fallbackUrl, apiKey, options);
        }
        throw err;
    }
}

async function kataWriteFile(serverId, filePath, content, apiKey, onLog) {
    const encodedFile = encodeURIComponent(filePath);
    const attempts = [
        { method: 'POST', route: `/servers/${serverId}/files/write?file=${encodedFile}`, headers: { 'Content-Type': 'text/plain' }, body: content },
        { method: 'PUT', route: `/servers/${serverId}/files/write?file=${encodedFile}`, headers: { 'Content-Type': 'text/plain' }, body: content },
        { method: 'POST', route: `/servers/${serverId}/files/write-file?file=${encodedFile}`, headers: { 'Content-Type': 'text/plain' }, body: content },
        { method: 'PUT', route: `/servers/${serverId}/files/write-file?file=${encodedFile}`, headers: { 'Content-Type': 'text/plain' }, body: content }
    ];

    for (const item of attempts) {
        try {
            const out = await kataFetch(item.route, apiKey, {
                method: item.method,
                headers: item.headers,
                body: item.body
            });
            if (onLog) onLog(`✅ Wrote ${filePath} via ${item.method}`);
            return { written: true, data: out };
        } catch (err) {
            const msg = String(err.message || '');
            if (!msg.includes('[405]') && !msg.includes('[404]')) {
                throw err;
            }
        }
    }

    if (onLog) {
        onLog(`⚠️ File write route not supported on ${PANEL_URL} (${filePath}); skipping direct upload.`);
    }
    return { written: false, skipped: true };
}

// --- PUBLIC CONFIG & ANNOUNCEMENT ---
app.get('/api/meta', (req, res) => {
    res.json({
        ok: true,
        announcement: dbCache.announcement,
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
    res.json({
        ok: true,
        profile: {
            name: dbCache.users[cleanUser].name,
            user: cleanUser
        }
    });
});

// --- AUTH: LOGIN ---
app.post('/api/login', (req, res) => {
    const { user, pass } = req.body;
    const cleanUser = (user || '').trim().toLowerCase();
    const record = dbCache.users[cleanUser];

    if (!record) {
        return res.status(404).json({ ok: false, error: 'Account nahi mila! Pehle "Create Account" par click karke account banayein.' });
    }
    if (record.blocked) {
        return res.status(403).json({ ok: false, error: '🚫 Aapka account Admin dwara suspend kar diya gaya hai. Support se sampark karein.' });
    }
    if (record.pass !== (pass || '').trim()) {
        return res.status(401).json({ ok: false, error: 'Galat password! Sahi password dalein ya Forgot Password use karein.' });
    }

    res.json({
        ok: true,
        profile: {
            name: record.name,
            user: cleanUser
        }
    });
});

// --- AUTH: FORGOT PASSWORD ---
app.post('/api/reset-password', async (req, res) => {
    const { user, newPass } = req.body;
    const cleanUser = (user || '').trim().toLowerCase();

    if (!cleanUser || !newPass || newPass.trim().length < 4) {
        return res.status(400).json({ ok: false, error: 'Registered Email/Number aur kam se kam 4 digit ka naya password dalein.' });
    }

    if (!dbCache.users[cleanUser]) {
        return res.status(404).json({ ok: false, error: 'Is Email/Number se koi account nahi mila! Pehle Create Account karein.' });
    }

    dbCache.users[cleanUser].pass = newPass.trim();
    await saveDB();
    res.json({ ok: true });
});

// --- MASTER ADMIN UNLOCK & PANEL APIs (KEY = 07022004 ONLY) ---
app.post('/api/admin/unlock', (req, res) => {
    const { adminKey } = req.body;
    if (!isValidAdminKey(adminKey)) {
        return res.status(401).json({ ok: false, error: 'Galat Admin Key! Sahi master key dalein.' });
    }
    res.json({ ok: true });
});

app.post('/api/admin/data', (req, res) => {
    const { adminKey } = req.body;
    if (!isValidAdminKey(adminKey)) {
        return res.status(403).json({ ok: false, error: 'Unauthorized: Valid Admin Key zaroori hai.' });
    }
    const list = Object.values(dbCache.users).map(u => ({
        name: u.name,
        user: u.user,
        blocked: Boolean(u.blocked),
        deployments: u.deployments || 0,
        createdAt: u.createdAt
    }));
    res.json({ ok: true, users: list, announcement: dbCache.announcement });
});

app.post('/api/admin/toggle-block', async (req, res) => {
    const { adminKey, targetUser } = req.body;
    if (!isValidAdminKey(adminKey)) {
        return res.status(403).json({ ok: false, error: 'Unauthorized' });
    }
    if (targetUser === OWNER_ID) {
        return res.status(400).json({ ok: false, error: 'Owner account ko block nahi kiya ja sakta.' });
    }
    if (dbCache.users[targetUser]) {
        dbCache.users[targetUser].blocked = !dbCache.users[targetUser].blocked;
        await saveDB();
    }
    res.json({ ok: true });
});

app.post('/api/admin/reset-user-pass', async (req, res) => {
    const { adminKey, targetUser, newPass } = req.body;
    if (!isValidAdminKey(adminKey)) {
        return res.status(403).json({ ok: false, error: 'Unauthorized' });
    }
    if (!dbCache.users[targetUser]) {
        return res.status(404).json({ ok: false, error: 'User nahi mila.' });
    }
    if (!newPass || String(newPass).trim().length < 4) {
        return res.status(400).json({ ok: false, error: 'Password kam se kam 4 characters ka hona chahiye.' });
    }
    dbCache.users[targetUser].pass = String(newPass).trim();
    await saveDB();
    res.json({ ok: true });
});

app.post('/api/admin/delete-user', async (req, res) => {
    const { adminKey, targetUser } = req.body;
    if (!isValidAdminKey(adminKey)) {
        return res.status(403).json({ ok: false, error: 'Unauthorized' });
    }
    if (targetUser === OWNER_ID) {
        return res.status(400).json({ ok: false, error: 'Owner account delete nahi ho sakta.' });
    }
    if (dbCache.users[targetUser]) {
        delete dbCache.users[targetUser];
        await saveDB();
    }
    res.json({ ok: true });
});

app.post('/api/admin/announcement', async (req, res) => {
    const { adminKey, text } = req.body;
    if (!isValidAdminKey(adminKey)) {
        return res.status(403).json({ ok: false, error: 'Unauthorized' });
    }
    dbCache.announcement = (text || '').trim();
    await saveDB();
    res.json({ ok: true });
});

// --- LIVE STREAMING DEPLOY (SSE + REAL-TIME LOGS + BOT CONFIG + WELCOME NOTE) ---
app.post('/api/deploy-stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (type, payload) => {
        res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
    };

    const { serverId, apiKey, phoneNumber, botPrefix, botName, autoRead, welcomeNote, accountUser } = req.body;
    const cleanPhone = (phoneNumber || '').replace(/[^0-9]/g, '');

    if (!serverId || !apiKey || cleanPhone.length < 10) {
        const msg = 'Server ID, API Key aur valid WhatsApp number zaroori hai.';
        sendEvent('log', { line: `❌ ${msg}` });
        sendEvent('error', { message: msg });
        return res.end();
    }

    const sid = serverId.trim();
    const key = apiKey.trim();
    const safePrefix = (botPrefix || '!').trim().slice(0, 2) || '!';
    const safeBotName = (botName || 'HIMANSHU VIP BOT').replace(/['"\\]/g, '').slice(0, 35);
    const safeAutoRead = Boolean(autoRead);
    const safeWelcome = String(welcomeNote || '👑 HIMANSHU VIP BOT Online!').slice(0, 220);

    try {
        sendEvent('log', { line: `🔌 Connecting to KataBump Server API (${PANEL_URL})...` });

        const botConfigObj = {
            prefix: safePrefix,
            botName: safeBotName,
            autoReadStatus: safeAutoRead,
            welcomeNote: safeWelcome,
            ownerNumber: cleanPhone
        };

        const bootstrapCode = `
const fs = require('fs');
const { execSync, spawn } = require('child_process');

async function start() {
    console.log('⬇️ Downloading HIMANSHU VIP BOT...');
    const res = await fetch('${GITHUB_TARBALL}', { headers: { 'User-Agent': 'Himanshu-Bot' } });
    if (!res.ok) throw new Error('GitHub download failed');
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync('bot.tar.gz', buf);
    execSync('tar -xzf bot.tar.gz --strip-components=1', { stdio: 'inherit' });
    fs.unlinkSync('bot.tar.gz');
    fs.writeFileSync('phone.txt', '${cleanPhone}', 'utf8');
    fs.writeFileSync('bot-config.json', ${JSON.stringify(JSON.stringify(botConfigObj, null, 2))}, 'utf8');
    console.log('⚙️ Applied prefix: ${safePrefix} | Bot: ${safeBotName}');
    console.log('📦 Installing lightweight packages...');
    execSync('npm install --omit=dev --no-audit --no-fund && npm cache clean --force', { stdio: 'inherit' });
    console.log('🚀 Starting bot...');
    spawn(process.execPath, ['index.js'], { stdio: 'inherit' });
}
start().catch(e => { console.error(e); process.exit(1); });
`;

        const bootPkg = JSON.stringify({
            name: 'himanshu-vip-bot',
            main: 'bootstrap.js',
            scripts: { start: 'node bootstrap.js' }
        }, null, 2);

        sendEvent('log', { line: '📤 Checking/uploading bootstrap.js & custom bot config...' });

        const onWriteLog = (msg) => sendEvent('log', { line: msg });
        await kataWriteFile(sid, '/package.json', bootPkg, key, onWriteLog);
        await kataWriteFile(sid, '/bootstrap.js', bootstrapCode, key, onWriteLog);

        sendEvent('log', { line: '📡 Attaching to KataBump Live Console WebSocket...' });
        const wsInfo = await kataFetch(`/servers/${sid}/websocket`, key);
        const wsData = wsInfo && wsInfo.data ? wsInfo.data : wsInfo;
        const token = wsData && wsData.token;
        const socket = wsData && wsData.socket;

        if (!token || !socket) {
            throw new Error(`WebSocket credentials missing in response: ${JSON.stringify(wsInfo).slice(0, 140)}`);
        }

        await new Promise((resolve, reject) => {
            const ws = new WebSocket(socket, { headers: { Origin: PANEL_URL } });
            const timer = setTimeout(() => {
                ws.close();
                reject(new Error('Timeout: Install mein zyada time lag raha hai, 30 sec baad Server Status check karein.'));
            }, 90000);

            ws.on('open', async () => {
                ws.send(JSON.stringify({ event: 'auth', args: [token] }));
                sendEvent('log', { line: '🔄 Restarting KataBump Server...' });
                try {
                    await kataFetch(`/servers/${sid}/power`, key, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ signal: 'restart' })
                    });
                } catch (e) {
                    clearTimeout(timer);
                    ws.close();
                    reject(e);
                }
            });

            ws.on('message', async (raw) => {
                try {
                    const msg = JSON.parse(raw.toString());
                    if (msg.event === 'console output' && Array.isArray(msg.args)) {
                        const cleanLine = msg.args.join(' ').replace(/\x1B\[[0-9;]*[A-Za-z]/g, '').trim();
                        if (cleanLine) {
                            sendEvent('log', { line: cleanLine });
                        }
                        const match = cleanLine.match(/PAIRING_CODE:([A-Z0-9-]+)/);
                        if (match) {
                            clearTimeout(timer);
                            ws.close();
                            if (accountUser && dbCache.users[accountUser]) {
                                dbCache.users[accountUser].deployments = (dbCache.users[accountUser].deployments || 0) + 1;
                                await saveDB();
                            }
                            sendEvent('done', { pairingCode: match[1] });
                            resolve();
                        }
                    }
                } catch (_) {}
            });

            ws.on('error', (err) => {
                clearTimeout(timer);
                reject(err);
            });
        });

        res.end();
    } catch (err) {
        const reason = err && err.message ? err.message : 'Unknown deploy error';
        sendEvent('log', { line: `❌ ${reason}` });
        sendEvent('error', { message: reason });
        res.end();
    }
});

// --- LIVE SERVER STATUS ---
app.post('/api/status', async (req, res) => {
    const { serverId, apiKey } = req.body;
    if (!serverId || !apiKey) {
        return res.status(400).json({ ok: false, error: 'Pehle Deploy tab mein Server ID aur API Key dalein.' });
    }
    try {
        const data = await kataFetch(`/servers/${serverId.trim()}/resources`, apiKey.trim());
        const attr = (data && data.attributes) || data || {};
        const r = attr.resources || {};
        res.json({
            ok: true,
            state: attr.current_state || 'offline',
            memoryMB: ((r.memory_bytes || 0) / (1024 * 1024)).toFixed(1),
            cpu: (r.cpu_absolute || 0).toFixed(1),
            diskMB: ((r.disk_bytes || 0) / (1024 * 1024)).toFixed(1)
        });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

// --- POWER CONTROLS ---
app.post('/api/power', async (req, res) => {
    const { serverId, apiKey, signal } = req.body;
    try {
        await kataFetch(`/servers/${serverId.trim()}/power`, apiKey.trim(), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ signal })
        });
        res.json({ ok: true });
    } catch (err) {
        res.status(500).json({ ok: false, error: err.message });
    }
});

app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'API route nahi mila.' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 HIMANSHU VIP BOT v4.2 running on http://localhost:${PORT}`));