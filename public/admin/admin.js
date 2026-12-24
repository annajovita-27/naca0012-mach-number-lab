import {
  enforceLocalhostForAuth,
  getStandaloneUrl,
  getFirebase,
  signInWithGoogle,
  signOutCurrentUser,
  onAuthStateChanged,
  handleFirestoreError,
  OperationType,
  collection,
  onSnapshot,
} from '/firebase-client.js';

enforceLocalhostForAuth();

const $ = (id) => document.getElementById(id);

const TEXT_KEYS = ['title', 'authors', 'notice', 'abstract'];
const SECTIONS = [
  ['lab', 'Simulator'],
  ['results', 'Results'],
  ['method', 'Method'],
  ['refs', 'References'],
];

let firebaseCtx = null;
let visitsUnsub = null;

function showView(mode) {
  $('loginView').hidden = mode !== 'login';
  $('deniedView').hidden = mode !== 'denied';
  $('adminPanel').hidden = mode !== 'panel';
}

function fillForm(cfg) {
  TEXT_KEYS.forEach((k) => {
    $('f_' + k).value = typeof cfg?.[k] === 'string' ? cfg[k] : '';
  });
  const hidden = Array.isArray(cfg?.hide) ? cfg.hide : [];
  $('toggles').innerHTML = '';
  for (const [key, label] of SECTIONS) {
    const lbl = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.value = key;
    cb.checked = !hidden.includes(key);
    lbl.appendChild(cb);
    lbl.appendChild(document.createTextNode(label));
    $('toggles').appendChild(lbl);
  }
}

function renderVisitors(visitors) {
  const tbody = $('visitorsBody');
  tbody.innerHTML = '';
  if (!visitors || !visitors.length) {
    const tr = tbody.insertRow();
    const td = tr.insertCell();
    td.colSpan = 4;
    td.className = 'left';
    td.style.color = 'var(--mute)';
    td.textContent = 'No signed-in visits recorded yet.';
    return;
  }
  for (const v of visitors) {
    const tr = tbody.insertRow();
    const nameCell = tr.insertCell();
    nameCell.className = 'left';
    nameCell.textContent = v.displayName || '—';
    const emailCell = tr.insertCell();
    emailCell.className = 'left';
    emailCell.textContent = v.email || '—';
    tr.insertCell().textContent = String(v.n || 0);
    tr.insertCell().textContent = v.lastVisitAt
      ? new Date(v.lastVisitAt).toLocaleString()
      : '—';
  }
}

function stopVisitsListener() {
  visitsUnsub?.();
  visitsUnsub = null;
}

function startLiveVisitsListener() {
  stopVisitsListener();
  if (!firebaseCtx?.auth.currentUser) return;
  visitsUnsub = onSnapshot(
    collection(firebaseCtx.db, 'visits'),
    (snap) => {
      let total = 0;
      const rows = snap.docs.map((doc) => {
        const d = doc.data() || {};
        const n = Number.isFinite(Number(d.n)) ? Number(d.n) : 0;
        total += n;
        const lastVisitAt = d.lastVisitAt?.toDate ? d.lastVisitAt.toDate().toISOString() : null;
        return {
          displayName: typeof d.displayName === 'string' ? d.displayName : '',
          email: typeof d.email === 'string' ? d.email : '',
          n,
          lastVisitAt,
        };
      });
      rows.sort((a, b) => (b.lastVisitAt || '').localeCompare(a.lastVisitAt || ''));
      $('people').textContent = String(snap.docs.length);
      $('visits').textContent = String(total);
      renderVisitors(rows.slice(0, 25));
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'visits', firebaseCtx.auth);
    }
  );
}

