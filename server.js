const express = require('express');
const path = require('path');
const fs = require('fs');
const { exec, spawn } = require('child_process');
const util = require('util');
const execAsync = util.promisify(exec);
const pino = require('pino');
const QRCode = require('qrcode');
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

const GITHUB_TARBALL = 'https://api.github.com/repos/jsrhimanshh/himanshu-bot-release/tarball';
const KATABUMP_BASE = (process.env.KATABUMP_API_URL || 'https://panel.katabump.com').replace(/\/+$/, '');
const DB_FILE = path.join(__dirname, 'users.json');
const SESSIONS_DIR = path.join(__dirname, 'sessions');
const RUNTIME_DIR = path.join(__dirname, 'bot_runtime');

if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });
if (!fs.existsSync(RUNTIME_DIR)) fs.mkdirSync(RUNTIME_DIR, { recursive: true });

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
    announcement: '🔥 HIMANSHU VIP BOT Live! KataBump Server ID + QR Scanner & Pairing Active!'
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

// --- KATABUMP PANEL API HELPERS ---
async function kataFetch(endpoint, apiKey, options = {}) {
    const cleanKey = String(apiKey || process.env.KATABUMP_API_KEY || '').trim().replace(/^Bearer\s+/i, '');
    const headers = {
        'Authorization': `Bearer ${cleanKey}`,
        'Accept': 'Application/vnd.pterodactyl.v1+json',
        'User-Agent': 'HIMANSHH-VIP-BOT',
        ...(options.headers || {})
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
        return await fetch(`${KATABUMP_BASE}${endpoint}`, {
            ...options,
            headers,
            signal: controller.signal
        });
    } finally {
        clearTimeout(timer);
    }
}

async function deployToKataBump(config, onLog = () => {}) {
    const { serverId, apiKey, phoneNumber, botName, prefix, autoReadStatus, welcomeNote } = config;
    if (!serverId || !apiKey) {
        return { ok: false, error: 'Server ID or API Key missing' };
    }

    onLog(`🖥️ Connecting to KataBump Panel (${KATABUMP_BASE}) | Server: ${serverId}...`);

    try {
        const phoneRes = await kataFetch(
            `/api/client/servers/${encodeURIComponent(serverId)}/files/write?file=/phone.txt`,
            apiKey,
            {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain' },
                body: String(phoneNumber)
            }
        );

        if (!phoneRes.ok) {
            const errTxt = await phoneRes.text().catch(() => '');
            onLog(`⚠️ KataBump file write notice [${phoneRes.status}]: ${errTxt.slice(0, 80)}`);
            return { ok: false, error: `HTTP ${phoneRes.status}` };
        }
        onLog('✅ /phone.txt KataBump server par save ho gaya.');

        const cfgPayload = JSON.stringify({
            serverId,
            prefix,
            botName,
            ownerName: 'HIMANSHH',
            attribution: 'provided by himanshu',
            autoReadStatus,
            welcomeNote,
            ownerNumber: phoneNumber
        }, null, 2);

        const cfgRes = await kataFetch(
            `/api/client/servers/${encodeURIComponent(serverId)}/files/write?file=/bot-config.json`,
            apiKey,
            {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain' },
                body: cfgPayload
            }
        );
        if (cfgRes.ok) {
            onLog('✅ /bot-config.json KataBump server par save ho gaya.');
        }

        const deployStamp = `[HIMANSHH-KATABUMP] Deployed +${phoneNumber} | Bot: ${botName} | Prefix: ${prefix} | Server: ${serverId} | Time: ${new Date().toISOString()}\n`;
        console.log(deployStamp.trim());
        await kataFetch(
            `/api/client/servers/${encodeURIComponent(serverId)}/files/write?file=/kata-deploy.log`,
            apiKey,
            {
                method: 'POST',
                headers: { 'Content-Type': 'text/plain' },
                body: deployStamp
            }
        ).catch(() => {});

        const pwrRes = await kataFetch(
            `/api/client/servers/${encodeURIComponent(serverId)}/power`,
            apiKey,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ signal: 'restart' })
            }
        );
        if (pwrRes.ok) {
            onLog('🔄 KataBump Server restart signal sent.');
            return { ok: true };
        }
        return { ok: false, error: `Power HTTP ${pwrRes.status}` };
    } catch (err) {
        const reason = err?.cause?.code || err?.message || 'Network fetch failed';
        onLog(`⚠️ KataBump panel notice (${reason}). Continuing with direct engine...`);
        return { ok: false, error: reason };
    }
}

