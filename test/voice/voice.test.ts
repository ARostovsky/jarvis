import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, spawn } from 'node:child_process';
import { join } from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { voicePython, createSidecar, createRecorder, createMuter, withDebugDump } from '../../src/voice/voice.ts';
import { readVoiceConfig } from '../../src/voice/voice-config.ts';
import { writeVoiceConfig } from '../../e2e/runners-config-file.ts';

const stub = join(import.meta.dirname, '..', '..', 'e2e', 'fake-voice.ts');
const mk = (idleMs = 60_000) => createSidecar(process.execPath, [stub], idleMs);
const pcm = (n: number) => Buffer.alloc(n);
const capture = join(import.meta.dirname, '..', '..', 'e2e', 'fake-capture.ts');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('transcribes, spawns lazily and reuses the process', async () => {
  const s = mk();
  assert.equal(s.pid(), undefined);
  assert.equal(await s.transcribe(pcm(100)), 'hello from voice');
  const pid = s.pid();
  assert.ok(pid);
  assert.equal(await s.transcribe(pcm(8)), 'hello from voice');
  assert.equal(s.pid(), pid);
  s.close();
});

test('jobs queue one at a time, in order', async () => {
  const s = mk();
  const r = await Promise.all([s.transcribe(pcm(10)), s.transcribe(pcm(6)), s.transcribe(pcm(12))]);
  assert.deepEqual(r, ['hello from voice', '', 'hello from voice']);
  s.close();
});

test('sidecar error line rejects with its message', async () => {
  const s = mk();
  await assert.rejects(s.transcribe(pcm(4)), /stub error/);
  assert.equal(await s.transcribe(pcm(10)), 'hello from voice');
  s.close();
});

test('a crash fails one job, the next restarts the process', async () => {
  const s = mk();
  await s.transcribe(pcm(10));
  const pid = s.pid();
  await assert.rejects(s.transcribe(pcm(2)), /crashed/);
  assert.equal(await s.transcribe(pcm(10)), 'hello from voice');
  assert.notEqual(s.pid(), pid);
  s.close();
});

test('a hung job times out, kills the process and the next job restarts it', async () => {
  const s = createSidecar(process.execPath, [stub], 60_000, 300);
  await s.transcribe(pcm(10));
  const pid = s.pid()!;
  await assert.rejects(s.transcribe(pcm(14)), /timed out/);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(alive(pid), false);
  assert.equal(await s.transcribe(pcm(10)), 'hello from voice');
  assert.notEqual(s.pid(), pid);
  s.close();
});

test('a job queued right behind a hung one is not hit by the killed child', async () => {
  const s = createSidecar(process.execPath, [stub], 60_000, 300);
  const hung = assert.rejects(s.transcribe(pcm(14)), /timed out/);
  const next = s.transcribe(pcm(10)); // queued at once, no wait
  await hung;
  assert.equal(await next, 'hello from voice');
  assert.equal(await s.transcribe(pcm(12)), 'hello from voice');
  s.close();
});

test('a job right after the idle kill gets a fresh process', async () => {
  const s = mk(50);
  await s.transcribe(pcm(10));
  await new Promise((r) => setTimeout(r, 53)); // about when the idle timer fires
  for (let i = 0; i < 5; i++) assert.equal(await s.transcribe(pcm(10)), 'hello from voice');
  assert.ok(s.pid());
  s.close();
});

test('the idle timeout kills the process', async () => {
  const s = mk(100);
  await s.transcribe(pcm(10));
  const pid = s.pid()!;
  await new Promise((r) => setTimeout(r, 600));
  assert.equal(alive(pid), false);
  assert.equal(await s.transcribe(pcm(10)), 'hello from voice');
  s.close();
});