async function verifyAndLoadAdmin(user) {
  stopVisitsListener();
  $('loginStatus').textContent = 'Verifying administrator permissions…';
  $('loginStatus').className = 'status-msg';
  try {
    const idToken = await user.getIdToken(true);
    const resp = await fetch('/api/admin/overview', {
      headers: { Authorization: `Bearer ${idToken}` },
      cache: 'no-store',
    });

    if (resp.status === 403) {
      $('deniedMsg').textContent = `Signed in as ${user.email || 'this account'}, which does not have administrator access.`;
      showView('denied');
      $('loginStatus').textContent = '';
      return;
    }

    if (resp.status === 401) {
      const errBody = await resp.json().catch(() => ({}));
      $('loginStatus').textContent = errBody.error || 'Sign-in session could not be verified. Please sign out and sign in again.';
      $('loginStatus').className = 'status-msg err';
      showView('login');
      return;
    }

    if (!resp.ok) {
      throw new Error('Server error while checking admin access.');
    }

    const data = await resp.json();
    $('people').textContent = String(data.stats?.people ?? 0);
    $('visits').textContent = String(data.stats?.totalVisits ?? 0);
    fillForm(data.config);
    renderVisitors(data.recentVisitors || []);
    showView('panel');
    $('loginStatus').textContent = '';

    // Attach real-time listener only after server confirmed admin identity
    startLiveVisitsListener();
  } catch (err) {
    console.error('Admin verification failed:', err);
    $('loginStatus').textContent = 'Could not verify access. Please reload and try again.';
    $('loginStatus').className = 'status-msg err';
    showView('login');
  }
}

$('adminSignInBtn').onclick = async () => {
  $('loginStatus').textContent = '';
  const result = await signInWithGoogle();
  if (result.needsStandaloneBrowser) {
    const link = $('adminOpenBrowserLink');
    link.href = getStandaloneUrl();
    link.hidden = false;
    $('loginStatus').textContent = 'Popup blocked or unavailable here. Use "Open in Browser to Sign In".';
    $('loginStatus').className = 'status-msg err';
  } else if (result.error) {
    $('loginStatus').textContent = 'Sign-in failed. Please try again.';
    $('loginStatus').className = 'status-msg err';
  }
};

const doSignOut = async () => {
  stopVisitsListener();
  await signOutCurrentUser();
  showView('login');
};
$('adminSignOutBtn').onclick = doSignOut;
$('deniedSignOutBtn').onclick = doSignOut;

$('pubBtn').onclick = async () => {
  const user = firebaseCtx?.auth.currentUser;
  if (!user) return;
  const saveMsg = $('saveMsg');
  saveMsg.textContent = 'Saving…';
  saveMsg.className = 'status-msg';
  $('pubBtn').disabled = true;

  const hide = [...$('toggles').querySelectorAll('input:not(:checked)')].map((i) => i.value);
  const payload = { hide };
  TEXT_KEYS.forEach((k) => {
    payload[k] = $('f_' + k).value;
  });

  try {
    const idToken = await user.getIdToken();
    const resp = await fetch('/api/admin/config', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify(payload),
    });
    const body = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      saveMsg.textContent = body.error || 'Could not save changes.';
      saveMsg.className = 'status-msg err';
      if (resp.status === 403 || resp.status === 401) {
        stopVisitsListener();
        showView('denied');
      }
      return;
    }
    saveMsg.textContent = 'Saved. Users see it now.';
    saveMsg.className = 'status-msg ok';
  } catch (err) {
    console.error('Save error:', err);
    saveMsg.textContent = 'Not saved. Check your connection and try again.';
    saveMsg.className = 'status-msg err';
  } finally {
    $('pubBtn').disabled = false;
  }
};

(async () => {
  try {
    firebaseCtx = await getFirebase();
    onAuthStateChanged(firebaseCtx.auth, (user) => {
      if (user) {
        $('adminUserLabel').textContent = user.email || user.displayName || 'Signed in';
        $('adminUserLabel').hidden = false;
        $('adminSignOutBtn').hidden = false;
        $('adminOpenBrowserLink').hidden = true;
        verifyAndLoadAdmin(user);
      } else {
        stopVisitsListener();
        $('adminUserLabel').hidden = true;
        $('adminSignOutBtn').hidden = true;
        showView('login');
      }
    });
  } catch (err) {
    console.error('Admin initialization failed:', err);
    $('loginStatus').textContent = 'Admin sign-in is unavailable right now.';
    $('loginStatus').className = 'status-msg err';
  }
})();
