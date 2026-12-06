// Run: node test/hero-arrival-harness.js [path-to-user.js]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourcePath = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const source = fs.readFileSync(sourcePath || path.join(__dirname, '../grepo-alerts.user.js'), 'utf8');
const townSelector = '.hero_in_town > .pb_on_the_way_town.single-progressbar';
const overviewSelector = '.hero_slot > .locations > .on_the_way_town > .single-progressbar';
const now = 1780000000000;
let time = now;
const pending = new Map();
const stored = new Map();
const rows = [];
let next = 0;
let onMutation;
const doc = {
  body: {},
  querySelectorAll(selector) {
    return rows.filter(row => selector.split(',').some(s => s.trim() === row.selector));
  },
  createElement: () => ({ setAttribute() {}, classList: { add() {}, remove() {} } }),
};
const window = { Game: { townId: 42, world_id: 'test', player_id: 1 } };
vm.runInNewContext(source, {
  window, document: doc, console, location: { hostname: 'test.grepolis.com' },
  MutationObserver: class {
    constructor(callback) { onMutation = callback; }
    observe(target) { assert.equal(target, doc.body); }
  },
  localStorage: { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value) },
  Date: class extends Date { static now() { return time; } },
  setTimeout(fn, wait) { const id = ++next; pending.set(id, { fn, wait }); return id; },
  clearTimeout(id) { pending.delete(id); },
});
pending.clear(); // Bootstrap waits for the game; only timers armed by the test should run.
const ga = window.GrepoAlerts;
const fired = [];
ga.notifications.fire = alert => fired.push(alert);
ga.ui._bellTip = () => {};
ga.telemetry.count = () => assert.fail('Hero registration must not change telemetry');
const click = bell => bell.onclick({ stopPropagation() {}, preventDefault() {} });

function rowFor(selector, classes, text) {
  const countdown = { textContent: text, getAttribute: () => null };
  const row = {
    nodeType: 1, selector, classList: classes, bells: [],
    matches: sel => sel.split(',').some(s => s.trim() === selector),
    querySelector(sel) {
      if (sel === ':scope > .caption > .curr') return countdown;
      if (sel === ':scope > .ga_bell_hero') return this.bells[0];
      return null;
    },
    appendChild(bell) { this.bells.push(bell); },
  };
  rows.push(row);
  return row;
}

if (!process.argv.includes('--movement-only')) {
  const town = rowFor(townSelector, ['pb_on_the_way_town', 'single-progressbar', 'assigning'], '00:00:12');
  ga.ui._scanHeroBells?.();
  ga.ui._scanHeroBells?.();
  assert.equal(town.bells.length, 1, 'Town travel offers one registration bell');
  click(town.bells[0]);
  time += 500;
  click(town.bells[0]);
  const alerts = ga.storage.getAlerts();
  assert.equal(alerts.length, 1, 'Repeated clicks do not duplicate an arrival');
  assert.equal(alerts[0].type, 'hero');
  assert.equal(alerts[0].tsMs, now + 12000);
  assert.equal(fired.length, 0);
  const timers = [...pending.values()];
  assert.equal(timers.filter(timer => timer.wait === 12000).length, 1, 'Hero rings at ETA, not early');
  timers.find(timer => timer.wait === 12000).fn();
  assert.equal(fired.length, 1);
  assert.equal(ga.storage.getAlerts()[0].status, 'notified');

  ga.ui._startHeroObserver();
  const overview = rowFor(overviewSelector, ['pb_on_the_way_town_atalanta', 'single-progressbar', 'double_border'], '02:51:42');
  const unrelated = rowFor(overviewSelector, ['single-progressbar'], '02:51:42');
  onMutation([{ addedNodes: [overview] }]);
  assert.equal(overview.bells.length, 1, 'Overview travel offers registration');
  assert.equal(unrelated.bells.length, 0);
  click(overview.bells[0]);
  assert.equal(ga.storage.getAlerts()[1].tsMs, time + 10302000);
}

pending.clear();
ga.tracker.track({ id: 'mov_test', type: 'support', tsMs: time + 12000, status: 'pending' });
assert.equal([...pending.values()][0].wait, 9000, 'Movement still honors the default three-second lead');
console.log('PASS: movement lead time');
if (!process.argv.includes('--movement-only')) console.log('PASS: hero arrival registration and one-shot scheduling in both views');