test('JARVIS_VOICE unset: voice is off and the /api/voice routes are 404', async () => {
  const port = 7900 + (process.pid % 90);
  const code = `
    const r = await fetch('http://127.0.0.1:${port}/api/workspaces').then((r) => r.json());
    const p = await fetch('http://127.0.0.1:${port}/api/voice/start', { method: 'POST', headers: { origin: 'http://127.0.0.1:${port}', 'content-type': 'application/json' }, body: '{}' });
    console.log(JSON.stringify({ voice: r.voice, status: p.status }));
    process.exit(0);`;
  const data = mkdtempSync(join(tmpdir(), 'jarvis-voice-'));
  // the stubs are in place but the flag is unset: they must not switch voice on by themselves
  writeVoiceConfig(data, { command: [process.execPath, stub], captureCommand: [process.execPath, capture], muteCommand: [process.execPath, join(import.meta.dirname, '..', '..', 'e2e', 'fake-mute.ts'), join(data, 'sink')], muteOutput: false });
  // own config home too: the real connections.json can refuse the example squad's models and kill the server
  const env = { ...process.env, PORT: String(port), XDG_DATA_HOME: data, XDG_CONFIG_HOME: join(data, 'config'), JARVIS_STATUS_URL: 'http://127.0.0.1:1/' };
  const srv = spawn(process.execPath, [join(import.meta.dirname, '..', '..', 'src', 'server', 'server.ts')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let err = '';
  srv.stderr!.on('data', (d) => { err += d; });
  try {
    await new Promise((ok, no) => {
      srv.stdout.on('data', (d) => /jarvis UI/.test(String(d)) && ok(0));
      srv.once('exit', () => no(new Error(`the server exited before it listened: ${err.trim().split('\n').slice(-3).join(' | ')}`)));
    });
    const out = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' }).stdout;
    assert.deepEqual(JSON.parse(out), { voice: false, status: 404 });
  } finally { srv.kill(); }
});

test('voice.json: created from the example, defaults resolved, a must-have fault is fatal, optional faults warn', () => {
  const data = join(mkdtempSync(join(tmpdir(), 'jarvis-voice-cfg-')), 'jarvis');
  const first = readVoiceConfig(data);
  assert.ok(first.created, 'the missing file is created from the example');
  assert.equal(first.fatal.length, 0);
  const c = first.config!;
  assert.equal(c.mode, 'gpu');
  assert.deepEqual(c.captureCommand, ['pw-record', '--raw', '--rate', '16000', '--channels', '1', '--format', 's16', '-']);
  assert.deepEqual(c.muteCommand, ['wpctl']);
  assert.equal(c.autosend, true);
  assert.equal(c.muteOutput, true);
  assert.equal(c.idleS, 600);
  assert.equal(c.timeoutS, 120);
  assert.equal(c.maxS, 60);
  assert.equal(c.leaseS, 4);
  assert.deepEqual(c.command, []);
  writeFileSync(join(data, 'voice.json'), '{}');
  const missing = readVoiceConfig(data);
  assert.deepEqual(missing.fatal.map((m) => /version/.test(m)), [true], 'version is a must-have');
  writeFileSync(join(data, 'voice.json'), 'not json');
  const bad = readVoiceConfig(data);
  assert.equal(bad.config, undefined);
  assert.match(bad.fatal[0], /is not valid JSON/);
  rmSync(data, { recursive: true, force: true });
});

test('debug dump writes last.wav (16 kHz mono s16) and last.txt, overwriting', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'jv-dump-')), 'sub');
  let n = 0;
  const t = withDebugDump(async () => `text ${++n}`, dir);
  assert.equal(await t(Buffer.alloc(6, 1)), 'text 1');
  assert.equal(await t(Buffer.alloc(4, 2)), 'text 2');
  const w = readFileSync(join(dir, 'last.wav'));
  assert.equal(w.length, 48);
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(w.readUInt32LE(4), 40);
  assert.equal(w.readUInt16LE(22), 1);
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.readUInt16LE(34), 16);
  assert.equal(w.readUInt32LE(40), 4);
  assert.deepEqual([...w.subarray(44)], [2, 2, 2, 2]);
  assert.equal(readFileSync(join(dir, 'last.txt'), 'utf8'), 'text 2');
});

test('debug dump failure does not fail the transcription', async () => {
  const dir = join(mkdtempSync(join(tmpdir(), 'jv-dump-')), 'f');
  writeFileSync(dir, 'x'); // a file where the directory should go
  assert.equal(await withDebugDump(async () => 'ok', dir)(Buffer.alloc(2)), 'ok');
  assert.ok(!existsSync(join(dir, 'last.wav')));
});

const rec = (mode = 'tone', o = {}) => {
  const pidfile = join(mkdtempSync(join(tmpdir(), 'jv-cap-')), 'pid');
  const r = createRecorder([process.execPath, capture, mode, pidfile], o);
  return { r, pid: () => Number(readFileSync(pidfile, 'utf8')) };
};

