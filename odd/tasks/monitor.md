# vigia: external monitor for the Raspberry Pi

## Objective
Know from outside home whether the Pi apps are up, and when they are not, whether the cause is
the Pi itself (off/hung), its network path (public IP, DDNS, port forwarding) or the home internet.
Push notifications to the phone through an installable PWA.

## Constraints
- Server runs on coolify.becode.com.ar (separate VPS), domain vigia.becode.com.ar.
- Pi and home agents keep no resident process: cron / Task Scheduler + curl/PowerShell.
- New Pi apps/services are discovered automatically (Coolify API, Traefik rules, docker).
- Covers opencode remote and claude remote.

## Tasks
- [x] T01 Server: heartbeat API, external probes, diagnosis, web push, PWA dashboard (route: delegated writer, trigger: 2+ non-trivial files)
- [x] T02 Pi agent (bash, cron every minute) with auto-discovery (same writer)
- [ ] T03 Home agents: Windows PowerShell + Task Scheduler, Linux cron (same writer)
- [x] T04 Deploy on coolify.becode.com.ar, env secrets, domain (inline)
- [x] T05 Install Pi agent cron, end-to-end check, push subscription test (inline)
- [x] T06 Pi agent reports only Coolify-managed containers (b35828d)
- [x] T07 Settle period: items alert only after SETTLE_HOURS (default 24) of being tracked (route: delegated writer, trigger: 2+ non-trivial files)
- [x] T08 Quiet notifications: push only for problems that persist ALERT_MINUTES (default 5) of wall-clock time, never for warn-level banner changes or disappeared items; retry transient web probe errors once; suppress per-item alerts during a whole-Pi outage (route: delegated writer, trigger: 2+ non-trivial files; bf36918, a324405 resets item timers after a whole outage)
- [x] T09 Pi agent skips Coolify deployment helper containers (no coolify.type, coolify-helper image) (same writer; de93865)
- [x] T10 Deploy server (includes unreleased T07) and reinstall Pi agent; check live events (inline, user approved push 2026-12-07)

## Checks
- `node --test` for diagnosis logic; local run with simulated heartbeats; live check after deploy.
- TDD: off (new project, no config); ordinary functional checks.

## Progress
- 2026-12-07 noise analysis (live /api/state): most pushes were EAI_AGAIN from the VPS resolver that cleared within 30 s; the "2 consecutive evaluations" rule counted the same probe twice because evaluate() runs on every Pi heartbeat and on every tick. Random-named "disappeared" items are Coolify deployment helper containers (named by deployment uuid, coolify.managed=true, no resourceName). Deployed server predates T07.
- T01/T02/T03 written by delegated writer (da83c19, b10dc19); node --test 17/17 pass.
- T04 deployed: Coolify app `vigia` uuid rtkivwgssjwdhxzxmqsuoaup, https://vigia.becode.com.ar, repo becodeb/vigia (public, no auto-deploy).
- T05 Pi cron installed; live: 42 items discovered, external probes from VPS ok except www.ai-router (no DNS).
- T03 pending: PowerShell agent never executed (no pwsh on the Pi); needs a real Windows run. Push not tested end to end (needs a phone subscription).
- Secrets in ~/.credentials/vigia.env.
- T07 settle period: unsettled items (firstSeen < SETTLE_HOURS) are excluded from alerts and the banner, shown with a "new" tag; unsettled missing items are deleted silently; node --test 21/21 pass.
- T08/T09: node --test 27/27 pass; VIGIA_DRY=1 on the Pi reports 33 items, 14 containers, no random-id helpers, real apps (contable-mma, acero, hormigon, coolify-*) present. Not yet deployed (T10).
- T10: pushed a56090e to main, Coolify deployment smifuekximgggxoxb5tepxgi finished, Pi agent reinstalled; live /api/state: diag OK, settle field present, 0 live random-id items.
