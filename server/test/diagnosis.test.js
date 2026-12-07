import { test } from 'node:test';
import assert from 'node:assert/strict';
import { diagnose } from '../diagnosis.js';
import { evaluateNotifications } from '../notify.js';

const NOW = 1_000_000_000_000;
const MIN = 60_000;
const cfg = { piHost: 'pi.example.com' };

function item(id, kind, o = {}) {
  return { id, kind, name: id.split(':')[1], ok: true, detail: '', missing: false, missCount: 0, ...o };
}
function web(host, o = {}, ext = { ok: true, detail: 'HTTP 200' }) {
  return item(`web:${host}`, 'web', { ...o, ext: ext && { ...ext, ts: NOW - 30_000 } });
}
function mk({ piAgeMin = 0, items = [], ssh = true, dnsIp = '1.1.1.1', publicIp = '1.1.1.1', home = [] } = {}) {
  return {
    pi: piAgeMin === null ? null : { lastSeen: NOW - piAgeMin * MIN, publicIp },
    items: Object.fromEntries(items.map((i) => [i.id, i])),
    home: Object.fromEntries(home.map((h) => [h.host, h])),
    probes: { ssh: { ok: ssh, ts: NOW - 20_000 }, dns: { ip: dnsIp, ts: NOW - 20_000 } },
    events: [],
  };
}
const homeHost = (host, ageMin, o = {}) => ({ host, lastSeen: NOW - ageMin * MIN, lanPiPing: false, lanPiSsh: false, lanPiHttps: false, ...o });

test('rule 1: all ok', () => {
  const d = diagnose(mk({ items: [web('a.com'), item('container:db', 'container')] }), NOW, cfg);
  assert.equal(d.level, 'ok');
  assert.equal(d.code, 'OK');
});

test('rule 2: internal failures warn and list items', () => {
  const d = diagnose(mk({ items: [web('a.com'), item('container:db', 'container', { ok: false, detail: 'exited' })] }), NOW, cfg);
  assert.equal(d.level, 'warn');
  assert.equal(d.code, 'SERVICES_DOWN');
  assert.match(d.title, /1 service down on the Pi/);
  assert.match(d.detail, /db \(exited\)/);
});

test('rule 3: path broken, DDNS out of date', () => {
  const st = mk({
    items: [web('a.com', {}, { ok: false, detail: 'timeout' }), web('b.com', {}, { ok: false, detail: 'timeout' })],
    ssh: false,
    dnsIp: '1.1.1.1',
    publicIp: '2.2.2.2',
  });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.level, 'down');
  assert.equal(d.code, 'PATH_BROKEN');
  assert.match(d.detail, /DDNS out of date: DNS says 1\.1\.1\.1, Pi's real IP is 2\.2\.2\.2/);
});

test('rule 3: path broken, IP matches DNS -> forwarding', () => {
  const st = mk({ items: [web('a.com', {}, { ok: false, detail: 'x' })], ssh: false });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.code, 'PATH_BROKEN');
  assert.match(d.detail, /port forwarding/);
});

test('rule 3 needs SSH failing too: web all failing but ssh ok is only a warn', () => {
  const st = mk({ items: [web('a.com', {}, { ok: false, detail: 'x' })], ssh: true });
  assert.equal(diagnose(st, NOW, cfg).code, 'EXTERNAL_PARTIAL');
});

test('rule 4: some web fail from outside only', () => {
  const st = mk({ items: [web('a.com'), web('b.com', {}, { ok: false, detail: 'HTTP 502' })] });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.level, 'warn');
  assert.equal(d.code, 'EXTERNAL_PARTIAL');
  assert.match(d.detail, /b\.com fails from outside only/);
  assert.equal(d.items['web:b.com'].status, 'warn');
});

test('rule 5: Pi stale, home fresh and can reach it -> PI_NO_INTERNET', () => {
  const st = mk({ piAgeMin: 10, items: [web('a.com', {}, { ok: false, detail: 'x' })], home: [homeHost('pc', 2, { lanPiPing: true })] });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.level, 'down');
  assert.equal(d.code, 'PI_NO_INTERNET');
});

