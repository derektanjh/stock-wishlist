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
const HOLD_DAYS = 20;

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
const fp = v => v == null ? '–' : Math.abs(v) >= 1000 ? v.toFixed(0) : Math.abs(v) < 1 ? v.toFixed(3) : v.toFixed(2);
const sg = v => v == null ? '–' : (v > 0 ? '+' : '') + v.toFixed(1) + '%';
const mk = screen.market || { k: null, label: 'unknown' };
const mkt = read(path.join(ROOT, 'market.json'), {});
const br = mkt.breadth || {};
const L = [];
if (TEST) L.push('🧪 <b>TEST</b> (not saved)');
L.push(`📊 <b>Today</b>: after the US close of ${esc(screen.session)}`, '');
const MOOD = { on: ['🟢 Market is healthy: a good time for swing trades (up to 3).', 3], mixed: ['🟡 Market is mixed: be picky, at most 2 new trades.', 2], off: ['🔴 Market is weak: buy at most 1 stock today, or wait.', 1] };
const mood = MOOD[mk.k] || MOOD.mixed;
L.push(`<b>${mood[0]}</b>`);

// the same picks as the portal's Today card (pickIdeas in index.html): grade A/B, stop within 8%, no poor backtest
const hold = read(path.join(ROOT, 'holdings.json'), null);
const owned = new Set(((hold && hold.items) || []).map(x => x.sym.split('.').pop()));
const ideas = setups.filter(i => (i.grade === 'A' || i.grade === 'B') && (1 - i.plan.s / i.plan.e) <= 0.08 && !(i.bt && i.bt.n >= 5 && i.bt.w < 40) && !owned.has(i.t))
  .sort((a, b) => (b.sc ?? 0) - (a.sc ?? 0)).slice(0, mood[1]);
L.push('', '🟢 <b>BUY</b>');
if (!ideas.length) L.push('Nothing worth buying today. Waiting is a position too.');
for (const i of ideas) {
  const p = i.plan;
  L.push(`<b>${esc(i.t)}</b> ${esc(i.n)}`,
    `Buy around $${fp(p.e)}`,
    `Take profit $${fp(p.t1)} (+${((p.t1 / p.e - 1) * 100).toFixed(0)}%)`,
    `Cut loss $${fp(p.s)} (−${((1 - p.s / p.e) * 100).toFixed(0)}%)`,
    `<i>${esc(i.setup)}${i.bt ? `. Worked ${Math.round(i.bt.w)}% of ${i.bt.n} times before` : ''}. Check earnings &amp; news first.</i>`, '');
}
if (ideas.length) L.pop();

if (hold && hold.items && hold.items.length) {
  const nm = x => /^BMS\./.test(x.sym) ? x.name : x.sym.split('.').pop();
  const pl = x => x.pl == null ? '' : ` (${x.pl >= 0 ? '+' : ''}${x.pl.toFixed(Math.abs(x.pl) < 1 ? 1 : 0)}%)`;
  const cur = x => x.ccy === 'MYR' ? 'RM' : '$';
  const g = c => hold.items.filter(x => x.call === c);
  const sell = g('SELL'), tp = g('TAKE PROFIT'), wa = g('WATCH'), ho = g('HOLD');
  if (sell.length) L.push('', '🔴 <b>SELL</b>', ...sell.map(x => `<b>${esc(nm(x))}</b>${pl(x)}: ${esc(x.why)}`));
  if (tp.length) L.push('', '💰 <b>TAKE PROFIT</b>', ...tp.map(x => `<b>${esc(nm(x))}</b>${pl(x)}: ${esc(x.why)}`));
  if (wa.length) L.push('', '🟡 <b>WATCH</b> (sell if it closes below)', wa.map(x => `${esc(nm(x))}${pl(x)} ${x.level != null ? cur(x) + fp(x.level) : ''}`).join(' · '));
  if (ho.length) L.push('', '⚪ <b>HOLD</b>', ho.map(x => `${esc(nm(x))}${pl(x)}`).join(' · '));
  const age = (Date.now() - Date.parse(hold.updated)) / 3600000;
  if (age > 36) L.push(`<i>(Your stocks were last synced ${Math.round(age / 24)} days ago.)</i>`);
}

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