test('recorder: start, stop returns whole s16 samples, the child is gone', async () => {
  const { r, pid } = rec();
  const id = await r.start();
  await sleep(350);
  const l = r.level(id);
  assert.equal(l.recording, true);
  assert.ok(Math.abs(l.level - Math.min(1, (8000 / 32768) * 4)) < 0.01, `level ${l.level}`);
  const p = pid();
  const pcm = await r.stop(id);
  assert.ok(pcm.length >= 3200 * 3 && pcm.length % 2 === 0, `${pcm.length} bytes`);
  assert.equal(pcm.readInt16LE(0), 8000);
  assert.equal(alive(p), false);
  assert.deepEqual(r.level(id), { recording: false, level: 0 });
  await assert.rejects(r.stop(id), /not recording/);
});

test('recorder: odd-sized chunks give an even PCM and a level on whole samples', async () => {
  const { r } = rec('odd');
  const id = await r.start();
  await sleep(450);
  const l = r.level(id);
  assert.ok(Math.abs(l.level - Math.min(1, (8000 / 32768) * 4)) < 0.01, `level ${l.level}`); // a misaligned read would give noise
  const pcm = await r.stop(id);
  assert.ok(pcm.length > 0 && pcm.length % 2 === 0, `${pcm.length} bytes`);
});

test('recorder: a second start is 409, cancel discards and frees the recorder', async () => {
  const { r, pid } = rec();
  const id = await r.start();
  await assert.rejects(r.start(), (e: any) => e.status === 409);
  const p = pid();
  r.cancel(id);
  await sleep(100);
  assert.equal(alive(p), false);
  await assert.rejects(r.stop(id), /not recording/);
  r.cancel(id); // nothing left: a no-op
  r.cancel(await r.start()); // free again
});

test('recorder: another client\'s id cannot stop, cancel or poll the recording', async () => {
  const { r, pid } = rec('tone', { leaseMs: 300 });
  const id = await r.start();
  await assert.rejects(r.stop('stale'), (e: any) => e.status === 409);
  assert.throws(() => r.cancel('stale'), (e: any) => e.status === 409);
  assert.deepEqual(r.level('stale'), { recording: false, level: 0 });
  assert.equal(alive(pid()), true);
  await sleep(500); // the stale polls did not renew the lease
  assert.equal(r.level(id).recording, false);
});

test('recorder: the cap stops the child but keeps the samples for stop', async () => {
  const { r, pid } = rec('tone', { maxMs: 400 });
  const id = await r.start();
  await sleep(700);
  assert.equal(alive(pid()), false);
  const pcm = await r.stop(id);
  assert.ok(pcm.length >= 3200 * 3 && pcm.length <= 3200 * 7, `${pcm.length} bytes`);
});

test('recorder: stop racing the cap neither throws nor hangs nor loses the samples', async () => {
  for (const wait of [330, 380, 395, 400, 405, 420, 470]) {
    const { r } = rec('tone', { maxMs: 400 });
    const t0 = Date.now();
    const id = await r.start();
    await sleep(Math.max(0, wait - (Date.now() - t0)));
    const pcm = await r.stop(id);
    assert.ok(pcm.length >= 3200 && pcm.length % 2 === 0, `${wait}: ${pcm.length} bytes`);
  }
});

test('recorder: without level polls the lease kills the child and frees the recorder', async () => {
  const { r, pid } = rec('tone', { leaseMs: 300 });
  const id = await r.start();
  const p = pid();
  for (let i = 0; i < 5; i++) { await sleep(150); assert.equal(r.level(id).recording, true); } // polling keeps it alive past the lease
  await sleep(600);
  assert.equal(alive(p), false);
  assert.equal(r.level(id).recording, false);
  r.cancel(await r.start());
});

test('recorder: a missing command, an early exit and silence reject start with a clear message', async () => {
  await assert.rejects(createRecorder(['/nonexistent/pw-record']).start(), (e: any) => /pw-record not found/.test(e.message) && e.status === 500);
  await assert.rejects(rec('exit').r.start(), (e: any) => /exited with code 1 before any audio: stub: no PipeWire daemon/.test(e.message) && e.status === 500);
  await assert.rejects(rec('silent', { startMs: 300 }).r.start(), /sent no audio/);
  const { r } = rec();
  r.cancel(await r.start()); // none of the failures left the recorder busy
});

