import {
  enforceLocalhostForAuth,
  getStandaloneUrl,
  getFirebase,
  signInWithGoogle,
  signOutCurrentUser,
  onAuthStateChanged,
  handleFirestoreError,
  OperationType,
  doc,
  collection,
  addDoc,
  deleteDoc,
  query,
  where,
  onSnapshot,
  serverTimestamp,
} from '/firebase-client.js';

enforceLocalhostForAuth();

const $ = (id) => document.getElementById(id);
const R = Math.PI / 180;

const DEFAULT_CFG = {
  title: 'Mach Number Effects on the NACA 0012 Airfoil',
  authors: 'Department of Aeronautical Engineering',
  notice: '',
  abstract:
    'This study examines how freestream Mach number changes the pressure distribution and lift of the symmetric NACA 0012 airfoil, using an inviscid baseline with the Prandtl–Glauert correction. At 2° angle of attack the estimated critical Mach number is about 0.64.',
  hide: [],
};

const TEXT_KEYS = ['title', 'authors', 'notice', 'abstract'];
const SECTION_MAP = {
  lab: 'Simulator',
  results: 'Results',
  method: 'Method',
  refs: 'References',
};

let cfg = { ...DEFAULT_CFG };
let firebaseCtx = null;
let currentUser = null;
let casesUnsub = null;
let configUnsub = null;

function applySiteConfig(next) {
  cfg = { ...DEFAULT_CFG, ...next };
  TEXT_KEYS.forEach((k) => {
    const el = $(k);
    if (el) el.textContent = typeof cfg[k] === 'string' ? cfg[k] : '';
  });
  $('notice').hidden = !cfg.notice;
  const hiddenList = Array.isArray(cfg.hide) ? cfg.hide : [];
  for (const s in SECTION_MAP) {
    const off = hiddenList.includes(s);
    const sec = $(s);
    if (sec) sec.hidden = off;
    const link = document.querySelector(`#nav a[href="#${s}"]`);
    if (link) link.hidden = off;
  }
}

// ---------- 120-panel Hess-Smith Airfoil Solver ----------
const N = 60;
const half = (x) =>
  0.6 * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);

const P = [];
for (let i = 0; i <= 2 * N; i++) {
  const x = (1 + Math.cos((i * Math.PI) / N)) / 2;
  P.push([x, (i <= N ? -1 : 1) * half(x)]);
}
P[N][1] = 0;

function solve(al) {
  const n = 2 * N;
  const S = [...Array(n)].map((_, i) => {
    const a = P[i];
    const b = P[i + 1];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const L = Math.hypot(dx, dy);
    return { x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, a, L, c: dx / L, s: dy / L };
  });
  const ca = Math.cos(al * R);
  const sa = Math.sin(al * R);
  const A = [];
  const T = [];
  for (let i = 0; i < n; i++) {
    const p = S[i];
    const row = [];
    const t = [];
    let nv = 0;
    let tv = 0;
    for (let j = 0; j < n; j++) {
      const q = S[j];
      const dx = p.x - q.a[0];
      const dy = p.y - q.a[1];
      const X = dx * q.c + dy * q.s;
      const Y = -dx * q.s + dy * q.c;
      const u = Math.log(Math.hypot(X, Y) / Math.hypot(X - q.L, Y)) / (2 * Math.PI);
      const v = (i === j ? Math.PI : Math.atan2(Y * q.L, X * (X - q.L) + Y * Y)) / (2 * Math.PI);
      const g = (U, V) => {
        const gx = U * q.c - V * q.s;
        const gy = U * q.s + V * q.c;
        return [-gx * p.s + gy * p.c, gx * p.c + gy * p.s];
      };
      const src = g(u, v);
      const vor = g(v, -u);
      row.push(src[0]);
      t.push(src[1]);
      nv += vor[0];
      tv += vor[1];
    }
    row.push(nv, -(-ca * p.s + sa * p.c));
    t.push(tv, ca * p.c + sa * p.s);
    A.push(row);
    T.push(t);
  }
  const k = T[0].map((v, j) => v + T[n - 1][j]);
  const f = k.pop();
  A.push([...k, -f]);
  const m = n + 1;
  for (let c = 0; c < m; c++) {
    let r = c;
    for (let i = c + 1; i < m; i++) {
      if (Math.abs(A[i][c]) > Math.abs(A[r][c])) r = i;
    }
    [A[c], A[r]] = [A[r], A[c]];
    for (let i = 0; i < m; i++) {
      if (i !== c) {
        const z = A[i][c] / A[c][c];
        for (let j = c; j <= m; j++) A[i][j] -= z * A[c][j];
      }
    }
  }
  const z = A.map((r, i) => r[m] / r[i]);
  let fx = 0;
  let fy = 0;
  const cp = S.map((p, i) => {
    let v = T[i][n + 1];
    for (let j = 0; j <= n; j++) v += T[i][j] * z[j];
    const C = 1 - v * v;
    fx += C * p.L * p.s;
    fy -= C * p.L * p.c;
    return { x: p.x, c: C };
  });
  return { cp, cl: fy * ca - fx * sa, min: Math.min(...cp.map((o) => o.c)) };
}

