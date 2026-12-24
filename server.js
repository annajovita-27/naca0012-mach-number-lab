import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initializeApp as initializeAdminApp, getApps } from 'firebase-admin/app';
import { getAuth as getAdminAuth } from 'firebase-admin/auth';
import { getFirestore as getAdminFirestore, FieldValue } from 'firebase-admin/firestore';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CONFIG_PATH = path.join(__dirname, 'firebase-applet-config.json');
let firebaseConfig = {};
if (fs.existsSync(CONFIG_PATH)) {
  firebaseConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
}

const PROJECT_ID = process.env.GOOGLE_CLOUD_PROJECT || firebaseConfig.projectId || '';
const DATABASE_ID = process.env.FIRESTORE_DATABASE_ID || firebaseConfig.firestoreDatabaseId || '';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || 'annajovita27@gmail.com').trim().toLowerCase();

const ALLOWED_SECTIONS = new Set(['lab', 'results', 'method', 'refs']);

const DEFAULT_SITE_CONFIG = {
  title: 'Mach Number Effects on the NACA 0012 Airfoil',
  authors: 'Department of Aeronautical Engineering',
  notice: '',
  abstract:
    'This study examines how freestream Mach number changes the pressure distribution and lift of the symmetric NACA 0012 airfoil, using an inviscid baseline with the Prandtl–Glauert correction. At 2° angle of attack the estimated critical Mach number is about 0.64.',
  hide: [],
};

const adminApp =
  getApps().length > 0
    ? getApps()[0]
    : initializeAdminApp(PROJECT_ID ? { projectId: PROJECT_ID } : undefined);

const adminAuth = getAdminAuth(adminApp);
const adminDb = DATABASE_ID
  ? getAdminFirestore(adminApp, DATABASE_ID)
  : getAdminFirestore(adminApp);

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '64kb' }));

// Baseline security headers for all responses
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  next();
});

// Prevent caching and search indexing of the separate admin console and admin API
app.use(['/admin', '/api/admin'], (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  next();
});

function isAdminUser(decoded) {
  if (!decoded) return false;
  return (
    decoded.email_verified === true &&
    typeof decoded.email === 'string' &&
    decoded.email.trim().toLowerCase() === ADMIN_EMAIL
  );
}

async function requireAuth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required.' });
    }
    const idToken = header.slice(7).trim();
    if (!idToken) {
      return res.status(401).json({ error: 'Authentication token missing.' });
    }
    const decoded = await adminAuth.verifyIdToken(idToken);
    req.user = decoded;
    return next();
  } catch (err) {
    console.warn('Auth verification failed:', err?.code || err?.message || err);
    return res.status(401).json({ error: 'Invalid or expired sign-in session.' });
  }
}

function requireAdmin(req, res, next) {
  return requireAuth(req, res, () => {
    if (!isAdminUser(req.user)) {
      return res.status(403).json({
        error: 'Access denied. Administrator privileges are required.',
      });
    }
    return next();
  });
}

function sanitizeSiteConfig(raw) {
  if (!raw || typeof raw !== 'object') {
    return { error: 'Invalid configuration payload.' };
  }
  const title = typeof raw.title === 'string' ? raw.title.trim() : '';
  const authors = typeof raw.authors === 'string' ? raw.authors.trim() : '';
  const notice = typeof raw.notice === 'string' ? raw.notice.trim() : '';
  const abstract = typeof raw.abstract === 'string' ? raw.abstract.trim() : '';
  const hideInput = Array.isArray(raw.hide) ? raw.hide : null;

  if (!title || title.length > 140) {
    return { error: 'Title must be between 1 and 140 characters.' };
  }
  if (authors.length > 200) {
    return { error: 'Authors must be 200 characters or fewer.' };
  }
  if (notice.length > 500) {
    return { error: 'Announcement must be 500 characters or fewer.' };
  }
  if (abstract.length > 4000) {
    return { error: 'Abstract must be 4000 characters or fewer.' };
  }
  if (!hideInput || !hideInput.every((s) => typeof s === 'string' && ALLOWED_SECTIONS.has(s))) {
    return { error: 'Section visibility list contains an invalid section key.' };
  }

  return {
    value: {
      title,
      authors,
      notice,
      abstract,
      hide: [...new Set(hideInput)],
    },
  };
}

function formatConfigDoc(data) {
  if (!data) return { ...DEFAULT_SITE_CONFIG };
  return {
    title: typeof data.title === 'string' ? data.title : DEFAULT_SITE_CONFIG.title,
    authors: typeof data.authors === 'string' ? data.authors : DEFAULT_SITE_CONFIG.authors,
    notice: typeof data.notice === 'string' ? data.notice : DEFAULT_SITE_CONFIG.notice,
    abstract: typeof data.abstract === 'string' ? data.abstract : DEFAULT_SITE_CONFIG.abstract,
    hide: Array.isArray(data.hide)
      ? data.hide.filter((s) => typeof s === 'string' && ALLOWED_SECTIONS.has(s))
      : [],
  };
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ ok: true });
});

