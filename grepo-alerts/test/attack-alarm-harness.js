// Run: node test/attack-alarm-harness.js [path-to-user.js]   (needs only Node, no dependencies)
// Extracts GA.attackAlarm and runs it against fakes. Covers (GA-005): the alarm rings when the toolbar's
// incoming-attack counter goes up (the same signal GRCRT and DIO-Tools use), stops when it reaches zero,
// respects its setting, and our own server poll runs only when GRCRT is not present.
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

const start = source.indexOf('GA.attackAlarm = {');
const end = source.indexOf('// MODULE: Telemetry');
if (start < 0 || end < 0 || end < start) {
  check('GA.attackAlarm exists before the Telemetry module', false, 'markers not found');
  process.exit(1);
}
// Cut at the closing "};" of the module, before the Telemetry banner comment.
const block = source.slice(start, end);
const code = block.slice(0, block.lastIndexOf('};') + 2);

function makeWorld({ enabled = true, grcrt = false, indicator = null } = {}) {
  const calls = { fire: [], opts: [], stop: 0, ajax: [] };
  const clock = { now: 1000000, sounding: false };
  const win = { gpAjax: { ajaxGet: (...a) => calls.ajax.push(a) } };
  if (grcrt === 'object') win.RepConv = {};
  const els = {};
  if (grcrt === 'menu') els['grcrt_mnu'] = {};
  const doc = {
    getElementById: (id) => els[id] || null,
    querySelector: (sel) => (sel === 'div.activity.attack_indicator' ? indicator : null),
  };
  const GA = {
    storage: { getSettings: () => ({ attackAlarmEnabled: enabled }) },
    notifications: {
      fire: (a, o) => { calls.fire.push(a); calls.opts.push(o || {}); },
      stopSound: () => { calls.stop++; },
      isSounding: () => clock.sounding,
    },
    game: { _uw: () => win },
  };
  const sandbox = { GA, document: doc, parseInt, Number, Date: { now: () => clock.now }, log: () => {}, setInterval: () => 1, clearInterval: () => {} };
  vm.runInNewContext(code, sandbox);
  return { alarm: GA.attackAlarm, calls, GA, clock };
}
const indicator = (active, text) => ({
  classList: { contains: (c) => c === 'active' && active },
  querySelector: (s) => (s === '.count' ? { textContent: text } : null),
});

// readCount
check('reads the counter when the indicator is active', makeWorld({ indicator: indicator(true, '3') }).alarm.readCount() === 3);
check('inactive indicator counts as zero', makeWorld({ indicator: indicator(false, '3') }).alarm.readCount() === 0);
check('missing indicator counts as zero', makeWorld({ indicator: null }).alarm.readCount() === 0);
check('unreadable counter counts as zero', makeWorld({ indicator: indicator(true, '') }).alarm.readCount() === 0);

// onCount
{
  const w = makeWorld();
  w.alarm.onCount(1);
  check('first attack rings the alarm', w.calls.fire.length === 1);
  const a = w.calls.fire[0] || {};
  check('alert is an attack with its own title and the count', a.type === 'attack' && /entrante/i.test(a.title || '') && /1/.test(a.label || ''),
    JSON.stringify({ type: a.type, title: a.title, label: a.label }));
  w.alarm.onCount(1);
  check('same count does not ring again', w.calls.fire.length === 1);
  w.alarm.onCount(2);
  check('a second attack rings again', w.calls.fire.length === 2);
  w.alarm.onCount(1);
  check('a falling count does not ring', w.calls.fire.length === 2);
  w.alarm.onCount(0);
  check('zero stops the ringing alarm', w.calls.stop === 1);
  w.alarm.onCount(0);
  check('zero again does not stop twice', w.calls.stop === 1);
  w.alarm.onCount(1);
  check('a new attack after zero rings again', w.calls.fire.length === 3);
}
{
  const w = makeWorld({ enabled: false });
  w.alarm.onCount(2);
  check('disabled in settings: no alarm', w.calls.fire.length === 0);
}
{
  const w = makeWorld();
  w.alarm.onCount(0);
  check('zero with nothing ringing does not touch other alarms', w.calls.stop === 0);
}

// Own server poll: only without GRCRT
{
  const w = makeWorld();
  w.alarm._poll();
  const c = w.calls.ajax[0] || [];
  check('polls notify/fetch when GRCRT is absent', w.calls.ajax.length === 1 && c[0] === 'notify' && c[1] === 'fetch',
    JSON.stringify(c.slice(0, 2)));
}
{
  const w = makeWorld({ grcrt: 'object' });
  w.alarm._poll();
  check('no own poll when GRCRT object is present', w.calls.ajax.length === 0);
}
{
  const w = makeWorld({ grcrt: 'menu' });
  w.alarm._poll();
  check('no own poll when the GRCRT menu is in the page', w.calls.ajax.length === 0);
}
{
  const w = makeWorld({ enabled: false });
  w.alarm._poll();
  check('no own poll when the alarm is disabled', w.calls.ajax.length === 0);
}

// No overlapping sounds: attacks inside the same 5 seconds ring once; the rest only update the notice.
{
  const w = makeWorld();
  w.alarm.onCount(1);
  w.clock.now += 2000;
  w.alarm.onCount(2);
  check('first attack rings with sound', w.calls.opts[0].silent !== true);
  check('attack 2 s later still shows its notice', w.calls.fire.length === 2 && /2/.test(w.calls.fire[1].label));
  check('attack 2 s later is silent (no overlap)', w.calls.opts[1].silent === true);
  w.clock.now += 6000;
  w.alarm.onCount(3);
  check('attack 8 s after the first rings again', w.calls.opts[2].silent !== true);
}
{
  const w = makeWorld();
  w.alarm.onCount(1);
  w.clock.now += 5500;
  w.clock.sounding = true;
  w.alarm.onCount(2);
  check('silent while the previous alarm is still playing', w.calls.opts[1].silent === true);
}
{
  const w = makeWorld();
  w.alarm.onCount(1);
  w.alarm.onCount(0);
  w.clock.now += 1000;
  w.alarm.onCount(1);
  check('after the alarm was stopped, a new attack within 5 s still rings', w.calls.opts[1].silent !== true);
}
check('notifications expose isSounding', /isSounding\(\)\s*\{/.test(source));
check('fire supports a silent option', /opts\.silent|\{\s*silent/.test(source));

// Wiring
check('toast uses the alert title when there is one', /alert\.title\s*\|\|\s*'Movimiento completado'/.test(source));
check('setting defaults to on', /attackAlarmEnabled:\s*true/.test(source));
check('setting has a toggle in Config', /key:\s*'attackAlarmEnabled'/.test(source));
check('init starts the alarm', /GA\.attackAlarm\.start\(\)/.test(source));

process.exit(failed ? 1 : 0);