const beta = (M) => Math.sqrt(1 - M * M);
const crit = (M) => (2 / (1.4 * M * M)) * (((1 + 0.2 * M * M) / 1.2) ** 3.5 - 1);

function mcr(minCp0) {
  let l = 0.05;
  let h = 0.99;
  for (let i = 0; i < 40; i++) {
    const M = (l + h) / 2;
    if (minCp0 / beta(M) > crit(M)) l = M;
    else h = M;
  }
  return l;
}

// ---------- UI Rendering ----------
const svgPath = (pts, col, d = '') =>
  `<polyline points="${pts.join(' ')}" stroke="var(--${col})" stroke-width="2" stroke-dasharray="${d}"/>`;
const svgText = (x, y, s) => `<text x="${x}" y="${y}">${s}</text>`;

let cur = null;
let sol = null;
let solA = null;

function draw() {
  const al = +$('a').value;
  const M = +$('m').value;
  const b = beta(M);
  if (al !== solA) {
    sol = solve(al);
    solA = al;
  }
  const min = sol.min / b;
  const Mc = mcr(sol.min);
  const cl = sol.cl / b;
  cur = {
    al,
    M,
    cl,
    min,
    pgFactor: 1 / b,
    criticalMach: Mc,
    cp: sol.cp.map((o) => [o.x, o.c / b]),
  };

  $('av').textContent = `${al}°`;
  $('mv').textContent = M.toFixed(2);
  $('warn').textContent =
    M > Mc
      ? `Above the critical Mach number (${Mc.toFixed(3)}): expect shocks. These linear-theory values are not reliable.`
      : 'Subcritical flow: the Prandtl–Glauert estimate applies.';

  const metrics = [
    ['Lift coefficient', cl.toFixed(4)],
    ['Minimum Cp', min.toFixed(3)],
    ['PG factor', (1 / b).toFixed(4)],
    ['Critical Mach', Mc.toFixed(3)],
    ['Velocity (m/s)', (M * 340.3).toFixed(1)],
    ['Dynamic pressure (kPa)', (0.7 * 101.325 * M * M).toFixed(2)],
  ];
  $('out').innerHTML = metrics
    .map(([k, v]) => `<div class="card">${k}<b>${v}</b></div>`)
    .join('');

  const lo = Math.min(-1, min, M > 0.3 ? crit(M) : 0);
  const Y = (c) => 10 + ((c - lo) / (1.1 - lo)) * 230;
  const X = (x) => 40 + x * 350;
  const xy = ([x, c]) => `${X(x)},${Y(c)}`;
  $('cp').innerHTML =
    svgPath([`40,${Y(0)}`, `390,${Y(0)}`], 'line') +
    svgPath(cur.cp.slice(N).map(xy), 'blue') +
    svgPath(cur.cp.slice(0, N).map(xy), 'red') +
    (M > 0.3 ? svgPath([`40,${Y(crit(M))}`, `390,${Y(crit(M))}`], 'mute', '5 4') : '') +
    svgText(2, Y(lo) + 8, lo.toFixed(1)) +
    svgText(2, Y(0) + 4, '0') +
    svgText(2, Y(1) + 4, '1') +
    svgText(40, 256, 'x/c = 0') +
    svgText(375, 256, '1');

  const top = Math.max(0.1, Math.abs(sol.cl / beta(0.75)));
  const px = (v) => 40 + (v / 0.75) * 350;
  const py = (c) => 110 - (c / top) * 90;
  const pts = (a, z) =>
    [...Array(31)].map((_, i) => {
      const v = a + ((z - a) * i) / 30;
      return `${px(v)},${py(sol.cl / beta(v))}`;
    });
  const e = Math.min(Mc, 0.75);
  $('cl').innerHTML =
    svgPath(['40,110', '390,110'], 'line') +
    svgPath(pts(0, e), 'blue') +
    (e < 0.75 ? svgPath(pts(e, 0.75), 'red', '5 4') : '') +
    `<circle cx="${px(M)}" cy="${py(cl)}" r="5" style="fill:var(--ink)"/>` +
    svgText(2, 24, top.toFixed(2)) +
    svgText(2, 114, '0') +
    svgText(2, 204, (-top).toFixed(2)) +
    svgText(40, 216, 'Mach 0') +
    svgText(365, 216, '0.75');
}