test('rule 5: Pi stale, home fresh and cannot reach it -> PI_OFF', () => {
  const st = mk({ piAgeMin: 10, items: [web('a.com', {}, { ok: false, detail: 'x' })], home: [homeHost('pc', 2)] });
  assert.equal(diagnose(st, NOW, cfg).code, 'PI_OFF');
});

test('rule 5: nobody reporting -> HOME_OFFLINE_OR_UNKNOWN with last seen', () => {
  const st = mk({ piAgeMin: 10, items: [web('a.com', {}, { ok: false, detail: 'x' })], home: [homeHost('pc', 60)] });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.code, 'HOME_OFFLINE_OR_UNKNOWN');
  assert.match(d.detail, /pc 60 min ago/);
});

test('rule 5: Pi stale but web answers outside -> AGENT_SILENT warn', () => {
  const st = mk({ piAgeMin: 10, items: [web('a.com')], home: [homeHost('pc', 2)] });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.level, 'warn');
  assert.equal(d.code, 'AGENT_SILENT');
});

test('Pi never reported and nothing known', () => {
  const st = mk({ piAgeMin: null });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.code, 'HOME_OFFLINE_OR_UNKNOWN');
  assert.match(d.detail, /never reported/);
});

test('missing items are ignored by the diagnosis', () => {
  const st = mk({ items: [web('a.com'), item('container:old', 'container', { ok: false, missing: true, missCount: 5 })] });
  const d = diagnose(st, NOW, cfg);
  assert.equal(d.code, 'OK');
  assert.equal(d.items['container:old'].status, 'missing');
});

// ---- notifications
function evalN(st, n = 1) {
  let lines = [];
  for (let i = 0; i < n; i++) lines = evaluateNotifications(st, diagnose(st, NOW, cfg), true, NOW, undefined, ALERT);
  return lines;
}
const ALERT = 5 * MIN;
// Evaluate at `now` (the fixture timestamps are relative to NOW, so shift the whole world with it).
function evalAt(st, now, { settleMs = 0 } = {}) {
  return evaluateNotifications(st, diagnose(st, now, cfg), !!st.pi && now - st.pi.lastSeen <= 3 * MIN, now, settleMs, ALERT);
}
// Heartbeat-style world: Pi and probes refreshed at `now`.
function worldAt(now, o) {
  const st = mk(o);
  st.pi.lastSeen = now;
  st.probes.ssh.ts = now;
  st.probes.dns.ts = now;
  for (const it of Object.values(st.items)) if (it.ext) it.ext.ts = now;
  return st;
}
function refresh(st, now) {
  st.pi.lastSeen = now;
  st.probes.ssh.ts = now;
  st.probes.dns.ts = now;
  for (const it of Object.values(st.items)) if (it.ext) it.ext.ts = now;
}

test('notify: a failure that clears before alertMs emits nothing at all', () => {
  const st = worldAt(NOW, { items: [item('container:db', 'container'), web('a.com')] });
  const all = [];
  all.push(...evalAt(st, NOW));
  st.items['container:db'].ok = false;
  st.items['web:a.com'].ext = { ok: false, detail: 'EAI_AGAIN', ts: NOW };
  // many evaluations (heartbeat + tick) in the first minutes
  for (let s = 0; s <= 200; s += 20) {
    refresh(st, NOW + s * 1000);
    st.items['web:a.com'].ext.ts = NOW + s * 1000;
    all.push(...evalAt(st, NOW + s * 1000));
  }
  st.items['container:db'].ok = true;
  st.items['web:a.com'].ext = { ok: true, detail: 'HTTP 200', ts: NOW + 220_000 };
  refresh(st, NOW + 220_000);
  all.push(...evalAt(st, NOW + 220_000));
  all.push(...evalAt(st, NOW + 240_000));
  assert.deepEqual(all, []);
});