async function sendKataBumpPower(serverId, apiKey, signal = 'restart') {
    const cleanId = String(serverId || '').trim();
    const key = String(apiKey || process.env.KATABUMP_API_KEY || '').trim();
    if (!cleanId || !key) return { ok: false, error: 'Server ID aur API Key zaroori hai.' };

    try {
        const res = await kataFetch(
            `/api/client/servers/${encodeURIComponent(cleanId)}/power`,
            key,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ signal })
            }
        );
        if (!res.ok) {
            return { ok: false, error: `KataBump power error [${res.status}]` };
        }
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err?.cause?.code || err?.message || 'Power fetch failed' };
    }
}

const activeSockets = new Map();
const customBotProcesses = new Map();
const botRuntimeStatus = new Map();

function setBotStatus(phone, patch = {}) {
    const prev = botRuntimeStatus.get(phone) || {
        phoneNumber: phone,
        serverId: '',
        connected: false,
        botProcessRunning: false,
        pairingCode: null,
        qrDataUrl: null,
        stage: 'idle',
        lastMessage: '',
        updatedAt: new Date().toISOString()
    };
    const next = {
        ...prev,
        ...patch,
        updatedAt: new Date().toISOString()
    };
    botRuntimeStatus.set(phone, next);
    return next;
}

function writeBotConfigFiles(targetDir, config, sessionPath) {
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'phone.txt'), config.phoneNumber, 'utf8');
    if (config.serverId) {
        fs.writeFileSync(path.join(targetDir, 'server-id.txt'), config.serverId, 'utf8');
    }
    fs.writeFileSync(
        path.join(targetDir, 'bot-config.json'),
        JSON.stringify(
            {
                serverId: config.serverId || '',
                prefix: config.prefix,
                botName: config.botName,
                ownerName: 'HIMANSHH',
                attribution: 'provided by himanshu',
                autoReadStatus: config.autoReadStatus,
                welcomeNote: config.welcomeNote,
                ownerNumber: config.phoneNumber,
                sessionPath
            },
            null,
            2
        ),
        'utf8'
    );

    const localSessionLink = path.join(targetDir, 'session');
    try {
        if (!fs.existsSync(localSessionLink) && fs.existsSync(sessionPath)) {
            fs.symlinkSync(sessionPath, localSessionLink, 'dir');
        }
    } catch (_) {}
}

async function syncRepoFromGitHub(config, sessionPath, onLog = () => {}) {
    const runtimeKey = config.serverId ? `${config.serverId}_${config.phoneNumber}` : config.phoneNumber;
    const targetDir = path.join(RUNTIME_DIR, runtimeKey);
    writeBotConfigFiles(targetDir, config, sessionPath);

    const entryFile = path.join(targetDir, 'index.js');
    if (fs.existsSync(entryFile)) {
        return targetDir;
    }

    onLog('⬇️ Fetching bot files from GitHub (himanshu-bot-release)...');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);

    let buf;
    try {
        const res = await fetch(GITHUB_TARBALL, {
            headers: { 'User-Agent': 'HIMANSHH-VIP-BOT' },
            signal: controller.signal
        });
        if (!res.ok) {
            throw new Error(`GitHub download failed [${res.status}]`);
        }
        buf = Buffer.from(await res.arrayBuffer());
    } finally {
        clearTimeout(timer);
    }

    const tarPath = path.join(targetDir, 'bot.tar.gz');
    fs.writeFileSync(tarPath, buf);

    await execAsync(`tar -xzf "${tarPath}" --strip-components=1 -C "${targetDir}"`, {
        timeout: 20000
    });
    try { fs.unlinkSync(tarPath); } catch (_) {}
    writeBotConfigFiles(targetDir, config, sessionPath);

    const pkgFile = path.join(targetDir, 'package.json');
    if (fs.existsSync(pkgFile)) {
        onLog('📦 Installing custom repo dependencies...');
        exec('npm install --omit=dev --no-audit --no-fund', {
            cwd: targetDir,
            timeout: 120000
        }, (err) => {
            if (err) {
                onLog(`⚠️ Repo npm install notice: ${err.message.slice(0, 120)}`);
            } else {
                onLog('✅ Custom repo dependencies installed.');
            }
        });
    }

    return targetDir;
}

