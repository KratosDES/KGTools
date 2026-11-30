// Run: node test/panel-drag-harness.js [path-to-user.js]   (needs only Node, no dependencies)
// Extracts _positionPanel() and the drag methods from GA.ui and runs them against a fake DOM.
// Covers (GA-012): dragging the panel header moves the panel, the position is saved, the panel opens
// at the saved position later, the header stays on screen, and the close button does not start a drag.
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

const start = source.indexOf('_positionPanel(p) {');
const end = source.indexOf('// Cierra el panel explícitamente');
if (start < 0 || end < 0 || end < start) {
  check('_positionPanel() and drag methods exist', false, 'markers not found');
process.exit(1);
}
const body = source.slice(start, end).replace(/\/\/[^\n]*/g, '');
const first = body.indexOf('_positionPanel(p) {');
const methods = body.slice(first).replace(/,\s*$/, '');

function makeWorld({ saved = null, docked = false, vw = 1200, vh = 800 } = {}) {
  const storage = {};
  if (saved) storage.grepo_alerts_panel_pos = JSON.stringify(saved);
  const listeners = {};
  const panel = {
    style: {},
    getBoundingClientRect: () => ({ left: parseFloat(panel.style.left) || 14, top: parseFloat(panel.style.top) || 300 }),
  };
  const sandbox = {
    window: { innerWidth: vw, innerHeight: vh },
    document: {
      getElementById: (id) => (id === 'ga_panel' ? panel : { getBoundingClientRect: () => ({ right: 60, top: 100 }) }),
      addEventListener: (t, f) => { listeners[t] = f; },
      removeEventListener: (t) => { delete listeners[t]; },
    },
    localStorage: { getItem: (k) => (k in storage ? storage[k] : null), setItem: (k, v) => { storage[k] = v; } },
    JSON, Math, Number, parseFloat,
  };
  const ui = vm.runInNewContext('({' + methods + '})', sandbox);
  ui._fab = { classList: { contains: () => docked } };
  return { ui, panel, storage, listeners };
}
const evt = (over) => ({ button: 0, clientX: 0, clientY: 0, target: { closest: (s) => (s === '.ga_ph' ? {} : null) }, preventDefault() {}, ...over });

// 1) Opening with a saved position uses it.
{
  const w = makeWorld({ saved: { left: 400, top: 200 }, docked: true });
  w.ui._positionPanel(w.panel);
  check('opens at the saved position', w.panel.style.left === '400px' && w.panel.style.top === '200px',
    w.panel.style.left + ' / ' + w.panel.style.top);
}

// 2) Without a saved position the old placement stays (docked next to the icon row).
{
  const w = makeWorld({ docked: true });
  w.ui._positionPanel(w.panel);
  check('no saved position: docked placement unchanged', w.panel.style.left === '68px' && w.panel.style.top === '100px',
    w.panel.style.left + ' / ' + w.panel.style.top);
}

// 3) Floating fallback unchanged when there is no saved position.
{
  const w = makeWorld({ docked: false });
  w.ui._positionPanel(w.panel);
  check('no saved position: floating fallback unchanged', w.panel.style.left === '14px' && w.panel.style.bottom === '132px');
}

// 4) Dragging from the header moves the panel and saves the position.
{
  const w = makeWorld({ saved: { left: 100, top: 100 } });
  w.ui._positionPanel(w.panel);
  w.ui._onDragStart(evt({ clientX: 110, clientY: 120 }));
  check('drag registers move and mouseup listeners', !!w.listeners.mousemove && !!w.listeners.mouseup);
  w.listeners.mousemove({ clientX: 310, clientY: 220 });
  check('panel follows the pointer', w.panel.style.left === '300px' && w.panel.style.top === '200px',
    w.panel.style.left + ' / ' + w.panel.style.top);
  w.listeners.mouseup();
  check('position saved on release', w.storage.grepo_alerts_panel_pos === JSON.stringify({ left: 300, top: 200 }),
    w.storage.grepo_alerts_panel_pos);
  check('listeners removed on release', !w.listeners.mousemove && !w.listeners.mouseup);
}

// 5) The header cannot leave the screen.
{
  const w = makeWorld({ saved: { left: 100, top: 100 }, vw: 1000, vh: 700 });
  w.ui._positionPanel(w.panel);
  w.ui._onDragStart(evt({ clientX: 110, clientY: 110 }));
  w.listeners.mousemove({ clientX: 5000, clientY: -500 });
  check('clamped to the screen', w.panel.style.left === '920px' && w.panel.style.top === '0px',
    w.panel.style.left + ' / ' + w.panel.style.top);
}

// 6) Close button, non-header areas and non-primary buttons do not start a drag.
{
  const w = makeWorld({ saved: { left: 100, top: 100 } });
  w.ui._onDragStart(evt({ target: { closest: (s) => (s === '.ga_ph_btn' || s === '.ga_ph' ? {} : null) } }));
  check('close button does not drag', !w.listeners.mousemove);
  w.ui._onDragStart(evt({ target: { closest: () => null } }));
  check('content area does not drag', !w.listeners.mousemove);
  w.ui._onDragStart(evt({ button: 2 }));
  check('right click does not drag', !w.listeners.mousemove);
}

// 7) A click on the header without moving does not save anything.
{
  const w = makeWorld({ docked: true });
  w.ui._positionPanel(w.panel);
  w.ui._onDragStart(evt({ clientX: 80, clientY: 110 }));
  w.listeners.mouseup();
  check('no movement, nothing saved', w.storage.grepo_alerts_panel_pos === undefined);
}

// 8) A corrupt saved value falls back to the default placement.
{
  const w = makeWorld({ docked: false });
  w.storage.grepo_alerts_panel_pos = '{broken';
  w.ui._positionPanel(w.panel);
  check('corrupt saved value is ignored', w.panel.style.left === '14px');
}

// 9) The panel wires the drag handler.
check('panel listens for mousedown', /p\.addEventListener\('mousedown'/.test(source));

// 10) Layering (GA-013): the panel sits under game windows (ui-dialog starts at 1002) and under the
//     toolbar dropdowns (measured 4999), so it never covers the movements list or the premium window.
{
  const m = source.match(/#ga_panel \{[^}]*?z-index:\s*(\d+)/);
  const z = m ? Number(m[1]) : NaN;
  check('panel z-index is below game windows (< 1000)', Number.isFinite(z) && z < 1000, 'z-index ' + z);
}

process.exit(failed ? 1 : 0);