test('notify: a sustained item failure alerts once, recovery notifies once', () => {
  const st = worldAt(NOW, { items: [item('container:db', 'container')] });
  evalAt(st, NOW);
  st.items['container:db'].ok = false;
  st.items['container:db'].detail = 'exited';
  const texts = [];
  for (let s = 60; s <= 600; s += 30) {
    refresh(st, NOW + s * 1000);
    texts.push(...evalAt(st, NOW + s * 1000).map((l) => l.text));
  }
  // first failing observation at +60s, so it alerts at +360s, once
  assert.deepEqual(texts, ['db is failing (exited)']);
  st.items['container:db'].ok = true;
  refresh(st, NOW + 630_000);
  assert.deepEqual(evalAt(st, NOW + 630_000), [{ level: 'ok', text: 'db recovered' }]);
  refresh(st, NOW + 660_000);
  assert.deepEqual(evalAt(st, NOW + 660_000), []);
});

test('notify: an external failure alerts after alertMs and recovers once', () => {
  const st = worldAt(NOW, { items: [web('a.com')] });
  evalAt(st, NOW);
  st.items['web:a.com'].ext = { ok: false, detail: 'ETIMEDOUT', ts: NOW };
  assert.deepEqual(evalAt(st, NOW), []);
  refresh(st, NOW + ALERT);
  st.items['web:a.com'].ext = { ok: false, detail: 'ETIMEDOUT', ts: NOW + ALERT };
  const lines = evalAt(st, NOW + ALERT);
  assert.deepEqual(lines.map((l) => l.text), ['a.com fails from outside']);
  assert.deepEqual(evalAt(st, NOW + ALERT + 1000), []);
  st.items['web:a.com'].ext = { ok: true, detail: 'HTTP 200', ts: NOW + ALERT + 60_000 };
  refresh(st, NOW + ALERT + 60_000);
  assert.deepEqual(evalAt(st, NOW + ALERT + 60_000).map((l) => l.text), ['a.com reachable from outside again']);
});

test('notify: banner-only codes (EXTERNAL_PARTIAL, SERVICES_DOWN) never produce their own line', () => {
  const st = worldAt(NOW, { items: [web('a.com'), item('container:db', 'container')] });
  evalAt(st, NOW);
  st.items['web:a.com'].ext = { ok: false, detail: 'EAI_AGAIN', ts: NOW };
  assert.equal(diagnose(st, NOW, cfg).code, 'EXTERNAL_PARTIAL');
  assert.deepEqual(evalAt(st, NOW + 10_000), []);
  st.items['container:db'].ok = false;
  assert.equal(diagnose(st, NOW, cfg).code, 'SERVICES_DOWN');
  const lines = evalAt(st, NOW + 20_000);
  assert.deepEqual(lines, []);
  // after alertMs only the per-item lines appear, no banner duplicate
  refresh(st, NOW + 10 * MIN);
  st.items['web:a.com'].ext.ts = NOW + 10 * MIN;
  const later = evalAt(st, NOW + 10 * MIN).map((l) => l.text).sort();
  assert.deepEqual(later, ['a.com fails from outside', 'db is failing']);
});