function launchCustomBotProcess(config, runtimeDir, sessionPath, onLog = () => {}) {
    const phone = config.phoneNumber;
    const mainScript = path.join(runtimeDir, 'index.js');
    if (!fs.existsSync(mainScript)) {
        setBotStatus(phone, { botProcessRunning: false, lastMessage: 'index.js not found in repo' });
        onLog('⚠️ index.js not found in GitHub repo.');
        return;
    }

    if (customBotProcesses.has(phone)) {
        try {
            customBotProcesses.get(phone).kill();
        } catch (_) {}
        customBotProcesses.delete(phone);
    }

    const labelId = config.serverId ? ` [Server: ${config.serverId}]` : '';
    onLog(`🚀 Starting your GitHub bot index.js for +${phone}${labelId}...`);
    setBotStatus(phone, {
        serverId: config.serverId || '',
        botProcessRunning: true,
        stage: 'bot_running',
        lastMessage: `Custom index.js running${labelId}`
    });

    const nodePathCombined = [
        path.join(runtimeDir, 'node_modules'),
        path.join(__dirname, 'node_modules')
    ].join(path.delimiter);

    const child = spawn(process.execPath, ['index.js'], {
        cwd: runtimeDir,
        env: {
            ...process.env,
            NODE_PATH: nodePathCombined,
            SERVER_ID: config.serverId || '',
            BOT_PHONE: phone,
            BOT_PREFIX: config.prefix,
            BOT_NAME: config.botName,
            OWNER_NAME: 'HIMANSHH',
            BOT_ATTRIBUTION: 'provided by himanshu',
            SESSION_DIR: sessionPath
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });

    customBotProcesses.set(phone, child);

    child.stdout?.on('data', (chunk) => {
        const lines = chunk.toString().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
            setBotStatus(phone, { botProcessRunning: true, lastMessage: line });
            onLog(`[BOT] ${line}`);
        }
    });

    child.stderr?.on('data', (chunk) => {
        const lines = chunk.toString().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
        for (const line of lines) {
            setBotStatus(phone, { lastMessage: `ERR: ${line}` });
            onLog(`[BOT ERR] ${line}`);
        }
    });

    child.on('exit', (code) => {
        customBotProcesses.delete(phone);
        setBotStatus(phone, { botProcessRunning: false, lastMessage: `Process exited (${code})` });
        if (code !== 0 && dbCache.bots[phone]) {
            onLog(`🔄 Bot process exited (${code}); restarting in 5s...`);
            setTimeout(() => {
                if (dbCache.bots[phone]) {
                    launchCustomBotProcess(config, runtimeDir, sessionPath, onLog);
                }
            }, 5000);
        }
    });
}

async function getBaileysVersionSafe() {
    const fallback = [2, 3000, 1015901307];
    try {
        const result = await Promise.race([
            fetchLatestBaileysVersion(),
            new Promise((_, reject) => setTimeout(() => reject(new Error('Version timeout')), 3500))
        ]);
        return result?.version || fallback;
    } catch (_) {
        return fallback;
    }
}

