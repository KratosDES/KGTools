// Run: node test/panel-focus-harness.js [path-to-user.js]   (needs only Node, no dependencies)
// Covers (GA-013, follow-up): the panel behaves like a game window. By default it sits under game windows
// (z-index 900). Clicking it raises it above them; clicking a game window (jQuery UI .ui-dialog, which the
// game raises on its own, from 1002 up) puts it back underneath. It never goes above the toolbar
// dropdowns (measured 4999).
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

const start = source.indexOf('_raisePanel() {');
const end = source.indexOf('// Cierra el panel explícitamente');
if (start < 0 || end < 0 || end < start) {
  check('_raisePanel() exists before closePanel()', false, 'markers not found');
  process.exit(1);
}
const methods = source.slice(start, end).replace(/\/\/[^\n]*/g, '').replace(/,\s*$/, '');

function makeWorld(windowZs) {
  const panel = { style: { zIndex: '' } };
  const dialogs = windowZs.map((z) => ({ style: { zIndex: String(z) } }));
  const sandbox = {
    document: {
      getElementById: (id) => (id === 'ga_panel' ? panel : null),
      querySelectorAll: (sel) => (sel === '.ui-dialog' ? dialogs : []),
    },
    Math, Number, parseInt,
  };
  const ui = vm.runInNewContext('({' + methods + '})', sandbox);
  return { ui, panel };
}
const click = (inside) => ({ target: { closest: (sel) => (inside.includes(sel) ? {} : null) } });

{
  const w = makeWorld([1002, 1039, 1020]);
  w.ui._raisePanel();
  check('raise goes just above the highest game window', w.panel.style.zIndex === '1040', w.panel.style.zIndex);
}
{
  const w = makeWorld([]);
  w.ui._raisePanel();
  check('raise with no game windows still goes above the resting layer', Number(w.panel.style.zIndex) > 900, w.panel.style.zIndex);
}
{
  const w = makeWorld([6000]);
  w.ui._raisePanel();
  check('raise never reaches the toolbar dropdowns (4999)', Number(w.panel.style.zIndex) < 4999, w.panel.style.zIndex);
}
{
  const w = makeWorld([1039]);
  w.ui._raisePanel();
  w.ui._lowerPanel();
  check('lower returns to the stylesheet layer (900)', w.panel.style.zIndex === '');
}
{
  const w = makeWorld([1039]);
  w.ui._onDocMouseDown(click(['#ga_panel']));
  check('clicking the panel raises it', w.panel.style.zIndex === '1040', w.panel.style.zIndex);
  w.ui._onDocMouseDown(click(['.ui-dialog']));
  check('clicking a game window puts the panel back underneath', w.panel.style.zIndex === '');
  w.ui._onDocMouseDown(click(['#ga_panel']));
  w.ui._onDocMouseDown(click([]));
  check('clicking the map or anything else changes nothing', w.panel.style.zIndex === '1040', w.panel.style.zIndex);
}
{
  const w = makeWorld([1039]);
  w.ui._onDocMouseDown({ target: null });
  w.ui._onDocMouseDown({ target: {} });
  check('events without a usable target are ignored', w.panel.style.zIndex === '');
}
{
  const w = makeWorld([1039]);
  w.ui._onDocMouseDown(click(['#ga_panel', '.ui-dialog']));
  check('a click that is inside the panel counts as the panel', w.panel.style.zIndex === '1040');
}

check('listens for mousedown on the page in the capture phase',
  /document\.addEventListener\('mousedown',\s*\(?e\)?\s*=>\s*this\._onDocMouseDown\(e\),\s*true\)/.test(source));
check('resting layer is still 900', /#ga_panel \{[^}]*?z-index:\s*900/.test(source));

process.exit(failed ? 1 : 0);