test('notify: sustained PI_OFF alerts once with no per-item lines, HOME_OFFLINE does not re-alert, recovery once', () => {
  const st = worldAt(NOW, { items: [web('a.com'), item('container:db', 'container')] });
  evalAt(st, NOW);
  // Pi goes silent; router still answers => PI_OFF
  const silent = (t, routerOk) => {
    st.pi.lastSeen = NOW;
    st.probes.ssh = { ok: false, ts: t };
    st.probes.dns = { ip: '1.1.1.1', ts: t };
    st.probes.router = { ok: routerOk, ip: '1.2.3.4', ts: t };
    st.routerEverOk = true;
    st.items['web:a.com'].ext = { ok: false, detail: 'ETIMEDOUT', ts: t };
    return evalAt(st, t);
  };
  const t0 = NOW + 10 * MIN;
  assert.equal(diagnose({ ...st, probes: { ...st.probes, ssh: { ok: false, ts: t0 }, router: { ok: true, ip: '1.2.3.4', ts: t0 } } }, t0, cfg).code, 'PI_OFF');
  assert.deepEqual(silent(t0, true), []); // outage starts, nothing yet
  assert.deepEqual(silent(t0 + 2 * MIN, true), []);
  const alert = silent(t0 + ALERT, true);
  assert.equal(alert.length, 1);
  assert.match(alert[0].text, /off, hung/);
  assert.deepEqual(silent(t0 + ALERT + MIN, true), []);
  // router goes silent too: code changes to HOME_OFFLINE, no re-alert
  assert.equal(silent(t0 + ALERT + 2 * MIN, false).length, 0);
  assert.equal(diagnose(st, t0 + ALERT + 2 * MIN, cfg).code, 'HOME_OFFLINE');
  assert.deepEqual(silent(t0 + 3 * ALERT, false), []);
  // Pi is back
  const back = t0 + 4 * ALERT;
  st.pi.lastSeen = back;
  st.probes = { ssh: { ok: true, ts: back }, dns: { ip: '1.1.1.1', ts: back }, router: { ok: true, ip: '1.2.3.4', ts: back } };
  st.items['web:a.com'].ext = { ok: true, detail: 'HTTP 200', ts: back };
  const rec = evalAt(st, back);
  assert.equal(rec.length, 1);
  assert.equal(rec[0].level, 'ok');
  assert.match(rec[0].text, /^Recovered: /);
  assert.deepEqual(evalAt(st, back + 1000), []);
});

test('notify: a short outage that clears before alertMs emits nothing', () => {
  const st = worldAt(NOW, { items: [web('a.com')] });
  evalAt(st, NOW);
  st.pi.lastSeen = NOW - 20 * MIN;
  st.probes.router = { ok: true, ip: '1.2.3.4', ts: NOW };
  st.probes.ssh = { ok: false, ts: NOW };
  assert.deepEqual(evalAt(st, NOW + MIN), []);
  refresh(st, NOW + 2 * MIN);
  assert.deepEqual(evalAt(st, NOW + 2 * MIN), []);
  assert.deepEqual(evalAt(st, NOW + 3 * MIN), []);
  assert.equal(st.notify.outage, undefined);
});

test('notify: disappeared item emits only a silent line, once', () => {
  const st = mk({ items: [item('container:x', 'container', { missing: true, missCount: 2 })] });
  evalN(st);
  assert.equal(evalN(st).filter((l) => /disappeared/.test(l.text)).length, 0);
  st.items['container:x'].missCount = 3;
  const lines = evalN(st);
  assert.equal(lines.length, 1);
  assert.match(lines[0].text, /disappeared/);
  assert.equal(lines[0].silent, true);
  assert.equal(evalN(st).length, 0);
});

test('notify: old persisted state with notify.fails loads and works', () => {
  const st = worldAt(NOW, { items: [item('container:db', 'container', { ok: false })] });
  st.notify = { fails: { 'int:container:db': 5 }, alerted: { 'int:container:db': true }, code: 'SERVICES_DOWN', level: 'warn', pend: { code: 'OK', n: 1 } };
  assert.deepEqual(evalAt(st, NOW), []); // already alerted under the old scheme
  assert.equal(st.notify.fails, undefined);
  st.items['container:db'].ok = true;
  assert.deepEqual(evalAt(st, NOW + MIN).map((l) => l.text), ['db recovered']);
});

import { mergePiHeartbeat } from '../state.js';
test('container first seen stopped is not tracked until seen running', () => {
  const st = { items: {}, events: [] };
  mergePiHeartbeat(st, { items: [{ id: 'container:db', kind: 'container', name: 'db', ok: false }] }, 1);
  assert.equal(st.items['container:db'], undefined);
  mergePiHeartbeat(st, { items: [{ id: 'container:db', kind: 'container', name: 'db', ok: true }] }, 2);
  mergePiHeartbeat(st, { items: [{ id: 'container:db', kind: 'container', name: 'db', ok: false }] }, 3);
  assert.equal(st.items['container:db'].ok, false);
});

