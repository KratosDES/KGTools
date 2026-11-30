// Run: node test/attack-sound-harness.js [path-to-user.js]   (needs only Node, no dependencies)
// Covers: the incoming-attack alarm has its own sound (assets/alarma-ataque-entrante.mp3, embedded in the
// script as a data URL) so it differs from the countdown alarm's beeps. Checks that the embedded copy is the
// asset file, that fire() picks the right sound, that silent/disabled/mute behave, and that the attack
// alarm asks for that sound.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = process.argv[2] || path.join(__dirname, '..', 'grepo-alerts.user.js');
const source = fs.readFileSync(SRC, 'utf8');
const ASSET = path.join(__dirname, '..', 'assets', 'alarma-ataque-entrante.mp3');

let failed = false;
const check = (label, ok, detail) => {
  console.log((ok ? 'PASS ' : 'FAIL ') + label + (detail ? ' — ' + detail : ''));
  if (!ok) failed = true;
};

// 1) Embedded constant is exactly the asset file.
const m = source.match(/GA\.ATTACK_SOUND\s*=\s*'(data:audio\/mpeg;base64,[A-Za-z0-9+/=]+)'/);
check('GA.ATTACK_SOUND is an mp3 data URL', !!m);
const asset = fs.existsSync(ASSET) ? fs.readFileSync(ASSET) : null;
check('asset file exists', !!asset);
if (m && asset) {
  const embedded = Buffer.from(m[1].split(',')[1], 'base64');
  check('embedded sound is identical to the asset file', embedded.equals(asset), embedded.length + ' vs ' + asset.length + ' bytes');
}

// 2) Notifications module behaviour.
const start = source.indexOf('GA.notifications = {');
const end = source.indexOf('// MODULE: AttackAlarm');
if (start < 0 || end < 0 || end < start) { check('notifications module found', false); process.exit(1); }
const block = source.slice(start, end);
const code = block.slice(0, block.lastIndexOf('};') + 2);

function makeWorld({ sound = true, volume = 0.5 } = {}) {
  const log = { beeps: 0, toasts: 0, mute: [], plays: [], audios: [] };
  const clock = { now: 5000000 };
  class FakeAudio {
    constructor(src) { this.src = src; this.paused = true; this.currentTime = 0; this.duration = 2.16; this.volume = 1; log.audios.push(this); }
    play() { this.paused = false; log.plays.push(this.src); return Promise.resolve(); }
    pause() { this.paused = true; }
  }
  const GA = {
    ATTACK_SOUND: m ? m[1] : 'data:audio/mpeg;base64,AAAA',
    ATTACK_SOUND_REPEATS: Number((source.match(/GA\.ATTACK_SOUND_REPEATS\s*=\s*(\d+)/) || [])[1]),
    storage: { getSettings: () => ({ soundEnabled: sound, visualEnabled: true, browserEnabled: false, volume }) },
    ui: { showMuteIndicator: (v) => log.mute.push(v) },
  };
  const sandbox = { GA, Audio: FakeAudio, Date: { now: () => clock.now }, Math, log: () => {}, window: {}, document: {}, Notification: undefined };
  vm.runInNewContext(code, sandbox);
  const n = GA.notifications;
  n._unlockAudio = () => ({});
  n.sound = () => { log.beeps++; };
  n.toast = () => { log.toasts++; };
  return { n, log, clock };
}

{
  const w = makeWorld();
  w.n.fire({ label: 'x', sound: 'attack' });
  check('attack alert plays the attack sound', w.log.plays.length === 1 && w.log.plays[0] === (m && m[1]));
  check('attack alert does not play the countdown beeps', w.log.beeps === 0);
  check('attack sound uses the configured volume', w.log.audios[0] && w.log.audios[0].volume === 0.5);
  check('mute button is shown', w.log.mute.includes(true));
  check('attack sound counts as sounding', w.n.isSounding() === true);
}
{
  const w = makeWorld();
  w.n.fire({ label: 'x' });
  check('normal alert keeps the countdown beeps', w.log.beeps === 1 && w.log.plays.length === 0);
}
{
  const w = makeWorld();
  w.n.fire({ label: 'x', sound: 'attack' }, { silent: true });
  check('silent attack alert plays nothing but still shows the notice', w.log.plays.length === 0 && w.log.beeps === 0 && w.log.toasts === 1);
}
{
  const w = makeWorld({ sound: false });
  w.n.fire({ label: 'x', sound: 'attack' });
  check('sound disabled in settings: attack alert is silent', w.log.plays.length === 0 && w.log.toasts === 1);
}
{
  const w = makeWorld();
  w.n.fire({ label: 'x', sound: 'attack' });
  w.n.stopSound();
  check('mute stops the attack sound', w.log.audios[0].paused === true && w.log.audios[0].currentTime === 0);
  check('after mute it is no longer sounding', w.n.isSounding() === false);
  w.n.fire({ label: 'x', sound: 'attack' });
  check('the next attack plays again from the start', w.log.plays.length === 2 && w.log.audios.length === 1);
}

// 2b) The sound plays three times in a row (the clip lasts 2.16 s: about 6.5 s in total).
{
  const w = makeWorld();
  w.n.fire({ label: 'x', sound: 'attack' });
  const a = w.log.audios[0];
  w.clock.now += 2160;
  a.onended();
  check('after the first pass it plays a second time', w.log.plays.length === 2);
  check('the repeat starts from the beginning', a.currentTime === 0);
  check('still sounding during the second pass', w.n.isSounding() === true);
  w.clock.now += 2160;
  a.onended();
  check('after the second pass it plays a third time', w.log.plays.length === 3);
  w.clock.now += 2160;
  a.onended();
  check('after the third pass it stops repeating', w.log.plays.length === 3);
  check('no longer sounding after three passes', w.n.isSounding() === false);
}
{
  const w = makeWorld();
  w.n.fire({ label: 'x', sound: 'attack' });
  const a = w.log.audios[0];
  w.clock.now += 2160;
  w.n.stopSound();
  a.onended();
  check('mute during the loop prevents the repeat', w.log.plays.length === 1);
}
{
  const w = makeWorld();
  w.n.fire({ label: 'x', sound: 'attack' });
  w.clock.now += 2160;
  w.log.audios[0].onended();
  w.n.fire({ label: 'x', sound: 'attack' });
  check('a new attack restarts the count of passes', w.log.plays.length === 3);
  w.clock.now += 2160;
  w.log.audios[0].onended();
  w.clock.now += 2160;
  w.log.audios[0].onended();
  check('the restarted alarm also plays three passes', w.log.plays.length === 5);
}
check('repeats setting is 3', Number((source.match(/GA\.ATTACK_SOUND_REPEATS\s*=\s*(\d+)/) || [])[1]) === 3);

// 3) The attack alarm asks for that sound.
check('attack alarm raises alerts with sound: attack', /type:\s*'attack',\s*icon:\s*'⚔️',\s*sound:\s*'attack'/.test(source));

process.exit(failed ? 1 : 0);
