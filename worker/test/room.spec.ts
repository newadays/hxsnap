/**
 * Which API and which FHIRcast topic a page uses (public/room.js): the public site gives each
 * browser a reading room of its own, kept across its tabs; a page served by the API shares one.
 */
import { describe, expect, it } from 'vitest';
import '../../public/room.js';

type Storage = { getItem(k: string): string | null; setItem(k: string, v: string): void };
type Loc = { hostname: string; port: string; protocol: string; host: string };
const R = (globalThis as unknown as { HxRoom: {
	apiBase(l: Loc): string;
	topicFor(base: string, search: string, store: Storage | null, random: () => string): string;
	socketUrl(endpoint: string, base: string, l: Loc): string;
} }).HxRoom;
const loc = (hostname: string, port = '', protocol = 'https:'): Loc => ({ hostname, port, protocol, host: hostname + (port ? ':' + port : '') });
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage; };

describe('the reading room', () => {
	it('finds the API: the public Worker from Pages, the local API from the static server, else this origin', () => {
		expect(R.apiBase(loc('hxsnap.pages.dev'))).toBe('https://hxsnap-api.workhelio.workers.dev');
		expect(R.apiBase(loc('abc123.hxsnap.pages.dev'))).toBe('https://hxsnap-api.workhelio.workers.dev');
		expect(R.apiBase(loc('localhost', '8788', 'http:'))).toBe('http://localhost:8787');
		expect(R.apiBase(loc('localhost', '8789', 'http:'))).toBe('');
		expect(R.apiBase(loc('ehr.example.test'))).toBe('');
		expect(R.apiBase(loc('evil-hxsnap.pages.dev'))).toBe('');
	});

	it('shares one topic where the API serves the page, and gives a public browser its own, kept', () => {
		expect(R.topicFor('', '', store(), () => 'x')).toBe('hxsnap-reading-room');
		const s = store();
		const first = R.topicFor('https://api', '', s, () => 'abcdefgh12');
		expect(first).toBe('room-abcdefgh12');
		expect(R.topicFor('https://api', '', s, () => 'zzzzzzzz99')).toBe(first);
		expect(R.topicFor('https://api', '', store(), () => 'zzzzzzzz99')).toBe('room-zzzzzzzz99');
	});

	it('takes ?topic= when it is a valid topic, and works with storage blocked', () => {
		expect(R.topicFor('https://api', '?topic=demo-room', store(), () => 'x')).toBe('demo-room');
		expect(R.topicFor('', '?topic=bad topic!', store(), () => 'x')).toBe('hxsnap-reading-room');
		const blocked = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } } as unknown as Storage;
		expect(R.topicFor('https://api', '', blocked, () => 'abcdefgh12')).toBe('room-abcdefgh12');
	});

	it("uses the API hub's own endpoint, and reaches the EHR's hub through this page's origin", () => {
		expect(R.socketUrl('wss://api.test/api/hub/ws/room-a/1', 'https://api.test', loc('hxsnap.pages.dev'))).toBe('wss://api.test/api/hub/ws/room-a/1');
		expect(R.socketUrl('ws://127.0.0.1:8792/api/hub/ws/1', '', loc('ehr.example.test'))).toBe('wss://ehr.example.test/api/hub/ws/1');
	});
});
