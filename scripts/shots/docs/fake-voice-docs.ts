// Stand-in for voice/server.py for the docs voice shots (the command setting of voice.json: ["node", "scripts/shots/docs/fake-voice-docs.ts"]).
// Same frame protocol as e2e/fake-voice.ts (a 4-byte big-endian length, then the frame; one JSON line out), but
// the transcript is the docs scene - a plain spoken sentence, nothing script-like - and the answer comes only
// after 2.5 s, so the 'transcribing' strip of docs/screenshots/voice/03-transcribing.png is a real, filmable
// state. No audio, no model, no API.
const TRANSCRIPT = 'The login test went flaky again: it fails every third CI run. Please put two agents on it.';
let buf = Buffer.alloc(0);
process.stdin.on('data', (d) => {
  buf = Buffer.concat([buf, d]);
  while (buf.length >= 4 && buf.length >= 4 + buf.readUInt32BE(0)) {
    const n = buf.readUInt32BE(0);
    buf = buf.subarray(4 + n);
    setTimeout(() => process.stdout.write(JSON.stringify({ text: TRANSCRIPT }) + '\n'), 2500);
  }
});