async function startWhatsAppBot(config, onLog = () => {}, onPairingReady = null) {
    const phone = config.phoneNumber;
    const sessionPath = path.join(SESSIONS_DIR, phone);
    const runtimeKey = config.serverId ? `${config.serverId}_${phone}` : phone;
    const runtimeDir = path.join(RUNTIME_DIR, runtimeKey);
    writeBotConfigFiles(runtimeDir, config, sessionPath);

    setBotStatus(phone, {
        serverId: config.serverId || '',
        connected: false,
        botProcessRunning: false,
        pairingCode: null,
        qrDataUrl: null,
        stage: 'connecting',
        lastMessage: `Connecting WhatsApp session for +${phone}...`
    });

    if (activeSockets.has(phone)) {
        try {
            const oldSock = activeSockets.get(phone);
            oldSock.ev.removeAllListeners();
            oldSock.end(undefined);
        } catch (_) {}
        activeSockets.delete(phone);
    }

    const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
    const version = await getBaileysVersionSafe();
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
        syncFullHistory: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000
    });

    activeSockets.set(phone, sock);
    sock.ev.on('creds.update', saveCreds);

    const repoReadyPromise = syncRepoFromGitHub(config, sessionPath, onLog).catch((err) => {
        onLog(`⚠️ GitHub sync notice: ${err.message}`);
        return runtimeDir;
    });

    let pairingRequested = false;

    const requestCodeWithRetry = async () => {
        if (sock.authState.creds.registered || pairingRequested) return;
        pairingRequested = true;
        for (let attempt = 1; attempt <= 3; attempt++) {
            try {
                await new Promise((r) => setTimeout(r, 2000));
                const rawCode = await sock.requestPairingCode(phone);
                if (rawCode) {
                    const formattedCode = rawCode.match(/.{1,4}/g)?.join('-') || rawCode;
                    setBotStatus(phone, {
                        pairingCode: formattedCode,
                        stage: 'waiting_scan',
                        lastMessage: `Pairing code ${formattedCode} or QR scanner ready.`
                    });
                    onLog(`🔑 PAIRING_CODE:${formattedCode}`);
                    onLog(`📲 WhatsApp -> Linked Devices -> Link with phone number -> Enter: ${formattedCode}`);
                    if (onPairingReady) onPairingReady({ pairingCode: formattedCode });
                    return;
                }
            } catch (err) {
                onLog(`⚠️ Pairing attempt ${attempt} failed: ${err.message}`);
            }
        }
        pairingRequested = false;
    };

    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr && !sock.authState.creds.registered) {
            try {
                const qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, width: 260 });
                setBotStatus(phone, {
                    qrDataUrl,
                    stage: 'waiting_scan',
                    lastMessage: 'QR Scanner ready! Scan with WhatsApp Linked Devices.'
                });
                onLog(`📷 QR_SCANNER_READY:${qrDataUrl}`);
                onLog('📱 WhatsApp -> Linked Devices -> Link a Device -> Scan QR Scanner.');
                if (onPairingReady) onPairingReady({ qrDataUrl });
            } catch (err) {
                onLog(`⚠️ QR generation error: ${err.message}`);
            }

            if (!pairingRequested) {
                requestCodeWithRetry().catch(() => {});
            }
        }

        if (connection === 'connecting') {
            setBotStatus(phone, {
                connected: false,
                stage: 'connecting',
                lastMessage: `Connecting WhatsApp for +${phone}...`
            });
            onLog(`⏳ Connecting WhatsApp session for ${phone}...`);
            if (!sock.authState.creds.registered && !pairingRequested) {
                setTimeout(() => {
                    requestCodeWithRetry().catch(() => {});
                }, 2500);
            }
        }

        if (connection === 'open') {
            setBotStatus(phone, {
                connected: true,
                pairingCode: null,
                qrDataUrl: null,
                stage: 'connected',
                lastMessage: `WhatsApp CONNECTED on +${phone}`
            });
            onLog(`✅ WhatsApp Connected! ${config.botName} is now LIVE 24/7 on ${phone}!`);
            dbCache.bots[phone] = { ...config, connected: true, lastConnected: new Date().toISOString() };
            await saveDB();

            const readyDir = await repoReadyPromise;
            launchCustomBotProcess(config, readyDir, sessionPath, onLog);
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const loggedOut = statusCode === DisconnectReason.loggedOut;

            setBotStatus(phone, {
                connected: false,
                botProcessRunning: false,
                stage: loggedOut ? 'logged_out' : 'reconnecting',
                lastMessage: loggedOut ? 'Logged out from WhatsApp' : 'Reconnecting WhatsApp...'
            });

            if (customBotProcesses.has(phone)) {
                try { customBotProcesses.get(phone).kill(); } catch (_) {}
                customBotProcesses.delete(phone);
            }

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

    return sock;
}