test('debug dump: private modes, and a symlink at last.wav is replaced, not written through', async () => {
  const { symlinkSync, statSync } = await import('node:fs');
  const dir = join(mkdtempSync(join(tmpdir(), 'jv-dump-')), 'd');
  const target = join(mkdtempSync(join(tmpdir(), 'jv-victim-')), 'victim');
  writeFileSync(target, 'keep');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(dir, { mode: 0o700 });
  symlinkSync(target, join(dir, 'last.wav'));
  await withDebugDump(async () => 'hi', dir)(Buffer.alloc(2));
  assert.equal(readFileSync(target, 'utf8'), 'keep');
  assert.equal(readFileSync(join(dir, 'last.wav')).length, 46);
  assert.equal(statSync(join(dir, 'last.wav')).mode & 0o777, 0o600);
  assert.equal(statSync(join(dir, 'last.txt')).mode & 0o777, 0o600);
  const fresh = join(mkdtempSync(join(tmpdir(), 'jv-dump-')), 'new');
  await withDebugDump(async () => 'x', fresh)(Buffer.alloc(2));
  assert.equal(statSync(fresh).mode & 0o777, 0o700);
});

// Output mute: the stub keeps the sink state in a file and logs every set-mute.
const mutedRec = (mode = 'tone', premuted = false, o: { leaseMs?: number } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'jv-mute-'));
  const file = join(dir, 'sink'), marker = join(dir, 'voice-muted'), pidfile = join(dir, 'pid');
  if (premuted) writeFileSync(file, '1');
  const mk = () => createMuter([process.execPath, join(import.meta.dirname, '..', '..', 'e2e', 'fake-mute.ts'), file], marker);
  const muter = mk();
  const r = createRecorder([process.execPath, capture, mode, pidfile], { muter, ...o });
  return { r, muter, mk, marker, kill: () => process.kill(Number(readFileSync(pidfile, 'utf8')), 'SIGKILL'), fail: (on: boolean) => on ? writeFileSync(`${file}.fail`, '') : rmSync(`${file}.fail`), muted: () => existsSync(file) && readFileSync(file, 'utf8') === '1', log: () => existsSync(`${file}.log`) ? readFileSync(`${file}.log`, 'utf8').trim().split('\n') : [] };
};

test('mute: the output is muted while recording and restored by stop', async () => {
  const { r, muted, log } = mutedRec();
  const id = await r.start();
  assert.equal(muted(), true);
  await r.stop(id);
  assert.equal(muted(), false);
  assert.deepEqual(log(), ['1', '0']);
});

test('mute: cancel (tap and Esc end here) restores', async () => {
  const { r, muted } = mutedRec();
  r.cancel(await r.start());
  await sleep(100);
  assert.equal(muted(), false);
});

test('mute: a failed start restores', async () => {
  const { r, muted, log } = mutedRec('exit');
  await assert.rejects(r.start(), /exited/);
  assert.equal(muted(), false);
  assert.deepEqual(log(), ['1', '0']);
});

test('mute: a sink the user muted stays muted', async () => {
  const { r, muted, log } = mutedRec('tone', true);
  await r.stop(await r.start());
  assert.equal(muted(), true);
  assert.deepEqual(log(), []);
});

test('mute: restore is idempotent and a missing command never throws', () => {
  const m = createMuter(['/nonexistent/wpctl']);
  m.engage(); m.restore(); m.restore();
});

test('mute: two back-to-back recordings each mute and restore', async () => {
  const { r, muted, log, marker } = mutedRec();
  for (let i = 0; i < 3; i++) {
    const id = await r.start();
    assert.equal(muted(), true);
    await r.stop(id);
    assert.equal(muted(), false);
  }
  assert.deepEqual(log(), ['1', '0', '1', '0', '1', '0']);
  assert.equal(existsSync(marker), false);
});

test('mute: a start while the previous child is still closing stays muted until the last one ends', async () => {
  const { r, muted, log } = mutedRec();
  r.cancel(await r.start()); // SIGKILL sent, close not yet seen
  const id = await r.start();
  await sleep(150); // the first child has closed by now
  assert.equal(muted(), true);
  await r.stop(id);
  assert.equal(muted(), false);
  assert.deepEqual(log(), ['1', '0']);
});

test('mute: the capture child dying mid-recording restores', async () => {
  const { r, kill, muted } = mutedRec();
  const id = await r.start();
  kill();
  await sleep(200);
  assert.equal(muted(), false);
  await r.stop(id); // the dead take still stops cleanly, no second restore
});

test('mute: a vanished client (lease expiry) restores', async () => {
  const { r, muted } = mutedRec('tone', false, { leaseMs: 300 });
  await r.start();
  assert.equal(muted(), true);
  await sleep(700);
  assert.equal(muted(), false);
});

