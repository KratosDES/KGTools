// Run: node test/bell-tip-harness.js [path-to-user.js]   (needs only Node, no dependencies)
// Covers (GA-001): the bell's notice ("✓ Ya registrado", "✓ en X min", errors) is drawn on the page body,
// positioned from the bell's rectangle, so the game's dropdown lists (which clip their content) cannot hide it.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = process.argv[2] || path.join(__dirname, '..', 'grepo-alerts.user.js');
const source = fs.readFileSync(SRC, 'utf8');

let failed = false;
const check = (label, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (detail ? ' — ' + detail : ''));
  if (!ok) failed = true;
};

const start = source.indexOf('_bellTip(bell, msg, type) {');
const end = source.indexOf('// ─── MutationObserver');
if (start < 0 || end < 0 || end < start) { check('_bellTip found', false); process.exit(1); }
const methods = source.slice(start, end).replace(/,\s*$/, '');

function makeWorld(rect, vw = 1200) {
  const bodyKids = [];
  const timers = [];
  const mk = () => {
    const el = {
      style: {}, className: '', textContent: '', removed: false,
      classList: { _c: new Set(), add(c) { this._c.add(c); }, contains(c) { return this._c.has(c); } },
      remove() { this.removed = true; const i = bodyKids.indexOf(this); if (i >= 0) bodyKids.splice(i, 1); },
    };
    return el;
  };
  const bellKids = [];
  const bell = { getBoundingClientRect: () => rect, appendChild: (c) => bellKids.push(c), querySelector: () => null };
  const doc = {
    createElement: mk,
    body: { appendChild: (c) => bodyKids.push(c) },
    querySelectorAll: (sel) => (sel === '.ga_bell_tip' ? bodyKids.filter((k) => k.className.split(' ').includes('ga_bell_tip')) : []),
  };
  const sandbox = { document: doc, window: { innerWidth: vw }, setTimeout: (f, ms) => timers.push({ f, ms }), Math };
  const ui = vm.runInNewContext('({' + methods + '})', sandbox);
  return { ui, bell, bodyKids, bellKids, timers };
}

{
  const w = makeWorld({ left: 500, top: 300, width: 20, height: 20, right: 520, bottom: 320 });
  w.ui._bellTip(w.bell, '✓ Ya registrado', 'info');
  const tip = w.bodyKids[0];
  check('tip is drawn on the page body', w.bodyKids.length === 1 && !!tip);
  check('tip is not inside the bell (the game list would clip it)', w.bellKids.length === 0);
  check('tip text is the message', tip && tip.textContent === '✓ Ya registrado');
  check('tip is centered on the bell', tip && tip.style.left === '510px', tip && tip.style.left);
  check('tip sits above the bell', tip && tip.style.top === '300px', tip && tip.style.top);
  check('info style class', tip && tip.classList.contains('ga_tip_info'));
  check('tip disappears after 2.6 s', w.timers.length === 1 && w.timers[0].ms === 2600);
  w.timers[0].f();
  check('tip is removed when the timer fires', w.bodyKids.length === 0);
}
{
  const w = makeWorld({ left: 500, top: 300, width: 20, height: 20, right: 520, bottom: 320 });
  w.ui._bellTip(w.bell, 'a', 'ok');
  w.ui._bellTip(w.bell, 'b', 'error');
  check('a new notice replaces the previous one', w.bodyKids.length === 1 && w.bodyKids[0].textContent === 'b');
  check('error style class', w.bodyKids[0].classList.contains('ga_tip_error'));
}
{
  const w = makeWorld({ left: 500, top: 10, width: 20, height: 20, right: 520, bottom: 30 });
  w.ui._bellTip(w.bell, 'x', 'ok');
  const tip = w.bodyKids[0];
  check('near the top of the screen the notice goes below the bell', tip.style.top === '30px' && tip.classList.contains('ga_tip_below'),
    tip.style.top);
}
{
  const w = makeWorld({ left: 2, top: 300, width: 20, height: 20, right: 22, bottom: 320 }, 1000);
  w.ui._bellTip(w.bell, 'x', 'ok');
  check('notice never leaves the screen on the left', parseFloat(w.bodyKids[0].style.left) >= 80, w.bodyKids[0].style.left);
}
check('tip CSS is fixed-position', /\.ga_bell_tip\s*\{[^}]*position:\s*fixed/.test(source));
check('tip CSS has info, error and below variants', /\.ga_tip_info/.test(source) && /\.ga_tip_error/.test(source) && /\.ga_tip_below/.test(source));

process.exit(failed ? 1 : 0);
