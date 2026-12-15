const express = require('express');
const cors = require('cors');
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');
const path = require('path');

const app = express();
app.use(cors());
app.use(express.json({ limit: '2mb' }));

// Added Gmail accounts memory mein store honge: [{ email, appPassword }]
let accounts = [];

// OTP extract karne ka function (4 se 8 digit)
function extractOTP(subject, text) {
    const combined = `${subject} ${text}`;
    const isOtpRelated = /(otp|code|verification|verify|pin|passcode|password|one-time|auth)/i.test(combined);
    if (!isOtpRelated) return null;

    const matches = combined.match(/\b\d{4,8}\b/g);
    if (!matches) return null;

    // Common years aur non-OTP numbers ko filter out karne ki koshish
    const ignored = ['2024', '2025', '2026', '2027', '2028'];
    const validCodes = matches.filter(num => !ignored.includes(num));
    return validCodes.length > 0 ? validCodes[0] : null;
}

// Single Gmail account se latest 15 mails fetch karne ka function
async function fetchAccountEmails(account) {
    const client = new ImapFlow({
        host: 'imap.gmail.com',
        port: 993,
        secure: true,
        auth: {
            user: account.email,
            pass: String(account.appPassword || '').replace(/\s+/g, '')
        },
        logger: false
    });

    const fetchedMails = [];

    try {
        await client.connect();
        const lock = await client.getMailboxLock('INBOX');

        try {
            const totalMessages = client.mailbox.exists;
            if (totalMessages > 0) {
                const startSeq = Math.max(1, totalMessages - 14);
                for await (const msg of client.fetch(`${startSeq}:*`, { source: true, uid: true })) {
                    const parsed = await simpleParser(msg.source);
                    const subject = parsed.subject || '(No Subject)';
                    const from = parsed.from?.text || 'Unknown';
                    const text = parsed.text || '';
                    const date = parsed.date || new Date();
                    const otp = extractOTP(subject, text);

                    fetchedMails.push({
                        id: `${account.email}_${msg.uid}`,
                        accountEmail: account.email,
                        from,
                        subject,
                        snippet: text.substring(0, 150).replace(/\s+/g, ' ').trim(),
                        fullText: text,
                        date,
                        otp
                    });
                }
            }
        } finally {
            lock.release();
        }

        await client.logout();
        return { success: true, emails: fetchedMails };
    } catch (err) {
        return { success: false, error: err.message };
    }
}

// Localhost par kholo toh index.html serve karega
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// Health check route
app.get('/api/status', (req, res) => {
    res.json({
        online: true,
        accountsCount: accounts.length,
        accounts: accounts.map(a => a.email)
    });
});

// Naya Gmail account verify karke add karne ka route
app.post('/api/add-account', async (req, res) => {
    const { email, appPassword } = req.body || {};
    if (!email || !appPassword) {
        return res.status(400).json({
            success: false,
            error: 'Email aur 16-digit App Password dono zaroori hain.'
        });
    }

    const cleanEmail = String(email).trim();
    const cleanPass = String(appPassword).trim();

    const alreadyExists = accounts.some(
        acc => acc.email.toLowerCase() === cleanEmail.toLowerCase()
    );
    if (alreadyExists) {
        return res.status(400).json({
            success: false,
            error: 'Yeh Gmail account pehle se added hai.'
        });
    }

    const testAcc = { email: cleanEmail, appPassword: cleanPass };
    const testFetch = await fetchAccountEmails(testAcc);

    if (!testFetch.success) {
        return res.status(401).json({
            success: false,
            error: 'IMAP login failed! Email ya 16-digit Gmail App Password check karein.'
        });
    }

    accounts.push(testAcc);
    res.json({
        success: true,
        message: 'Account successfully added aur verify ho gaya!'
    });
});

// Firebase / frontend se accounts sync karne ka route (jab server restart ho)
app.post('/api/sync-accounts', (req, res) => {
    const { accounts: incoming } = req.body || {};
    if (Array.isArray(incoming)) {
        incoming.forEach(acc => {
            if (acc && acc.email && acc.appPassword) {
                const cleanEmail = String(acc.email).trim();
                const cleanPass = String(acc.appPassword).trim();
                const exists = accounts.some(
                    a => a.email.toLowerCase() === cleanEmail.toLowerCase()
                );
                if (!exists) {
                    accounts.push({ email: cleanEmail, appPassword: cleanPass });
                }
            }
        });
    }
    res.json({ success: true, total: accounts.length });
});

// Account hatane ka route
app.post('/api/remove-account', (req, res) => {
    const { email } = req.body || {};
    if (!email) {
        return res.status(400).json({ success: false, error: 'Email required' });
    }
    accounts = accounts.filter(acc => acc.email.toLowerCase() !== String(email).toLowerCase());
    res.json({ success: true, total: accounts.length });
});

// Sabhi added accounts ke emails + extracted OTPs laane ka route
app.get('/api/emails', async (req, res) => {
    if (accounts.length === 0) {
        return res.json({ accounts: [], emails: [], otps: [] });
    }

    let allEmails = [];
    for (const acc of accounts) {
        const result = await fetchAccountEmails(acc);
        if (result.success) {
            allEmails = allEmails.concat(result.emails);
        }
    }

    // Latest mail sabse upar
    allEmails.sort((a, b) => new Date(b.date) - new Date(a.date));

    // Jin mails mein OTP mila unko alag array mein
    const otps = allEmails.filter(mail => mail.otp !== null);

    res.json({
        accounts: accounts.map(a => a.email),
        emails: allEmails,
        otps
    });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
});
