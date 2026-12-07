/**
 * nanasphere: got から undici の fetch に替えた HTTP クライアント（src/utils/http-client.ts・agent.ts）のテスト。
 * got の時代と変わったところ（プライベート IP を接続の前に拒否する、本文を読む前に断る）と、
 * got と同じに保ったところ（リダイレクトの上限・タイムアウトの文言・展開・ステータスの例外）を確かめる。
 */

import { createServer, Agent as HttpAgent, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import dns, { type LookupAddress } from 'node:dns';
import { gzipSync } from 'node:zlib';
import * as iconv from 'iconv-lite';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { summaly } from '@/index.js';
import { destroyDefaultAgents, guardedLookup, isPublicAddress } from '@/utils/agent.js';
import { DEFAULT_BOT_UA, HedgeAbortedError, getResponse, head, scpaping, setAgent } from '@/utils/got.js';
import { categorizeError } from '@/utils/parse-failure-log.js';
import { StatusError } from '@/utils/status-error.js';

type Handler = (req: IncomingMessage, res: ServerResponse) => void;

const servers: Server[] = [];
const timers: ReturnType<typeof setInterval>[] = [];

async function serve(handler: Handler): Promise<{ base: string; port: number; hits: () => number }> {
	let hits = 0;
	const server = createServer((req, res) => {
		hits++;
		handler(req, res);
	});
	servers.push(server);
	await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
	const port = (server.address() as AddressInfo).port;
	return { base: `http://127.0.0.1:${port}`, port, hits: () => hits };
}

const HTML = '<!doctype html><html><head><title>fetch test</title></head><body>ok</body></html>';

function html(res: ServerResponse, body = HTML) {
	res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(body) });
	res.end(body);
}

function categorize(e: unknown) {
	const err = e as Error;
	return categorizeError(err.message, err.name, err instanceof StatusError ? err.statusCode : undefined);
}

beforeEach(() => {
	process.env.SUMMALY_ALLOW_PRIVATE_IP = 'true';
});

afterEach(async () => {
	setAgent({});
	vi.restoreAllMocks();
	for (const t of timers.splice(0)) clearInterval(t);
	for (const s of servers.splice(0)) {
		s.closeAllConnections();
		await new Promise<void>(resolve => s.close(() => resolve()));
	}
	process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
});

afterAll(() => {
	destroyDefaultAgents();
});

describe('isPublicAddress', () => {
	test.each([
		['8.8.8.8', true],
		['2001:4860:4860::8888', true],
		['127.0.0.1', false],
		['10.1.2.3', false],
		['172.16.0.1', false],
		['192.168.1.1', false],
		['169.254.169.254', false],
		['100.64.0.1', false],
		['0.0.0.0', false],
		['::1', false],
		['::', false],
		['fd00::1', false],
		['fe80::1', false],
		['::ffff:127.0.0.1', false],
		['::ffff:8.8.8.8', true],
		['not an ip', false],
	])('%s → %s', (address, expected) => {
		expect(isPublicAddress(address)).toBe(expected);
	});
});

describe('guardedLookup（DNS の解決後にプライベート IP を除く）', () => {
	function mockLookup(addresses: LookupAddress[]) {
		vi.spyOn(dns, 'lookup').mockImplementation(((_host: string, _opts: unknown, cb: (err: null, a: LookupAddress[]) => void) => {
			cb(null, addresses);
		}) as unknown as typeof dns.lookup);
	}

	test('公開とプライベートが混ざっていれば公開の IP だけを返す', async () => {
		process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
		mockLookup([{ address: '10.0.0.1', family: 4 }, { address: '93.184.215.14', family: 4 }]);
		const all = await new Promise<LookupAddress[]>((resolve, reject) => {
			guardedLookup('mixed.example', { all: true }, (err, a) => (err ? reject(err) : resolve(a as LookupAddress[])));
		});
		expect(all).toEqual([{ address: '93.184.215.14', family: 4 }]);
		const one = await new Promise<string>((resolve, reject) => {
			guardedLookup('mixed.example', {}, (err, a) => (err ? reject(err) : resolve(a as string)));
		});
		expect(one).toBe('93.184.215.14');
	});

	test('プライベートしかなければ Private IP rejected で失敗する', async () => {
		process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
		mockLookup([{ address: '169.254.169.254', family: 4 }]);
		const err = await new Promise<unknown>((resolve) => {
			guardedLookup('metadata.example', { all: true }, err => resolve(err));
		});
		expect(err).toBeInstanceOf(StatusError);
		expect((err as StatusError).message).toContain('Private IP rejected 169.254.169.254');
	});

	test('SUMMALY_ALLOW_PRIVATE_IP=true なら除かない', async () => {
		mockLookup([{ address: '10.0.0.1', family: 4 }]);
		const all = await new Promise<LookupAddress[]>((resolve, reject) => {
			guardedLookup('private.example', { all: true }, (err, a) => (err ? reject(err) : resolve(a as LookupAddress[])));
		});
		expect(all).toEqual([{ address: '10.0.0.1', family: 4 }]);
	});
});

