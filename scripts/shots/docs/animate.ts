// ffmpeg front for the animated docs images (demo.webp, the two gifs): Playwright records a webm of the
// driven UI, and this turns it into the committed format. ffmpeg itself is not an npm dependency; when it
// is missing the animation specs skip with a message instead of failing.
// Not part of `npm run e2e`. No network, no API.
import { execFileSync, spawnSync } from 'node:child_process';

export const ffmpeg = (): string | null => (spawnSync('ffmpeg', ['-version'], { stdio: 'pipe' }).status === 0 ? 'ffmpeg' : null);

// webm -> animated webp (looping, like docs/screenshots/demo.webp) or paletted gif (the committed gifs run at 8
// and 5 fps). `src` may be an image-sequence pattern (f-%03d.png): then `fps` is also the input frame rate.
// `from` drops the first seconds of a recorded video: the demo webp opens on the settled workspace, never on
// the boot state the recording started in (the seek is an output option, so it is frame-accurate).
export function animate(src: string, out: string, fps: number, from = 0) {
  const gif = out.endsWith('.gif');
  execFileSync('ffmpeg', ['-y', ...(src.includes('%') ? ['-framerate', String(fps)] : []), '-i', src, ...(from ? ['-ss', String(from)] : []), '-vf', gif ? `fps=${fps},split[a][b];[a]palettegen[p];[b][p]paletteuse` : `fps=${fps}`, ...(gif ? [] : ['-loop', '0', '-c:v', 'libwebp', '-q:v', '70']), '-an', out], { stdio: 'pipe' });
}
