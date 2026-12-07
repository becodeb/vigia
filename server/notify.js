// Decides which notification lines to emit for one evaluation. Mutates state.notify.
// A push must mean "something is really broken": problems alert only after persisting for
// alertMs of wall-clock time (evaluations run on every heartbeat and probe tick, so counting
// evaluations would not measure duration). Lines flagged `silent` go to the event log only.
import { isSettled } from './diagnosis.js';

const MISS_THRESHOLD = 3;
export const DEFAULT_ALERT_MS = 5 * 60_000;
// Warn-level banner codes already covered by the per-item checks: they never get their own line.
const ITEM_COVERED_CODES = new Set(['OK', 'SERVICES_DOWN', 'EXTERNAL_PARTIAL']);

export function evaluateNotifications(state, diag, piFresh, now, settleMs, alertMs = DEFAULT_ALERT_MS) {
  const n = (state.notify ||= {});
  n.since ||= {};
  n.alerted ||= {};
  // Left over from the old evaluation-count design
  delete n.fails;
  delete n.code;
  delete n.level;
  delete n.pend;
  const lines = [];

  // Overall outage (PI_OFF, HOME_OFFLINE, ...): one alert once it has lasted alertMs, one recovery.
  // Switching between outage codes keeps the timer and does not re-alert.
  if (!ITEM_COVERED_CODES.has(diag.code)) {
    n.outage ||= { since: now, alerted: false };
    if (!n.outage.alerted && now - n.outage.since >= alertMs) {
      n.outage.alerted = true;
      lines.push({ level: diag.level, text: `${diag.title}. ${diag.detail}` });
    }
  } else if (n.outage) {
    if (n.outage.alerted && diag.code === 'OK') lines.push({ level: 'ok', text: `Recovered: ${diag.title}` });
    else if (n.outage.alerted) lines.push({ level: 'ok', text: 'Recovered: the outage is over' });
    delete n.outage;
  }

  // Time-based per-item check: alert once the condition has held for alertMs; any good observation
  // resets the timer, and a recovery line is emitted only if an alert was actually sent.
  const check = (key, failing, failText, okText) => {
    if (failing) {
      n.since[key] ??= now;
      if (!n.alerted[key] && now - n.since[key] >= alertMs) {
        n.alerted[key] = true;
        lines.push({ level: 'warn', text: failText });
      }
    } else {
      if (n.alerted[key]) lines.push({ level: 'ok', text: okText });
      delete n.since[key];
      delete n.alerted[key];
    }
  };

  const wholeOutage = diag.level === 'down';
  // Per-item timers restart after a whole outage, so containers still booting after a Pi
  // reboot do not alert on a failure that began before the outage. Sent alerts are kept.
  if (wholeOutage) n.since = {};
  for (const it of Object.values(state.items || {})) {
    if (!isSettled(it, now, settleMs)) {
      // Temporary-looking items never alert; one that vanishes is dropped silently.
      if (it.missing && (it.missCount || 0) >= MISS_THRESHOLD) delete state.items[it.id];
      continue;
    }
    if (it.missing) {
      const key = `miss:${it.id}`;
      if ((it.missCount || 0) >= MISS_THRESHOLD && !n.alerted[key]) {
        n.alerted[key] = true;
        lines.push({ level: 'warn', text: `${it.name} disappeared from the Pi`, silent: true });
      }
      continue;
    }
    delete n.alerted[`miss:${it.id}`];
    // During a whole Pi/home/path outage the outage alert covers everything.
    if (wholeOutage) continue;
    if (piFresh) check(`int:${it.id}`, !it.ok, `${it.name} is failing${it.detail ? ` (${it.detail})` : ''}`, `${it.name} recovered`);
    const ext = diag.items?.[it.id]?.externalOk;
    if (it.kind === 'web' && (ext === true || ext === false)) {
      check(`ext:${it.id}`, ext === false, `${it.name} fails from outside`, `${it.name} reachable from outside again`);
    }
  }
  // Forget keys of items that no longer exist
  const ids = new Set(Object.keys(state.items || {}));
  for (const store of [n.since, n.alerted]) {
    for (const k of Object.keys(store)) if (!ids.has(k.slice(k.indexOf(':') + 1))) delete store[k];
  }
  return lines;
}
