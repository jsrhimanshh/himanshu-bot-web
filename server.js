const express = require('express');
const path = require('path');
const fs = require('fs');

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DB_FILE = path.join(__dirname, 'users.json');
const QUEUE_FILE = path.join(__dirname, 'bot-queue.json');

// Immutable Master Admin Key (No Forgot / No Change)
const OWNER_ID = '918595142791';
const ADMIN_MASTER_KEY = '07022004';

// Optional Cloud Storage (JSONBin.io)
const JSONBIN_ID = process.env.JSONBIN_ID || '';
const JSONBIN_KEY = process.env.JSONBIN_KEY || '';

let dbCache = {
    users: {},
    announcement: '🔥 Welcome to HIMANSHU VIP BOT v4.2! 24/7 WhatsApp Bot Setup & Pairing Live!'
};

let queueCache = {
    jobs: []
};

function loadLocalData() {
    try {
        if (fs.existsSync(DB_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
            if (parsed.users) dbCache = parsed;
            else dbCache.users = parsed;
        }
    } catch (_) {}

    try {
        if (fs.existsSync(QUEUE_FILE)) {
            const parsedQueue = JSON.parse(fs.readFileSync(QUEUE_FILE, 'utf8'));
            if (Array.isArray(parsedQueue.jobs)) queueCache = parsedQueue;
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

function saveQueue() {
    fs.writeFileSync(QUEUE_FILE, JSON.stringify(queueCache, null, 2), 'utf8');
}

function isValidAdminKey(key) {
    return String(key || '').trim() === ADMIN_MASTER_KEY;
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
    res.json({ ok: true, users: list, announcement: dbCache.announcement, queueCount: queueCache.jobs.length });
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

// --- 24/7 WHATSAPP BOT DEPLOY / QUEUE STREAM ---
app.post('/api/deploy-stream', async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const sendEvent = (type, payload) => {
        res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
    };

    const { phoneNumber, botPrefix, botName, autoRead, welcomeNote, accountUser } = req.body;
    const cleanPhone = (phoneNumber || '').replace(/[^0-9]/g, '');

    if (cleanPhone.length < 10) {
        const msg = 'Valid WhatsApp number (country code ke saath, jaise 9198XXXXXXXX) zaroori hai.';
        sendEvent('log', { line: `❌ ${msg}` });
        sendEvent('error', { message: msg });
        return res.end();
    }

    const safePrefix = (botPrefix || '!').trim().slice(0, 2) || '!';
    const safeBotName = (botName || 'HIMANSHU VIP BOT').replace(/['"\\]/g, '').slice(0, 35);
    const safeAutoRead = Boolean(autoRead);
    const safeWelcome = String(welcomeNote || '👑 HIMANSHU VIP BOT Online 24/7!').slice(0, 220);

    try {
        sendEvent('log', { line: `📱 WhatsApp Number: ${cleanPhone}` });
        sendEvent('log', { line: `⚙️ Config Saved -> Name: ${safeBotName} | Prefix: ${safePrefix} | AutoRead: ${safeAutoRead ? 'ON' : 'OFF'}` });

        const job = {
            id: `job_${Date.now()}`,
            phoneNumber: cleanPhone,
            prefix: safePrefix,
            botName: safeBotName,
            autoReadStatus: safeAutoRead,
            welcomeNote: safeWelcome,
            accountUser: accountUser || 'guest',
            status: 'queued',
            createdAt: new Date().toISOString()
        };

        queueCache.jobs.push(job);
        saveQueue();

        if (accountUser && dbCache.users[accountUser]) {
            dbCache.users[accountUser].deployments = (dbCache.users[accountUser].deployments || 0) + 1;
            await saveDB();
        }

        sendEvent('log', { line: `✅ Bot request queued (${job.id}). 24/7 bot runner will link & keep it active.` });
        sendEvent('done', {
            pairingCode: 'READY-FOR-PAIRING',
            jobId: job.id,
            config: job
        });
        res.end();
    } catch (err) {
        const reason = err && err.message ? err.message : 'Unknown deploy error';
        sendEvent('log', { line: `❌ ${reason}` });
        sendEvent('error', { message: reason });
        res.end();
    }
});

// --- QUEUE STATUS / WORKER POLL ---
app.get('/api/bot-queue', (req, res) => {
    res.json({ ok: true, jobs: queueCache.jobs });
});

app.post('/api/status', (req, res) => {
    res.json({
        ok: true,
        state: 'running',
        queuedJobs: queueCache.jobs.length,
        mode: '24/7-bot-queue'
    });
});

app.post('/api/power', (req, res) => {
    res.json({ ok: true, mode: '24/7-bot-queue' });
});

app.use('/api', (req, res) => {
    res.status(404).json({ ok: false, error: 'API route nahi mila.' });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`🌐 HIMANSHU VIP BOT v4.2 running on http://localhost:${PORT}`));