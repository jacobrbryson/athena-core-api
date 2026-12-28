---
id: installations
title: Installations
summary: The System page lists everywhere I'm installed, with each one's version, health and last check-in.
where: Companion → System → Installations
status: partial
surfaces: [companion]
audiences: [adult]
triggers: [installations, installation, installed, where are you installed, app version, which version, latest version, check in, checked in, last check-in, remote installations, out of date]
---

## What I can do

The Installations page lists every place I'm running: the app on each phone,
tablet and car, linked Windows PCs, the camera bridge on the home computer, and my own server. Each
one shows:

- **Health** — Healthy, Needs a look, or Not heard from, with the reason. Needs a
  look covers a notification that didn't go through and notifications being turned
  off or not set up.
- **Version** — what it runs, and whether an update is available.
- **Last check-in** — when it last contacted me.

You see your own installs, and the PCs linked for your children. The owner also sees their family's, with the last
check-in in days rather than the time, because this page is for looking after the
app and not for checking on people.

**Unlink this PC** stops a PC using the account within a minute. It keeps working offline.

The page also has **Install on a Windows PC**. If the setup file has been
published, it gives you a download link that works for 15 minutes; if not, it says so.

## Where to find it

Companion → **System** in the left navigation → the **Installations** tab.
**Install or remove a phone** on that page opens Phone & car.

## When it doesn't work

- **Version says Not reported.** That app is older than the update that started
  reporting it. Install the latest one from Phone & car.
- **Not heard from.** It hasn't contacted me in a week. Usually it's switched off,
  offline or no longer used. Opening the app there is the first thing to try.
- **Notifications are turned off on the device.** Turn them on for Athena in that
  phone's own settings.

## Limits

- It only shows things. I can't turn an install off and on, or make one update,
  from here. You can remove your own phone in Phone & car.
- A Windows PC is listed only while it's linked. One that was never linked works offline and
  doesn't report back.
- Browsers, and phone numbers I can text, aren't listed: nothing is installed there.
- An install someone signed in to but never paired isn't listed.
- I can't tell a switched-off phone from one where the app was deleted.

## Under the hood

- Page: `../../../companion/src/components/InstallationsPage.tsx`, `../../../companion/src/api/installations.ts`; mock `../../../companion/mock/installations.ts`.
- Service: `src/services/installations.js` (+ test). Route `GET /api/v1/system/installations`, adults only. The owner (`systemHealth.isOwner`) also gets devices of profiles sharing one of their families; other people's exact `last_seen_at` never leaves the server.
- Sources: `paired_device` (platforms android, car and windows, paired, not revoked), `src/services/androidRelease.js` for the latest version, `athena_camera_bridge_health` through `src/services/outage/store.js`, and `K_REVISION`. No migration.
- Version and notification state: the Android app posts `app` to `POST /api/v1/llm/device-report` from `PushRegistrar.report`, stored in `paired_device.capabilities` by `src/services/devices.js`.
- Kid's PC setup: `src/services/windowsRelease.js` (+ test) and `src/services/androidRelease.js` share `src/services/appRelease.js`. Routes `GET /api/v1/windows/release` and `POST /api/v1/windows/release/link`, adults signed in on the site only. See `kids-offline-pc.md`.
- Unlink is `DELETE /api/v1/devices/:uuid`; `CHILDS_PC_SQL` in `src/services/devices.js` lets a parent end a child's PC, and no other device of theirs.
- Disable, re-enable and "ask to update" are designed, not built: `../../../docs/architecture/kids-offline-windows.md` section 11.