// Public Web SDK configuration (contains only public client config, never secrets or admin email)
app.get('/api/public-config', (req, res) => {
  res.json({
    apiKey: firebaseConfig.apiKey || '',
    authDomain: firebaseConfig.authDomain || '',
    projectId: firebaseConfig.projectId || '',
    storageBucket: firebaseConfig.storageBucket || '',
    messagingSenderId: firebaseConfig.messagingSenderId || '',
    appId: firebaseConfig.appId || '',
    firestoreDatabaseId: DATABASE_ID,
  });
});

// Public site configuration read endpoint
app.get('/api/config', async (req, res) => {
  try {
    const snap = await adminDb.doc('site/config').get();
    res.json({ config: formatConfigDoc(snap.exists ? snap.data() : null) });
  } catch (err) {
    console.error('Failed to load site config:', err);
    res.status(500).json({ error: 'Unable to load lab configuration.' });
  }
});

// Record a signed-in user visit atomically on the server (never writable from browser SDK)
app.post('/api/visits/record', requireAuth, async (req, res) => {
  try {
    if (isAdminUser(req.user)) {
      return res.json({ ok: true, skipped: true });
    }
    const uid = req.user.uid;
    const email = typeof req.user.email === 'string' ? req.user.email.slice(0, 254) : '';
    const displayName = typeof req.user.name === 'string' ? req.user.name.slice(0, 120) : '';

    await adminDb.doc(`visits/${uid}`).set(
      {
        uid,
        email,
        displayName,
        n: FieldValue.increment(1),
        lastVisitAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      },
      { merge: true }
    );
    return res.json({ ok: true });
  } catch (err) {
    console.error('Failed to record visit:', err);
    return res.status(500).json({ error: 'Unable to record visit.' });
  }
});

// Admin-only overview: stats, recent signed-in users, and editable config
app.get('/api/admin/overview', requireAdmin, async (req, res) => {
  try {
    const [cfgSnap, visitsSnap] = await Promise.all([
      adminDb.doc('site/config').get(),
      adminDb.collection('visits').get(),
    ]);

    let totalVisits = 0;
    const visitors = visitsSnap.docs.map((doc) => {
      const d = doc.data() || {};
      const count = Number.isFinite(Number(d.n)) ? Number(d.n) : 0;
      totalVisits += count;
      const ts = d.lastVisitAt?.toDate ? d.lastVisitAt.toDate().toISOString() : null;
      return {
        email: typeof d.email === 'string' ? d.email : '',
        displayName: typeof d.displayName === 'string' ? d.displayName : '',
        n: count,
        lastVisitAt: ts,
      };
    });

    visitors.sort((a, b) => (b.lastVisitAt || '').localeCompare(a.lastVisitAt || ''));

    return res.json({
      isAdmin: true,
      email: req.user.email || '',
      config: formatConfigDoc(cfgSnap.exists ? cfgSnap.data() : null),
      stats: {
        people: visitsSnap.docs.length,
        totalVisits,
      },
      recentVisitors: visitors.slice(0, 25),
    });
  } catch (err) {
    console.error('Failed to load admin overview:', err);
    return res.status(500).json({ error: 'Unable to load admin overview.' });
  }
});

// Admin-only config save endpoint (validated and written via Admin SDK)
app.put('/api/admin/config', requireAdmin, async (req, res) => {
  const checked = sanitizeSiteConfig(req.body);
  if (checked.error) {
    return res.status(400).json({ error: checked.error });
  }
  try {
    await adminDb.doc('site/config').set({
      ...checked.value,
      updatedAt: FieldValue.serverTimestamp(),
      updatedBy: req.user.uid,
    });
    return res.json({ ok: true, config: checked.value });
  } catch (err) {
    console.error('Failed to save site config:', err);
    return res.status(500).json({ error: 'Unable to save configuration.' });
  }
});

// Explicitly serve the separated Admin console on /admin and /admin/
app.get(['/admin', '/admin/'], (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin', 'index.html'));
});

// Serve static assets strictly from public/ (server files and configs stay unreachable)
app.use(express.static(path.join(__dirname, 'public')));

// Catch-all for unknown API routes
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found.' });
});

// Fallback to public user app for unknown non-admin paths
app.get(/.*/, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const port = Number(process.env.PORT || 8080);
const host = process.env.K_SERVICE ? '0.0.0.0' : '127.0.0.1';

app.listen(port, host, () => {
  console.log(`NACA 0012 Mach Number Lab running at http://localhost:${port}`);
});
