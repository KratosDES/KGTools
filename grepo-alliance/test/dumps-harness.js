// Run: node test/dumps-harness.js   (needs only Node, no dependencies)
// Extracts the GAL.dumps module (the only place that requests /data/*.txt) and checks the one-hour limit
// required by the game rules, with fake fetch, localStorage, Cache API and clock.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = process.argv[2] || path.join(__dirname, '..', 'grepo-alliance.user.js');
const source = fs.readFileSync(SRC, 'utf8');
const HOUR = 3600000;

let failed = false;
const check = (label, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (detail ? ' — ' + detail : ''));
  if (!ok) failed = true;
};

const start = source.indexOf('// ═══ MODULE: DUMPS');
const end = source.indexOf('// ═══ MODULE: CAPTURE');
if (start < 0 || end < 0) {
  check('dumps module exists', false);
  process.exit(1);
}

// A "browser" survives page reloads: localStorage and the Cache API are shared by every page() call.
function browser() {
  const env = { now: 10 * HOUR, requests: [], fail: false, store: {}, cache: {} };
  env.page = (world = 'es1') => {
    const GAL = {};
    vm.runInNewContext(source.slice(start, end), {
      GAL,
      Date: { now: () => env.now },
      location: { hostname: world + '.grepolis.com', origin: 'https://' + world + '.grepolis.com' },
      localStorage: {
        getItem: (k) => (k in env.store ? env.store[k] : null),
        setItem: (k, v) => { env.store[k] = String(v); },
      },
      caches: {
        open: async () => ({
          match: async (url) => (url in env.cache ? { json: async () => JSON.parse(env.cache[url]) } : undefined),
          put: async (url, response) => { env.cache[url] = response.body; },
        }),
      },
      Response: function Response(body) { this.body = body; },
      fetch: async (url) => {
        env.requests.push(url);
        const ok = !env.fail;
        return { ok, status: ok ? 200 : 500, text: async () => url.split('/').pop() + '@' + env.now };
      },
    });
    return GAL.dumps;
  };
  return env;
}

(async () => {
  const env = browser();
  let dumps = env.page();

  const first = await dumps.get();
  check('first call downloads both files once', env.requests.length === 2 && first.downloaded === true
    && first.data.players === 'players.txt@' + env.now && first.data.alliances === 'alliances.txt@' + env.now);
  const firstAt = env.now;

  env.now += HOUR - 1;
  const cached = await dumps.get();
  check('under one hour: no request, cached data with its timestamp', env.requests.length === 2
    && cached.downloaded === false && cached.data.at === firstAt && cached.nextAt === firstAt + HOUR);

  dumps = env.page();
  const reloaded = await dumps.get();
  check('a page reload does not bypass the limit', env.requests.length === 2 && reloaded.data.at === firstAt);

  env.now = firstAt + HOUR;
  const second = await dumps.get();
  check('at one hour it downloads again', env.requests.length === 4 && second.downloaded === true && second.data.at === env.now);

  env.now += HOUR;
  await Promise.all([dumps.get(), dumps.get()]);
  check('simultaneous calls share one download', env.requests.length === 6, String(env.requests.length));

  await env.page('es2').get();
  check('each world has its own limit', env.requests.length === 8);

  const lastGood = env.now;
  env.now += HOUR;
  env.fail = true;
  const broken = await dumps.get();
  check('a failed download keeps the cache and reports the error', broken.downloaded === false
    && broken.data.at === lastGood && /HTTP 500/.test(broken.error));
  env.fail = false;
  env.now += 60000;
  const afterFail = await env.page().get();
  check('a failed request also counts for the limit', env.requests.length === 10 && afterFail.downloaded === false);

  const upgraded = browser();
  const seeded = await upgraded.page().get(upgraded.now - 60000);
  check('a download made by the previous version counts too', upgraded.requests.length === 0
    && seeded.data === null && seeded.nextAt === upgraded.now - 60000 + HOUR);

  check('no other code requests the world data', (source.match(/fetch\(/g) || []).length
    === (source.slice(start, end).match(/fetch\(/g) || []).length);

  // Panel wiring: what the user sees when the data comes from the cache.
  const from = source.indexOf('    _when(at) {');
  const to = source.indexOf('    // Copia al portapapeles.');
  const applied = [];
  const GAL = {
    state: { allianceIds: [1], directory: null },
    storage: { save() {} },
    core: { applyDirectory: (state, ids, p, a, at) => { applied.push(at); state.directory = { at, ids: ids.slice() }; return 3; } },
  };
  vm.runInNewContext('GAL.panel = {' + source.slice(from, to) + '};', { GAL, Date });
  const answer = (res) => { GAL.dumps = { get: async () => res }; return GAL.panel._fetchDirectory(); };
  const data = { at: 5 * HOUR, players: '', alliances: '' };

  let text = await answer({ data: null, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('panel: without cache it says when it can download', /No hay datos en caché\. Próxima descarga posible: /.test(text) && !applied.length, text);
  text = await answer({ data, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('panel: cached data is announced with its date', text.includes('en caché del ' + new Date(data.at).toLocaleString()) && applied.length === 1, text);
  text = await answer({ data: { ...data, at: 4 * HOUR }, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('panel: an older cache never replaces a newer saved list', applied.length === 1 && text.includes('lista guardada del'), text);
  GAL.state.allianceIds = [1, 2];
  await answer({ data, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('panel: a new alliance is filled from the cache', applied.length === 2);

  // "Agregar" by name goes through the same limited source.
  const click = source.slice(source.indexOf('    _onClick(e) {'), source.indexOf('    _addAlliance(id) {'));
  const added = [];
  vm.runInNewContext('Object.assign(GAL.panel, {' + click + '});', { GAL });
  GAL.core.findAlliance = (txt, q) => ({ match: q === 'Uno' ? { id: 7 } : null, matches: [] });
  Object.assign(GAL.panel, {
    _panel: { querySelector: () => ({ value: GAL.typed }) },
    _addAlliance: (id) => added.push(id),
    render() {},
  });
  const add = async (name, res) => {
    GAL.typed = name;
    GAL.dumps = { get: async () => res };
    GAL.panel._onClick({ target: { getAttribute: () => 'addalliance' } });
    await new Promise((r) => setImmediate(r));
    return GAL.panel._note;
  };
  await add('Uno', { data, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('by name: found in the cache', added.join() === '7');
  text = await add('Dos', { data, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('by name: not found says the data is cached and since when', text.includes('datos en caché del ' + new Date(data.at).toLocaleString()), text);
  text = await add('Uno', { data: null, downloaded: false, nextAt: 6 * HOUR, error: '' });
  check('by name: without cache nothing is added', added.length === 1 && /Próxima descarga posible/.test(text), text);

  if (failed) process.exitCode = 1;
  else console.log('ALL PASS');
})();
