# NACA 0012 Mach Number Lab

Interactive airfoil compressibility lab featuring a 120-panel Hess–Smith solver with the Prandtl–Glauert correction, live SVG plots, CSV export, and **separated, server-secured User and Admin portals**.

## Live App

- **User Site:** https://naca0012-lab-1037721904640.asia-southeast1.run.app
- **Admin Console (owner only):** https://naca0012-lab-1037721904640.asia-southeast1.run.app/admin

## Architecture & Security

- **Separated Portals:**
  - `public/index.html` & `public/app.js` — public user interface (no admin HTML, no admin link, no admin JS).
  - `public/admin/index.html` & `public/admin/admin.js` — isolated admin console served with `Cache-Control: no-store, private` and `X-Robots-Tag: noindex, nofollow`.
- **Backend Authorization (`server.js`):**
  - Verifies Firebase ID tokens cryptographically with `firebase-admin/auth` (`verifyIdToken`).
  - `GET /api/admin/overview` and `PUT /api/admin/config` require a verified admin email (`ADMIN_EMAIL` env var; defaults to `annajovita27@gmail.com`). Unauthorized users receive `403`.
  - `POST /api/visits/record` atomically increments `visits/{uid}` on the server so clients cannot spoof counts.
- **Database Rules (`firestore.rules`):**
  - `site/config`: public single-document `get` only; all client writes denied (server-only via Admin SDK).
  - `visits/{userId}`: readable only by the verified admin; all client writes denied.
  - `savedCases/{caseId}`: private to each signed-in user (`ownerId == request.auth.uid`) with strict schema, type, numeric-range, and `request.time` validation; updates blocked.
  - Default deny on all other paths.

## Project Structure

```text
.
├── server.js                    # Express API & separated static routing
├── firestore.rules              # Least-privilege Firestore security rules
├── firebase-blueprint.json      # Data model specification
├── firebase-applet-config.json  # Public Firebase Web SDK config (no private keys)
├── .firebaserc                  # Firebase project mapping
├── package.json                 # Runtime dependencies and scripts
└── public/
    ├── index.html               # Public user site
    ├── app.js                   # Hess–Smith solver, plots, CSV export, saved cases
    ├── styles.css               # Shared responsive light/dark styles
    ├── firebase-client.js       # Shared Firebase Web SDK helper
    └── admin/
        ├── index.html           # Isolated admin console
        └── admin.js             # Admin auth verification, analytics & content editor
```

## Run Locally

```bash
npm install
npm start
```

Server starts on `http://localhost:8080` (respecting `PORT`). Run syntax checks with:

```bash
npm run check
```

## Redeploy to Google Cloud Run

```bash
CLOUDSDK_CORE_INTERACTIVE_UX_STYLE=OFF gcloud alpha run deploy naca0012-lab \
  --project="quick-math-g4flp" \
  --source . --no-build --base-image=nodejs22 --run-upload \
  --region=asia-southeast1 --allow-unauthenticated \
  --max=1 --no-cpu-boost \
  --labels=managed-by=antigravity --quiet
```

## Deploy Firestore Rules

```bash
gcloud alpha firebase security-rules release "cloud.firestore/naca0012-lab-db" \
  --source=firestore.rules --project="quick-math-g4flp" --quiet
```
