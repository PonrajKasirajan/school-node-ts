# SchoolDesk (Node.ts)

A lightweight, zero-external-dependency **TypeScript + Node.js** school management web application covering:

- **Admissions**: Student applications, pipeline statuses (`applied`, `under_review`, `approved`, `enrolled`, `rejected`), parent WhatsApp & email contacts, and automatic grade fee generation.
- **Fees & Payments**: Unique grade-wise fee structures, instant lookup by Admission Number, individual student special fees & discounts, partial/full payment collection, printable receipts (`RCPT-YYYY-NNNN`), overdue tracking, and WhatsApp/Email reminders.
- **WhatsApp & Email Communication**: Individual messaging, template quick-fill, personalized bulk broadcasts (`{{parent_name}}`, `{{student_name}}`, `{{grade}}`, `{{school_name}}`), communication audit logs, `wa.me` / `mailto:` 1-click links, **Meta WhatsApp Cloud API**, and built-in **SMTP** email delivery.
- **All Reports**: Executive Summary, Admissions Report, Fees & Collection Report, Pending Dues / Defaulters Report, WhatsApp Communication Report, and Email Communication Report with date/grade filtering, print view, and CSV downloads.

## Requirements

- **Node.js v22.18+ / v24+ / v26+** (uses built-in native TypeScript execution, `node:sqlite`, `node:http`, `node:net`, `node:tls`, and `node:test`).

## Quick Start (Local)

```powershell
# Start the server
node src/server.ts

# Or with auto-reload during development
node --watch src/server.ts

# Run automated tests
node --test tests/*.test.ts
```

Open `http://127.0.0.1:3000` in your browser.

## Free Hosting (Free Subdomain)

Because this app uses a persistent Node.js HTTP server + SQLite (rather than static-only hosting like GitHub Pages/Vercel static), deploy it to a **free Node/Docker host** that provides a free HTTPS subdomain:

### Option 1: Render (Free `https://<app-name>.onrender.com`)
1. Push this folder to a GitHub repository.
2. Sign in at [render.com](https://render.com) → **New + → Blueprint** (or **Web Service**) and select your repo.
3. Render automatically detects [`render.yaml`](render.yaml) and [`Dockerfile`](Dockerfile) (`node:24-alpine`, health check `/api/health`).
4. Click **Deploy** — you get a free HTTPS URL like `https://schooldesk-node-ts.onrender.com`.

### Option 2: Koyeb (Free `https://<app-name>.koyeb.app`)
1. Push this folder to GitHub.
2. Sign in at [koyeb.com](https://www.koyeb.com) → **Create Web Service → GitHub** → choose **Docker** builder (`Dockerfile`).
3. Set port `3000` and deploy to get a free `.koyeb.app` HTTPS URL.

### Important Note About Free-Tier Database Storage
- Free containers on Render/Koyeb use an **ephemeral filesystem**: when a free instance sleeps or redeploys, `data/school.db` resets to the initial seeded data.
- For permanent production school records, either attach a persistent disk/volume mounted at `/app/data` (available on Fly.io volumes or Render paid disks) or back up your reports via CSV exports.

## Configuration

Copy `.env.example` to `.env` or edit settings directly in the **Settings** tab inside the UI:

- `WHATSAPP_MODE=mock` (default sandbox + `wa.me` links) or `cloud_api` (Meta Graph API)
- `WHATSAPP_PHONE_NUMBER_ID` & `WHATSAPP_ACCESS_TOKEN` for live Meta WhatsApp Cloud API delivery
- `EMAIL_MODE=mock` (default sandbox + `mailto:` links) or `smtp` (Gmail/Outlook/custom SMTP)
- `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
