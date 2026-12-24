import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {
  getFirestore,
  doc,
  collection,
  addDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

export const OperationType = Object.freeze({
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
});

// Normalize 127.0.0.1 to localhost before Google Sign-In
export function getStandaloneUrl() {
  const url = new URL(window.location.href);
  if (url.hostname === '127.0.0.1') {
    url.hostname = 'localhost';
  }
  return url.toString();
}

export function enforceLocalhostForAuth() {
  if (window.location.hostname === '127.0.0.1') {
    window.location.replace(getStandaloneUrl());
    return true;
  }
  return false;
}

export function isEmbeddedPreview() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

let cachedContext = null;

export async function getFirebase() {
  if (cachedContext) return cachedContext;
  const resp = await fetch('/api/public-config', { cache: 'no-store' });
  if (!resp.ok) {
    throw new Error('Could not load app configuration.');
  }
  const config = await resp.json();
  if (!config.apiKey || !config.projectId) {
    throw new Error('App authentication is not configured yet.');
  }
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = config.firestoreDatabaseId
    ? getFirestore(app, config.firestoreDatabaseId)
    : getFirestore(app);
  cachedContext = { app, auth, db, config };
  return cachedContext;
}

export function handleFirestoreError(error, operationType, path, authInstance) {
  const u = authInstance?.currentUser || null;
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    operationType,
    path,
    authInfo: {
      userId: u?.uid || null,
      email: u?.email || null,
      emailVerified: u?.emailVerified ?? null,
      isAnonymous: u?.isAnonymous ?? null,
      tenantId: u?.tenantId || null,
      providerInfo:
        u?.providerData?.map((p) => ({
          providerId: p.providerId,
          email: p.email,
        })) || [],
    },
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

const POPUP_FALLBACK_CODES = new Set([
  'auth/popup-blocked',
  'auth/popup-closed-by-user',
  'auth/cancelled-popup-request',
  'auth/unauthorized-domain',
]);

export async function signInWithGoogle() {
  const { auth } = await getFirebase();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const result = await signInWithPopup(auth, provider);
    return { user: result.user, needsStandaloneBrowser: false, error: null };
  } catch (err) {
    const code = err?.code || '';
    const needsStandaloneBrowser =
      isEmbeddedPreview() || POPUP_FALLBACK_CODES.has(code);
    return {
      user: null,
      needsStandaloneBrowser,
      error: code || err?.message || 'Sign-in failed.',
    };
  }
}

export async function signOutCurrentUser() {
  const { auth } = await getFirebase();
  await signOut(auth);
}

export {
  onAuthStateChanged,
  doc,
  collection,
  addDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  onSnapshot,
  serverTimestamp,
};