test('mute: a failed unmute stays pending and the next recording does not mistake it for the user', async () => {
  const { r, muted, fail } = mutedRec();
  fail(true);
  await r.stop(await r.start());
  assert.equal(muted(), true); // wpctl failed
  fail(false);
  await r.stop(await r.start());
  assert.equal(muted(), false);
});

test('mute: a failed unmute is retried on its own', async () => {
  const { r, muted, fail } = mutedRec();
  fail(true);
  await r.stop(await r.start());
  assert.equal(muted(), true);
  fail(false);
  for (let i = 0; i < 30 && muted(); i++) await sleep(100);
  assert.equal(muted(), false);
});

const deadPid = () => { const r = spawnSync(process.execPath, ['-e', '']); return String(r.pid); }; // a pid that existed a moment ago

test('mute: a marker of a running Jarvis, or of a sink that is no longer muted, is not acted on', () => {
  const { mk, marker, muted } = mutedRec();
  const start = readFileSync(`/proc/${process.pid}/stat`, 'utf8'); // alive: this process, with its start time
  writeFileSync(marker, JSON.stringify({ sink: '@DEFAULT_AUDIO_SINK@', holders: [{ id: 'x', pid: process.pid, start: start.slice(start.lastIndexOf(')') + 2).split(' ')[19] }] }));
  writeFileSync(join(marker, '..', 'sink'), '1');
  mk().recover();
  assert.equal(muted(), true);
  assert.equal(existsSync(marker), true);
  writeFileSync(marker, deadPid());
  writeFileSync(join(marker, '..', 'sink'), '0'); // the user unmuted it
  mk().recover();
  assert.equal(muted(), false);
  assert.equal(existsSync(marker), false);
  assert.equal(existsSync(join(marker, '..', 'sink.log')), false); // no set-mute call
});

test('mute: a marker left by a dead Jarvis is undone at startup', () => {
  const { mk, marker, muted } = mutedRec();
  writeFileSync(marker, deadPid());
  writeFileSync(join(marker, '..', 'sink'), '1');
  assert.equal(muted(), true);
  mk().recover();
  assert.equal(muted(), false);
  assert.equal(existsSync(marker), false);
});

test('mute: restoreAll (exit and signal hooks) unmutes whatever is active', async () => {
  const { r, muter, muted } = mutedRec();
  const id = await r.start();
  muter.restoreAll();
  assert.equal(muted(), false);
  await r.stop(id);
});

test('mute: SIGTERM unmutes before the process dies', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jv-mute-'));
  const file = join(dir, 'sink');
  const src = `import { createMuter } from ${JSON.stringify(join(import.meta.dirname, '..', '..', 'src', 'voice', 'voice.ts'))};
createMuter([process.execPath, ${JSON.stringify(join(import.meta.dirname, '..', '..', 'e2e', 'fake-mute.ts'))}, ${JSON.stringify(file)}], ${JSON.stringify(join(dir, 'm'))}).engage(); console.log('ready'); setInterval(() => {}, 1e6);`;
  const script = join(dir, 'child.ts'); writeFileSync(script, src);
  const c = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok) => c.stdout.once('data', ok));
  assert.equal(readFileSync(file, 'utf8'), '1');
  c.kill('SIGTERM');
  await new Promise((ok) => c.once('close', ok));
  assert.equal(c.signalCode, 'SIGTERM'); // the default action still ends the process
  assert.equal(readFileSync(file, 'utf8'), '0');
});

test('voicePython: the config value, checkout venv, shared venv of an installed copy, python3', () => {
  const top = mkdtempSync(join(tmpdir(), 'voice-python-'));
  const touch = (...p: string[]) => { mkdirSync(join(top, ...p.slice(0, -1)), { recursive: true }); writeFileSync(join(top, ...p), ''); };
  const app = join(top, 'prefix', '1.0.0');
  const own = join(app, 'voice', '.venv', 'bin', 'python'), shared = join(top, 'prefix', 'voice-venv', 'bin', 'python');
  assert.equal(voicePython(app), 'python3');
  touch('prefix', 'voice-venv', 'bin', 'python');
  assert.equal(voicePython(app), 'python3', 'a shared venv beside a checkout is ignored: no .installed marker');
  touch('prefix', '1.0.0', '.installed');
  assert.equal(voicePython(app), shared);
  touch('prefix', '1.0.0', 'voice', '.venv', 'bin', 'python');
  assert.equal(voicePython(app), own, 'the app own venv beats the shared one');
  assert.equal(voicePython(app, '/x/python'), '/x/python', 'the config value wins');
  rmSync(top, { recursive: true, force: true });
});
