#!/usr/bin/env node
/* Telegram swing alert for Stock Wishlist.
   Runs in the screener workflow right after scripts/screener.mjs. When screener.json holds a session that hasn't been
   alerted yet, it:
     1. updates the signal log (signals.json): every past "Buy setup" is followed with the backtest's rules
        (enter at the signal day's close; Target 1 = win, stop = loss, whichever comes first; else exit at the close
        after 20 trading days), using the daily bars in .screener-cache;
     2. logs today's new Buy setups;
     3. sends one Telegram message: market mood, the top ideas with their plan, the watchlist, and the track record.
   Needs TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID. Flags: --dry (print only, change nothing), --test (send with a TEST
   header but don't save the log), --force (alert even if this session was already alerted). */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const CACHE = path.join(ROOT, '.screener-cache');
const LOG = path.join(ROOT, 'signals.json');
const DRY = process.argv.includes('--dry'), TEST = process.argv.includes('--test'), FORCE = process.argv.includes('--force');
const HOLD_DAYS = 20, MAX_IDEAS = 3;

const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const screen = read(path.join(ROOT, 'screener.json'), null);
if (!screen || !screen.items) { console.log('No screener.json: nothing to alert'); process.exit(0); }
const log = read(LOG, { lastAlert: null, signals: [] });
if (log.lastAlert === screen.session && !FORCE && !DRY && !TEST) { console.log(`Session ${screen.session} already alerted`); process.exit(0); }

/* ---------- 1. follow open signals ---------- */
const bars = sym => (read(path.join(CACHE, sym.replace(/[^A-Za-z0-9.-]/g, '_') + '.json'), {}).bars || []); // [date, close, open, high, low, volume]
const r2 = v => Math.round(v * 100) / 100;
for (const s of log.signals) {
  if (s.status !== 'open') continue;
  const after = bars(s.t).filter(b => b[0] > s.d);
  for (let j = 0; j < after.length && j < HOLD_DAYS; j++) {
    const [d, c, , h, l] = after[j];
    if (l <= s.s) { Object.assign(s, { status: 'stop', exit: s.s, xd: d }); break; } // same-day stop and target counts as the stop (cautious, as in the backtest)
    if (h >= s.t1) { Object.assign(s, { status: 'target', exit: s.t1, xd: d }); break; }
    if (j === HOLD_DAYS - 1) Object.assign(s, { status: 'time', exit: c, xd: d });
  }
  if (s.status !== 'open') s.ret = r2((s.exit / s.e - 1) * 100);
  else if (after.length) s.now = after[after.length - 1][1];
}

/* ---------- 2. log today's buy setups ---------- */
const GR = { A: 0, B: 1, C: 2 };
const setups = screen.items.filter(i => i.act === 'Buy setup' && i.plan)
  .sort((a, b) => (GR[a.grade] ?? 3) - (GR[b.grade] ?? 3) || (b.sc ?? 0) - (a.sc ?? 0));
const openNow = new Set(log.signals.filter(s => s.status === 'open').map(s => s.t));
for (const i of setups) {
  if (openNow.has(i.t) || log.signals.some(s => s.t === i.t && s.d === i.d)) continue;
  log.signals.push({ t: i.t, d: i.d, setup: i.setup, grade: i.grade, sc: i.sc, mkt: screen.market && screen.market.k, e: i.plan.e, s: i.plan.s, t1: i.plan.t1, t2: i.plan.t2, status: 'open' });
}

/* ---------- 3. the message ---------- */
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fp = v => v == null ? '–' : Math.abs(v) >= 1000 ? v.toFixed(0) : v.toFixed(2);
const sg = v => v == null ? '–' : (v > 0 ? '+' : '') + v.toFixed(1) + '%';
const mk = screen.market || { k: null, label: 'unknown' };
const mkt = read(path.join(ROOT, 'market.json'), {});
const br = mkt.breadth || {};
const L = [];
if (TEST) L.push('🧪 <b>TEST</b> (not saved)');
L.push(`📊 <b>Swing alert</b>: US session ${esc(screen.session)}`, '');
const MOOD = { on: ['🟢', 'Normal: take the best setups.'], mixed: ['🟡', 'Be selective: at most 1–2 new trades.'], off: ['🔴', 'Defensive: at most 1 new trade, or sit out.'] }[mk.k] || ['⚪', ''];
L.push(`${MOOD[0]} <b>Market: ${esc(mk.label)}</b>`);
if (br.a50 != null) L.push(`${Math.round(br.a50 * 100)}% of stocks above their 50-day average, ${Math.round(br.a200 * 100)}% above the 200-day.`);
if (MOOD[1]) L.push(MOOD[1]);
L.push('');

