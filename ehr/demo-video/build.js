// Turns frames/ + timeline.json into hxsnap-demo.mp4: each frame lasts until the next one, divided
// by the speed in force (fast-forwarded waits), then ffmpeg makes a constant 30 fps H.264 file.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const dir = path.join(__dirname, '..', '.cache', 'demo-video');
const { frames, marks } = JSON.parse(fs.readFileSync(path.join(dir, 'timeline.json')));
const end = marks[marks.length - 1].t;

// output seconds for the real interval [a, b]
function scaled(a, b) {
	let out = 0;
	for (let i = 0; i < marks.length - 1; i++) {
		const s = Math.max(a, marks[i].t), e = Math.min(b, marks[i + 1].t);
		if (e > s) out += (e - s) / marks[i].speed;
	}
	return out;
}
const start = marks[0].t;
const kept = frames.filter((f) => f.t >= start - 0.2 && f.t <= end);
let list = 'ffconcat version 1.0\n', total = 0;
kept.forEach((f, i) => {
	const next = i + 1 < kept.length ? kept[i + 1].t : end;
	const d = Math.max(scaled(Math.max(f.t, start), next), 0.001);
	total += d;
	list += `file 'frames/${f.file}'\nduration ${d.toFixed(4)}\n`;
});
list += `file 'frames/${kept[kept.length - 1].file}'\n`;
fs.writeFileSync(path.join(dir, 'frames.ffconcat'), list);
console.log(`${kept.length} frames, ${total.toFixed(1)} s of video`);
const out = path.join(dir, 'hxsnap-demo.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', path.join(dir, 'frames.ffconcat'),
	'-vf', `fps=30,scale=1920:1080:flags=lanczos,format=yuv420p,fade=t=in:st=0:d=0.6,fade=t=out:st=${(total - 0.9).toFixed(2)}:d=0.9`,
	'-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-movflags', '+faststart', out], { stdio: 'inherit' });
console.log('wrote', out, (fs.statSync(out).size / 1e6).toFixed(1), 'MB');