describe('プライベート IP には接続しない', () => {
	test('localhost は要求がサーバーに届く前に拒否される（HEAD の解決も含めて 1 回も届かない）', async () => {
		const srv = await serve((_req, res) => html(res));
		process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
		const err = await summaly(`http://localhost:${srv.port}/`).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(StatusError);
		expect((err as StatusError).statusCode).toBe(400);
		expect((err as StatusError).message).toContain('Private IP rejected');
		expect(categorize(err)).toBe('ssrf_blocked');
		expect(srv.hits()).toBe(0);
	});

	test('IP リテラルの URL も拒否される', async () => {
		const srv = await serve((_req, res) => html(res));
		process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
		const err = await getResponse({ url: `${srv.base}/`, method: 'GET', headers: {} }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(StatusError);
		expect((err as StatusError).message).toContain('Private IP rejected 127.0.0.1');
		expect(srv.hits()).toBe(0);
	});

	test('リダイレクト先も、そのホップの接続の前に拒否される', async () => {
		const target = await serve((_req, res) => html(res));
		const first = await serve((_req, res) => {
			// 1 ホップ目は通し、2 ホップ目（別のオリジン）からガードを効かせる
			process.env.SUMMALY_ALLOW_PRIVATE_IP = 'false';
			res.writeHead(302, { location: `http://localhost:${target.port}/secret` });
			res.end();
		});
		const err = await getResponse({ url: `${first.base}/`, method: 'GET', headers: {} }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(StatusError);
		expect((err as StatusError).message).toContain('Private IP rejected');
		expect(first.hits()).toBe(1);
		expect(target.hits()).toBe(0);
	});

	test('外から dispatcher を渡したときは判定しない（got の時代の agent と同じ）。node:http の Agent は断る', async () => {
		expect(() => setAgent({ http: new HttpAgent(), https: undefined })).toThrow(TypeError);
	});
});

describe('本文を読む前に断る', () => {
	test('HTML でない応答は、本文を読まずに type filter で断る（終わらない本文でも待たない）', async () => {
		const srv = await serve((_req, res) => {
			res.writeHead(200, { 'content-type': 'image/png' });
			const t = setInterval(() => res.write(Buffer.alloc(64 * 1024)), 10);
			timers.push(t);
		});
		const started = Date.now();
		const err = await getResponse({
			url: `${srv.base}/`,
			method: 'GET',
			headers: {},
			typeFilter: /^text\/html/,
			responseTimeout: 20000,
		}).catch((e: unknown) => e);
		expect((err as Error).message).toBe('Rejected by type filter image/png');
		expect(Date.now() - started).toBeLessThan(2000);
	});

	test('content-length が上限を超えていれば、本文を読まずに断る', async () => {
		const srv = await serve((_req, res) => {
			res.writeHead(200, { 'content-type': 'text/html', 'content-length': 50 * 1024 * 1024 });
			const t = setInterval(() => res.write(Buffer.alloc(64 * 1024)), 10);
			timers.push(t);
		});
		const err = await getResponse({ url: `${srv.base}/`, method: 'GET', headers: {}, contentLengthLimit: 1024 * 1024 }).catch((e: unknown) => e);
		expect((err as Error).message).toBe(`maxSize exceeded (${50 * 1024 * 1024} > ${1024 * 1024}) on response`);
		expect(categorize(err)).toBe('content_too_large');
	});
});

describe('got と同じに保った挙動', () => {
	test('4xx は StatusError（`404 Not Found`）', async () => {
		const srv = await serve((_req, res) => {
			res.writeHead(404, { 'content-type': 'text/html' });
			res.end('nope');
		});
		const err = await getResponse({ url: `${srv.base}/`, method: 'GET', headers: {} }).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(StatusError);
		expect((err as StatusError).message).toBe('404 Not Found');
		expect((err as StatusError).statusCode).toBe(404);
		expect(categorize(err)).toBe('not_found');
	});

	test('リダイレクトを追い、最後の URL を返す', async () => {
		const srv = await serve((req, res) => {
			if (req.url === '/a') {
				res.writeHead(301, { location: '/b' });
				res.end();
			} else if (req.url === '/b') {
				res.writeHead(302, { location: '/c' });
				res.end();
			} else {
				html(res);
			}
		});
		const res = await getResponse({ url: `${srv.base}/a`, method: 'GET', headers: {} });
		expect(res.url).toBe(`${srv.base}/c`);
		expect(res.redirectUrls).toEqual([`${srv.base}/b`, `${srv.base}/c`]);
		expect(res.body).toBe(HTML);
	});

	test('リダイレクトは 10 回まで。超えたら `Redirected 10 times. Aborting.`', async () => {
		const srv = await serve((req, res) => {
			const n = Number(req.url?.slice(1) ?? 0);
			res.writeHead(302, { location: `/${n + 1}` });
			res.end();
		});
		const err = await getResponse({ url: `${srv.base}/0`, method: 'GET', headers: {} }).catch((e: unknown) => e);
		expect((err as Error).message).toBe('Redirected 10 times. Aborting.');
		expect(categorize(err)).toBe('origin_error');
		expect(srv.hits()).toBe(11);
	});

	test('応答のヘッダーが来なければ response のタイムアウト', async () => {
		const srv = await serve(() => { /* 返さない */ });
		const err = await getResponse({ url: `${srv.base}/`, method: 'GET', headers: {}, responseTimeout: 300 }).catch((e: unknown) => e);
		expect((err as Error).name).toBe('TimeoutError');
		expect((err as Error).message).toBe('Timeout awaiting \'response\' for 300ms');
		expect(categorize(err)).toBe('timeout');
	});

	test('本文の途中で止まれば socket のタイムアウト', async () => {
		const srv = await serve((_req, res) => {
			res.writeHead(200, { 'content-type': 'text/html' });
			res.write('<html><head><title>');
		});
		const err = await getResponse({ url: `${srv.base}/`, method: 'GET', headers: {}, responseTimeout: 300 }).catch((e: unknown) => e);
		expect((err as Error).message).toBe('Timeout awaiting \'socket\' for 300ms');
	});

	test('全体の時間が operationTimeout を超えれば request のタイムアウト', async () => {
		const srv = await serve((_req, res) => {
			res.writeHead(200, { 'content-type': 'text/html' });
			const t = setInterval(() => res.write(' '), 50);
			timers.push(t);
		});
		const err = await getResponse({ url: `${srv.base}/`, method: 'GET', headers: {}, responseTimeout: 1000, operationTimeout: 400 }).catch((e: unknown) => e);
		expect((err as Error).message).toBe('Timeout awaiting \'request\' for 400ms');
	});

	test('外から中断したら HedgeAbortedError', async () => {
		const srv = await serve(() => { /* 返さない */ });
		const ac = new AbortController();
		const p = getResponse({ url: `${srv.base}/`, method: 'GET', headers: {} }, ac.signal).catch((e: unknown) => e);
		setTimeout(() => ac.abort(), 50);
		const err = await p;
		expect(err).toBeInstanceOf(HedgeAbortedError);
	});

	test('gzip を展開し、Shift_JIS のページを rawBody から読める', async () => {
		const sjis = iconv.encode('<html><head><meta charset="Shift_JIS"><title>日本語のタイトル</title></head><body>本文</body></html>', 'Shift_JIS');
		const srv = await serve((req, res) => {
			expect(req.headers['accept-encoding']).toContain('gzip');
			const gz = gzipSync(sjis);
			res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip', 'content-length': gz.length });
			res.end(gz);
		});
		const result = await scpaping(`${srv.base}/`, { useRange: false });
		expect(Buffer.compare(result.response.rawBody, sjis)).toBe(0);
		expect(result.$('title').text()).toBe('日本語のタイトル');
	});

	test('head() は既定の bot の UA を送る（got の時代は got の UA だった）', async () => {
		let ua: string | undefined;
		let method: string | undefined;
		const srv = await serve((req, res) => {
			ua = req.headers['user-agent'];
			method = req.method;
			res.writeHead(200, { 'content-type': 'image/png' });
			res.end();
		});
		const res = await head(`${srv.base}/favicon.ico`);
		expect(res.headers['content-type']).toBe('image/png');
		expect(method).toBe('HEAD');
		expect(ua).toBe(DEFAULT_BOT_UA);
	});
});
