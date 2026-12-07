import net from 'node:net';
import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';

async function probeWebOnce(host) {
  try {
    const res = await fetch(`https://${host}/`, {
      signal: AbortSignal.timeout(10000),
      redirect: 'manual',
      headers: { 'user-agent': 'vigia-probe/1' },
    });
    res.body?.cancel().catch(() => {});
    return { ok: res.status < 500, detail: `HTTP ${res.status}`, thrown: false };
  } catch (e) {
    return { ok: false, detail: e?.cause?.code || e?.name || 'error', thrown: true };
  }
}

// A thrown network error (DNS blip, reset) is retried once after a short pause; an HTTP response never is.
export async function probeWeb(host, retryDelayMs = 2000) {
  let r = await probeWebOnce(host);
  if (r.thrown) {
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    r = await probeWebOnce(host);
  }
  return { ok: r.ok, detail: r.detail };
}

export function probeTcp(host, port, timeoutMs = 5000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (ok, detail) => {
      s.destroy();
      resolve({ ok, detail });
    };
    s.setTimeout(timeoutMs, () => done(false, 'timeout'));
    s.once('connect', () => done(true, 'connected'));
    s.once('error', (e) => done(false, e.code || 'error'));
  });
}

export async function probeDns(host) {
  try {
    const ips = await dns.resolve4(host);
    return { ok: ips.length > 0, ip: ips[0] || null };
  } catch {
    return { ok: false, ip: null };
  }
}

// ICMP ping via busybox (unprivileged ICMP sockets work in Docker). Used on the home router's public IP.
export function probePing(ip) {
  return new Promise((resolve) => {
    if (!ip) return resolve({ ok: false, detail: 'no IP known' });
    execFile('ping', ['-c', '3', '-W', '2', ip], { timeout: 10000 }, (err, stdout) => {
      const m = /(\d+) (?:packets )?received/.exec(stdout || '');
      const got = m ? Number(m[1]) : 0;
      resolve({ ok: got > 0, detail: got > 0 ? `${got}/3 replies` : 'no reply' });
    });
  });
}

// Freshest known public IP of the home connection: Pi report, home PCs (seen by the server), DNS.
export function homeIp(state) {
  const cands = [];
  if (state.pi?.publicIp) cands.push([state.pi.lastSeen, state.pi.publicIp]);
  for (const h of Object.values(state.home || {})) if (h.ip) cands.push([h.lastSeen, h.ip]);
  cands.sort((a, b) => b[0] - a[0]);
  return cands[0]?.[1] || state.probes?.dns?.ip || null;
}

export async function runProbes(state, cfg, now = Date.now()) {
  const webs = Object.values(state.items).filter((i) => i.kind === 'web' && !i.missing);
  const routerIp = homeIp(state);
  const [ssh, dnsRes, router, ...webRes] = await Promise.all([
    probeTcp(cfg.piHost, cfg.piSshPort),
    probeDns(cfg.piHost),
    probePing(routerIp),
    ...webs.map((w) => probeWeb(w.id.replace(/^web:/, ''))),
  ]);
  state.probes = { ssh: { ...ssh, ts: now }, dns: { ...dnsRes, ts: now }, router: { ...router, ip: routerIp, ts: now } };
  // Only trust "router silent" as an outage signal once WAN ping has been seen working.
  if (router.ok) state.routerEverOk = true;
  webs.forEach((w, i) => (w.ext = { ...webRes[i], ts: now }));
}