const ideas = setups.slice(0, MAX_IDEAS);
if (!ideas.length) L.push('💤 <b>No buy setups today.</b> No trade is a fine trade.');
else {
  L.push(`💡 <b>Top ideas</b> (${setups.length} buy setup${setups.length > 1 ? 's' : ''} found)`);
  for (const i of ideas) {
    const p = i.plan, risk = (1 - p.s / p.e) * 100;
    L.push('', `${i.grade === 'C' ? '🟠' : '🟢'} <b>${esc(i.t)}</b> ${esc(i.n)}: ${esc(i.setup)} · grade ${esc(i.grade)}${i.grade === 'C' ? ' (riskier: against the bigger trend)' : ''}`,
      `Entry ~${fp(p.e)} · Stop ${fp(p.s)} (−${risk.toFixed(1)}%) · T1 ${fp(p.t1)} · T2 ${fp(p.t2)} · R/R ${p.rr ?? '–'}`,
      `Swing score ${i.sc ?? '–'}/100 · RS ${i.rs ?? '–'}${i.bt ? ` · Backtest ${i.bt.n} trades, ${Math.round(i.bt.w)}% won, avg ${sg(i.bt.avg)}` : ''}`);
  }
  L.push('', 'Check for earnings and news before buying.');
}

const wl = read(path.join(ROOT, 'stocks.json'), { stocks: [] }).stocks.map(s => s.symbol);
const bySym = Object.fromEntries(screen.items.map(i => [i.t, i]));
const ICON = { 'Buy setup': '🟢', 'Wait for pullback': '🟡', 'Wait for turn-up': '🟡', 'Extended, wait': '🟠', 'No setup': '🔴' };
const wlLines = wl.filter(t => bySym[t]).map(t => { const i = bySym[t]; return `${ICON[i.act] || '⚪'} ${esc(t)} ${fp(i.c)} (${sg(i.d1)}): ${esc(i.act)}${i.act === 'No setup' && i.brk ? `, needs a close above ${fp(i.brk)}` : ''}`; });
if (wlLines.length) L.push('', '👀 <b>Your watchlist</b>', ...wlLines);

const closed = log.signals.filter(s => s.status !== 'open'), open = log.signals.filter(s => s.status === 'open');
const justClosed = closed.filter(s => s.xd && s.xd > (log.lastAlert || ''));
if (justClosed.length) {
  L.push('', '🏁 <b>Closed since last alert</b>');
  for (const s of justClosed) L.push(`${s.status === 'target' ? '✅' : s.status === 'stop' ? '❌' : '⏱'} ${esc(s.t)} (${s.d}): ${s.status === 'target' ? 'hit Target 1' : s.status === 'stop' ? 'hit stop' : '20 days up'}, ${sg(s.ret)}`);
}
L.push('', `📒 <b>Track record</b>: ${open.length} idea${open.length === 1 ? '' : 's'} being followed`);
if (closed.length) {
  const w = closed.filter(s => s.ret > 0).length, avg = closed.reduce((a, s) => a + s.ret, 0) / closed.length;
  L[L.length - 1] += `, ${closed.length} closed · ${Math.round(w / closed.length * 100)}% winners · avg ${sg(avg)} per trade`;
} else L[L.length - 1] += ' · none finished yet (each ends at Target 1, the stop, or after 20 days)';
if (screen.missing && screen.missing.length) L.push(`(${screen.missing.length} of ${screen.of} stocks missing today)`);
L.push('', '<i>Maths on past prices, not financial advice.</i>');
const text = L.join('\n');

/* ---------- send, then save ---------- */
if (DRY) { console.log(text); process.exit(0); }
const TOKEN = (process.env.TELEGRAM_BOT_TOKEN || '').trim(), CHAT = (process.env.TELEGRAM_CHAT_ID || '').trim();
if (!TOKEN || !CHAT) { console.error('TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is not set'); process.exit(1); }
const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ chat_id: CHAT, text, parse_mode: 'HTML', disable_web_page_preview: true })
});
const res = await r.json().catch(() => ({}));
if (!res.ok) { console.error('Telegram error:', res.error_code, res.description); process.exit(1); }
console.log(`Sent alert for ${screen.session}: ${ideas.length} ideas, ${open.length} open signals, ${closed.length} closed`);
if (TEST) process.exit(0);
log.lastAlert = screen.session;
fs.writeFileSync(LOG, JSON.stringify(log, null, 0).replace(/\},\{"t"/g, '},\n{"t"') + '\n');