test('ignored items are not rediscovered', () => {
  const st = { items: {}, events: [], ignored: ['web:x.example'] };
  mergePiHeartbeat(st, { items: [{ id: 'web:x.example', kind: 'web', name: 'x.example', ok: true }] }, 1);
  assert.equal(st.items['web:x.example'], undefined);
});

test('router answering while Pi is silent means the Pi is off', () => {
  const now = 10_000_000;
  const st = { pi: { lastSeen: now - 600_000 }, items: {}, home: {}, probes: { router: { ok: true, ip: '1.2.3.4', ts: now } } };
  assert.equal(diagnose(st, now).code, 'PI_OFF');
});
test('router silent means home outage only if WAN ping ever worked', () => {
  const now = 10_000_000;
  const st = { pi: { lastSeen: now - 600_000 }, items: {}, home: {}, probes: { router: { ok: false, ip: '1.2.3.4', ts: now } } };
  assert.equal(diagnose(st, now).code, 'HOME_OFFLINE_OR_UNKNOWN');
  st.routerEverOk = true;
  assert.equal(diagnose(st, now).code, 'HOME_OFFLINE');
});

test('settle: unsettled failing container keeps diag OK and emits no line; settled one does', () => {
  const settleMs = 24 * 60 * MIN;
  const c = { ...cfg, settleMs };
  const young = mk({ items: [item('container:x', 'container', { ok: false, firstSeen: NOW - MIN })] });
  const dy = diagnose(young, NOW, c);
  assert.equal(dy.code, 'OK');
  assert.equal(dy.items['container:x'].status, 'down');
  evaluateNotifications(young, dy, true, NOW, settleMs);
  assert.deepEqual(evaluateNotifications(young, dy, true, NOW + MIN, settleMs), []);
  const old = mk({ items: [item('container:x', 'container', { ok: false, firstSeen: NOW - settleMs })] });
  const dold = diagnose(old, NOW, c);
  assert.equal(dold.code, 'SERVICES_DOWN');
  evaluateNotifications(old, dold, true, NOW, settleMs);
  assert.deepEqual(evaluateNotifications(old, dold, true, NOW + MIN, settleMs, ALERT), []);
  assert.match(evaluateNotifications(old, dold, true, NOW + ALERT, settleMs, ALERT)[0].text, /x is failing/);
});

test('settle: unsettled missing item is removed silently; no firstSeen counts as settled', () => {
  const settleMs = 24 * 60 * MIN;
  const st = mk({ items: [
    item('container:new', 'container', { missing: true, missCount: 3, firstSeen: NOW - MIN }),
    item('container:legacy', 'container', { missing: true, missCount: 3 }),
  ] });
  const lines = evaluateNotifications(st, diagnose(st, NOW, { ...cfg, settleMs }), true, NOW, settleMs);
  assert.equal(st.items['container:new'], undefined);
  assert.ok(st.items['container:legacy']);
  assert.deepEqual(lines.map((l) => l.text).filter((t) => /disappeared/.test(t)), ['legacy disappeared from the Pi']);
});

test('notify: a whole outage restarts per-item timers, so a failure from before it does not alert on return', () => {
  const st = { items: { 'container:x': { id: 'container:x', kind: 'container', name: 'x', ok: false } }, notify: {} };
  const d = (level, code) => ({ level, code, title: code, detail: '', items: {} });
  assert.deepEqual(evaluateNotifications(st, d('warn', 'SERVICES_DOWN'), true, NOW, 0, ALERT), []);
  assert.deepEqual(evaluateNotifications(st, d('down', 'PI_OFF'), false, NOW + MIN, 0, ALERT), []);
  // Pi back long after the failure began: the timer starts again from now
  assert.deepEqual(evaluateNotifications(st, d('warn', 'SERVICES_DOWN'), true, NOW + 10 * MIN, 0, ALERT), []);
  assert.match(evaluateNotifications(st, d('warn', 'SERVICES_DOWN'), true, NOW + 10 * MIN + ALERT, 0, ALERT)[0].text, /x is failing/);
});