function setStatus(msg, kind = '') {
  const el = $('saveStatus');
  el.textContent = msg;
  el.className = `status-msg${kind ? ' ' + kind : ''}`;
}

function showBrowserFallback() {
  const link = $('openBrowserLink');
  link.href = getStandaloneUrl();
  link.hidden = false;
}

// Standard browser CSV download (replaces Claude-only downloads API)
$('csvBtn').onclick = () => {
  if (!cur) return;
  const csv =
    'x_c,Cp\n' + cur.cp.map((r) => r.map((v) => v.toFixed(5)).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `naca0012-cp-a${cur.al}-M${cur.M.toFixed(2)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  setStatus('CSV downloaded.', 'ok');
};

async function handleSignIn() {
  setStatus('');
  const result = await signInWithGoogle();
  if (result.needsStandaloneBrowser) {
    showBrowserFallback();
    setStatus('Popup blocked or unavailable here. Use "Open in Browser to Sign In".', 'err');
  } else if (result.error) {
    setStatus('Could not sign in. Please try again.', 'err');
  }
  return result.user;
}

$('signInBtn').onclick = handleSignIn;
$('signOutBtn').onclick = async () => {
  await signOutCurrentUser();
  setStatus('Signed out.');
};

async function recordSignedInVisit(user) {
  const key = `naca0012:visitRecorded:${user.uid}`;
  try {
    if (sessionStorage.getItem(key) === '1') return;
    const idToken = await user.getIdToken();
    const resp = await fetch('/api/visits/record', {
      method: 'POST',
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (resp.ok) {
      sessionStorage.setItem(key, '1');
    }
  } catch (err) {
    console.warn('Visit record skipped:', err);
  }
}

function renderSavedCases(docs) {
  const tbody = $('cases');
  tbody.innerHTML = '';
  if (!docs.length) {
    $('cbox').hidden = true;
    return;
  }
  $('cbox').hidden = false;
  for (const item of docs) {
    const d = item.data;
    const tr = tbody.insertRow();
    tr.insertCell().textContent = Number(d.alpha).toFixed(1);
    tr.insertCell().textContent = Number(d.mach).toFixed(2);
    tr.insertCell().textContent = Number(d.cl).toFixed(4);
    tr.insertCell().textContent = Number(d.minCp).toFixed(3);
    tr.insertCell().textContent = Number(d.criticalMach).toFixed(3);
    const actionCell = tr.insertCell();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'danger';
    btn.textContent = 'Delete';
    btn.onclick = async () => {
      try {
        await deleteDoc(doc(firebaseCtx.db, 'savedCases', item.id));
      } catch (err) {
        setStatus('Could not delete case.', 'err');
        handleFirestoreError(err, OperationType.DELETE, `savedCases/${item.id}`, firebaseCtx.auth);
      }
    };
    actionCell.appendChild(btn);
  }
}

function attachSavedCasesListener(user) {
  casesUnsub?.();
  casesUnsub = null;
  if (!user || !firebaseCtx) {
    renderSavedCases([]);
    return;
  }
  const q = query(collection(firebaseCtx.db, 'savedCases'), where('ownerId', '==', user.uid));
  casesUnsub = onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, data: d.data() }))
        .sort((a, b) => {
          const ta = a.data.createdAt?.toMillis ? a.data.createdAt.toMillis() : 0;
          const tb = b.data.createdAt?.toMillis ? b.data.createdAt.toMillis() : 0;
          return tb - ta;
        });
      renderSavedCases(items);
    },
    (err) => {
      handleFirestoreError(err, OperationType.LIST, 'savedCases', firebaseCtx.auth);
    }
  );
}

$('saveBtn').onclick = async () => {
  if (!cur) return;
  try {
    const ctx = await getFirebase();
    firebaseCtx = ctx;
    let user = ctx.auth.currentUser;
    if (!user) {
      setStatus('Sign in with Google to save this case…');
      user = await handleSignIn();
      if (!user) return;
    }
    const payload = {
      ownerId: user.uid,
      alpha: Number(cur.al),
      mach: Number(cur.M.toFixed(2)),
      cl: Number(cur.cl.toFixed(4)),
      minCp: Number(cur.min.toFixed(3)),
      pgFactor: Number(cur.pgFactor.toFixed(4)),
      criticalMach: Number(cur.criticalMach.toFixed(3)),
      createdAt: serverTimestamp(),
    };
    await addDoc(collection(ctx.db, 'savedCases'), payload);
    setStatus('Case saved to your account.', 'ok');
  } catch (err) {
    setStatus('Could not save case.', 'err');
    if (firebaseCtx) {
      handleFirestoreError(err, OperationType.CREATE, 'savedCases', firebaseCtx.auth);
    }
  }
};

// Initial render
$('a').oninput = $('m').oninput = draw;
draw();
applySiteConfig(DEFAULT_CFG);

// Load public site config & initialize Firebase Auth + live listeners
(async () => {
  try {
    const r = await fetch('/api/config', { cache: 'no-store' });
    if (r.ok) {
      const data = await r.json();
      if (data?.config) applySiteConfig(data.config);
    }
  } catch {
    // Fallback defaults already rendered
  }

  try {
    firebaseCtx = await getFirebase();
    configUnsub = onSnapshot(
      doc(firebaseCtx.db, 'site', 'config'),
      (snap) => {
        if (snap.exists()) applySiteConfig(snap.data());
      },
      (err) => {
        console.warn('Live config updates unavailable:', err?.message || err);
      }
    );

    onAuthStateChanged(firebaseCtx.auth, (user) => {
      currentUser = user || null;
      if (currentUser) {
        $('userLabel').textContent = currentUser.email || currentUser.displayName || 'Signed in';
        $('userLabel').hidden = false;
        $('signInBtn').hidden = true;
        $('signOutBtn').hidden = false;
        $('openBrowserLink').hidden = true;
        recordSignedInVisit(currentUser);
        attachSavedCasesListener(currentUser);
      } else {
        $('userLabel').hidden = true;
        $('signInBtn').hidden = false;
        $('signOutBtn').hidden = true;
        attachSavedCasesListener(null);
      }
    });
  } catch (err) {
    console.warn('Interactive account features unavailable:', err?.message || err);
  }
})();