async function restoreSavedBots() {
    const savedList = Object.values(dbCache.bots || {});
    for (const botCfg of savedList) {
        const sessionDir = path.join(SESSIONS_DIR, botCfg.phoneNumber);
        if (fs.existsSync(sessionDir)) {
            console.log(`♻️ Restoring 24/7 custom bot session for ${botCfg.phoneNumber}...`);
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

// --- DEPLOY WITH KATABUMP SERVER ID + QR SCANNER & PAIRING CODE ---
app.post('/api/deploy-stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (type, payload) => {
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
        }
    };

    const { serverId, apiKey, phoneNumber, botPrefix, botName, autoRead, welcomeNote, accountUser } = req.body;
    const cleanPhone = (phoneNumber || '').replace(/[^0-9]/g, '');
    const cleanServerId = String(serverId || '').trim();
    const cleanApiKey = String(apiKey || '').trim();

    if (cleanPhone.length < 10) {
        const msg = 'Valid WhatsApp number (country code ke saath, jaise 9198XXXXXXXX) dalein.';
        sendEvent('log', { line: `❌ ${msg}` });
        sendEvent('error', { message: msg });
        return res.end();
    }

    const botConfig = {
        serverId: cleanServerId,
        apiKey: cleanApiKey,
        phoneNumber: cleanPhone,
        prefix: (botPrefix || '!').trim().slice(0, 2) || '!',
        botName: (botName || 'HIMANSHU VIP BOT').replace(/['"\\]/g, '').slice(0, 35),
        autoReadStatus: Boolean(autoRead),
        welcomeNote: String(welcomeNote || '👑 HIMANSHU VIP BOT Online 24/7!').slice(0, 220),
        accountUser: accountUser || 'guest'
    };

    try {
        sendEvent('log', {
            line: `🚀 Initializing Bot for +${cleanPhone}${cleanServerId ? ` on KataBump Server [${cleanServerId}]` : ''}...`
        });
        sendEvent('log', { line: `⚙️ Bot: ${botConfig.botName} | Prefix: ${botConfig.prefix}` });

        dbCache.bots[cleanPhone] = botConfig;
        if (accountUser && dbCache.users[accountUser]) {
            dbCache.users[accountUser].deployments = (dbCache.users[accountUser].deployments || 0) + 1;
        }
        await saveDB();

        if (cleanServerId && cleanApiKey) {
            const kbResult = await deployToKataBump(botConfig, (line) => sendEvent('log', { line }));
            if (kbResult.ok) {
                sendEvent('done', {
                    pairingCode: 'CHECK KATABUMP CONSOLE',
                    serverId: cleanServerId
                });
                return res.end();
            }
        }

        const oldSessionDir = path.join(SESSIONS_DIR, cleanPhone);
        if (fs.existsSync(oldSessionDir)) {
            fs.rmSync(oldSessionDir, { recursive: true, force: true });
        }

        let latestPairingCode = null;
        let latestQrDataUrl = null;
        let finished = false;

        const finishOnce = () => {
            if (!finished) {
                finished = true;
                clearTimeout(timeout);
                sendEvent('done', {
                    pairingCode: latestPairingCode,
                    qrDataUrl: latestQrDataUrl,
                    serverId: cleanServerId
                });
                res.end();
            }
        };

        const timeout = setTimeout(() => {
            if (!finished) {
                if (latestPairingCode || latestQrDataUrl) {
                    finishOnce();
                } else {
                    finished = true;
                    sendEvent('log', { line: '⚠️ Pairing code / QR timeout. Dobara Deploy dabayein.' });
                    sendEvent('error', { message: 'Pairing code timeout. Try again.' });
                    res.end();
                }
            }
        }, 55000);

        await startWhatsAppBot(
            botConfig,
            (line) => sendEvent('log', { line }),
            ({ pairingCode, qrDataUrl }) => {
                if (pairingCode) {
                    latestPairingCode = pairingCode;
                    sendEvent('pairing', { pairingCode });
                }
                if (qrDataUrl) {
                    latestQrDataUrl = qrDataUrl;
                    sendEvent('qr', { qrDataUrl });
                }
                if (!finished && (latestPairingCode || latestQrDataUrl)) {
                    finishOnce();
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
app.post('/api/status', async (req, res) => {
    const cleanServerId = String(req.body.serverId || '').trim();
    const cleanApiKey = String(req.body.apiKey || '').trim();

    if (cleanServerId && cleanApiKey) {
        try {
            const r = await kataFetch(
                `/api/client/servers/${encodeURIComponent(cleanServerId)}/resources`,
                cleanApiKey
            );
            if (r.ok) {
                const json = await r.json();
                const attr = json.attributes || {};
                const rsrc = attr.resources || {};
                const currentState = attr.current_state || 'offline';
                const running = currentState === 'running';
                return res.json({
                    ok: true,
                    state: currentState,
                    serverId: cleanServerId,
                    connected: running,
                    botProcessRunning: running,
                    memoryMB: ((rsrc.memory_bytes || 0) / (1024 * 1024)).toFixed(1),
                    cpu: (rsrc.cpu_absolute || 0).toFixed(1),
                    diskMB: ((rsrc.disk_bytes || 0) / (1024 * 1024)).toFixed(1),
                    lastMessage: `KataBump Server: ${currentState.toUpperCase()}`
                });
            }
        } catch (_) {}
    }

    const cleanPhone = String(req.body.phoneNumber || '').replace(/[^0-9]/g, '');
    const info = cleanPhone ? botRuntimeStatus.get(cleanPhone) : null;
    const isOnline = cleanPhone ? activeSockets.has(cleanPhone) : activeSockets.size > 0;
    const botRunning = cleanPhone ? customBotProcesses.has(cleanPhone) : customBotProcesses.size > 0;
    const memMB = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

    res.json({
        ok: true,
        state: isOnline ? 'running' : 'offline',
        serverId: info?.serverId || '',
        connected: Boolean(info?.connected ?? isOnline),
        botProcessRunning: Boolean(info?.botProcessRunning ?? botRunning),
        stage: info?.stage || (isOnline ? 'connected' : 'offline'),
        pairingCode: info?.pairingCode || null,
        qrDataUrl: info?.qrDataUrl || null,
        lastMessage: info?.lastMessage || (isOnline ? 'Connected' : 'Not connected yet'),
        activeBots: activeSockets.size,
        memoryMB: memMB,
        uptimeMinutes: Math.floor(process.uptime() / 60)
    });
});

// --- POWER / RESTART BOT SESSION + KATABUMP POWER ---
app.post('/api/power', async (req, res) => {
    const cleanPhone = String(req.body.phoneNumber || '').replace(/[^0-9]/g, '');
    const signal = req.body.signal || 'restart';
    const cfg = cleanPhone ? dbCache.bots[cleanPhone] : null;
    const targetServerId = String(req.body.serverId || cfg?.serverId || '').trim();
    const targetApiKey = String(req.body.apiKey || cfg?.apiKey || '').trim();

    if (targetServerId && targetApiKey) {
        await sendKataBumpPower(targetServerId, targetApiKey, signal);
    }

    if (cleanPhone && cfg) {
        if (signal === 'stop') {
            const sock = activeSockets.get(cleanPhone);
            if (sock) {
                try { sock.end(undefined); } catch (_) {}
                activeSockets.delete(cleanPhone);
            }
            if (customBotProcesses.has(cleanPhone)) {
                try { customBotProcesses.get(cleanPhone).kill(); } catch (_) {}
                customBotProcesses.delete(cleanPhone);
            }
            setBotStatus(cleanPhone, {
                connected: false,
                botProcessRunning: false,
                pairingCode: null,
                qrDataUrl: null,
                stage: 'stopped',
                lastMessage: 'Bot stopped by user'
            });
        } else {
            await startWhatsAppBot(cfg);
        }
    }
    res.json({ ok: true });
});

app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'API route nahi mila.' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, async () => {
    console.log(`🌐 HIMANSHU VIP BOT running on port ${PORT}`);
    await restoreSavedBots();

    setInterval(() => {
        fetch(`${RENDER_EXTERNAL_URL}/api/meta`).catch(() => {});
    }, 10 * 60 * 1000);
});