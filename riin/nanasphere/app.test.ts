// nanasphere の入口（nanasphere/app.ts）のテスト。riin の `pnpm test`（vitest）で一緒に走る。
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import {
	applyDefaultUserAgent,
	buildServer,
	DEFAULT_SELF_HOSTS,
	defaultUserAgent,
	isSelfUrl,
	loadConfig,
	overlayEnv,
	rewriteLegacyPath,
	selfHostsFromEnv,
} from './app.js';
import { parseTomlConfigString } from '../bin/config-loader.js';

const savedEnv = { ...process.env };

afterAll(() => {
	process.env = savedEnv;
});

describe('rewriteLegacyPath', () => {
	test.each([
		['/url?url=https%3A%2F%2Fexample.com&lang=ja-JP', '/?url=https%3A%2F%2Fexample.com&lang=ja-JP'],
		['/url/?url=x', '/?url=x'],
		['/url', '/'],
		['/?url=x', '/?url=x'],
		['/urls?url=x', '/urls?url=x'],
		['/embed?url=x', '/embed?url=x'],
		['/v', '/v'],
	])('%s -> %s', (input, expected) => {
		expect(rewriteLegacyPath(input)).toBe(expected);
	});
});

describe('defaultUserAgent', () => {
	test('format', () => {
		expect(defaultUserAgent('1.2.3')).toBe('nanasphere-summaly/1.2.3 (+https://nanasphere.7si.app)');
	});

	test('keeps an explicit SUMMALY_USER_AGENT', () => {
		const env: NodeJS.ProcessEnv = { SUMMALY_USER_AGENT: 'custom/1.0' };
		expect(applyDefaultUserAgent(env)).toBe('custom/1.0');
	});

	test('uses NANASPHERE_VERSION', () => {
		const env: NodeJS.ProcessEnv = { NANASPHERE_VERSION: '9.9.9' };
		expect(applyDefaultUserAgent(env)).toBe('nanasphere-summaly/9.9.9 (+https://nanasphere.7si.app)');
		expect(env.SUMMALY_USER_AGENT).toBe('nanasphere-summaly/9.9.9 (+https://nanasphere.7si.app)');
	});
});

describe('config', () => {
	const toml = readFileSync(new URL('./config.toml', import.meta.url), 'utf8');

	test('proxy stays off without SUMMALY_PROXY_URL', () => {
		const parsed = parseTomlConfigString(overlayEnv(toml, {}));
		expect(parsed.summaly.proxyFallback).toBeUndefined();
		expect(parsed.summaly.curlCffiFallback?.enabled).toBe(true);
		expect(parsed.summaly.inMemoryCache).toBe(true);
		expect(parsed.summaly.inFlightDedup).toBe(true);
		expect(parsed.summaly.cacheMaxAge).toBe(86400);
		expect(parsed.summaly.cacheErrorMaxAge).toBe(600);
		expect(parsed.summaly.hedgedThresholdMs).toBe(3000);
		expect(parseTomlConfigString(overlayEnv(toml, { SUMMALY_HEDGED_THRESHOLD_MS: '1500' })).summaly.hedgedThresholdMs).toBe(1500);
		expect(() => overlayEnv(toml, { SUMMALY_HEDGED_THRESHOLD_MS: 'x' })).toThrow(/SUMMALY_HEDGED_THRESHOLD_MS/);
		expect(parsed.summaly.allowedPlugins).toEqual(expect.arrayContaining(['dlsite', 'iwara', 'komiflo', 'nijie', 'dmm', 'nitori', 'wikipedia']));
	});

	test('SUMMALY_PROXY_URL turns the proxy on', () => {
		const prev = process.env.SUMMALY_PROXY_SECRET;
		process.env.SUMMALY_PROXY_SECRET = 'test-secret';
		try {
			const parsed = parseTomlConfigString(overlayEnv(toml, { SUMMALY_PROXY_URL: 'https://proxy.example.workers.dev' }));
			expect(parsed.summaly.proxyFallback).toMatchObject({ enabled: true, url: 'https://proxy.example.workers.dev', secret: 'test-secret' });
		} finally {
			if (prev === undefined) delete process.env.SUMMALY_PROXY_SECRET;
			else process.env.SUMMALY_PROXY_SECRET = prev;
		}
	});

	test('SUMMALY_PROXY_URL without a secret fails', () => {
		const prev = process.env.SUMMALY_PROXY_SECRET;
		delete process.env.SUMMALY_PROXY_SECRET;
		try {
			expect(() => parseTomlConfigString(overlayEnv(toml, { SUMMALY_PROXY_URL: 'https://proxy.example.workers.dev' }))).toThrow(/secret/);
		} finally {
			if (prev !== undefined) process.env.SUMMALY_PROXY_SECRET = prev;
		}
	});

	test('server and runtime path from env', () => {
		const parsed = parseTomlConfigString(overlayEnv(toml, {
			SUMMALY_HOST: '0.0.0.0',
			SUMMALY_PORT: '3100',
			SUMMALY_STRATEGY_RUNTIME_PATH: '/var/cache/summaly/x.jsonl',
		}));
		expect(parsed.server).toEqual({ host: '0.0.0.0', port: 3100 });
		expect(parsed.summaly.domainStrategyCache?.runtimePath).toBe('/var/cache/summaly/x.jsonl');
	});

	test('loadConfig reads the file', async () => {
		const parsed = await loadConfig(new URL('./config.toml', import.meta.url).pathname, {});
		expect(parsed.summaly.embedConfig?.enabled).toBe(true);
		expect(parsed.summaly.embedBaseUrl).toBe('https://summaly.fdhost-usercontent.jp');
	});

	test('SUMMALY_EMBED_PUBLIC_URL overrides [embed].publicUrl', () => {
		const parsed = parseTomlConfigString(overlayEnv(toml, { SUMMALY_EMBED_PUBLIC_URL: 'https://embed.example.com' }));
		expect(parsed.summaly.embedBaseUrl).toBe('https://embed.example.com');
	});
});

describe('self hosts', () => {
	test('default and env', () => {
		expect(selfHostsFromEnv({})).toEqual(DEFAULT_SELF_HOSTS);
		expect(selfHostsFromEnv({ SUMMALY_SELF_HOSTS: ' A.example.com , b.example.com,' })).toEqual(['a.example.com', 'b.example.com']);
	});

	test.each([
		['https://summaly.fdhost-usercontent.jp/url?url=x', true],
		['https://SUMMALY.mattyaski.co./', true],
		['https://example.com/', false],
		['not a url', false],
	])('%s', (url, expected) => {
		expect(isSelfUrl(url, DEFAULT_SELF_HOSTS)).toBe(expected);
	});
});

describe('server', () => {
	const originPort = 3170;
	const origin = `http://localhost:${originPort}`;
	let originApp: FastifyInstance;
	let app: FastifyInstance;
	const hits = new Map<string, number>();
	const userAgents: string[] = [];

	beforeAll(async () => {
		process.env.SUMMALY_ALLOW_PRIVATE_IP = 'true';
		process.env.NANASPHERE_VERSION = 'test';
		delete process.env.SUMMALY_USER_AGENT;
		applyDefaultUserAgent(process.env);

		originApp = Fastify();
		originApp.get('/*', async (req, reply) => {
			const path = req.url;
			hits.set(path, (hits.get(path) ?? 0) + 1);
			userAgents.push(String(req.headers['user-agent']));
			if (path.startsWith('/missing')) return reply.status(404).send('not found');
			if (path.startsWith('/slow')) await new Promise(r => setTimeout(r, 300));
			reply.header('content-type', 'text/html; charset=utf-8');
			return reply.send(`<html><head><title>page ${path}</title><meta name="twitter:card" content="summary_large_image"></head></html>`);
		});
		await originApp.listen({ port: originPort });

		const config = parseTomlConfigString(`
[summaly.cache]
maxAge = 60
errorMaxAge = 60
inMemory = true
inFlightDedup = true

[scraping.strategy_cache]
enabled = false

[scraping.fallback]
enabled = false

[plugins]
allowed = []
`);
		app = await buildServer(config, { logger: false });
		await app.ready();
	});

	afterAll(async () => {
		await app.close();
		await originApp.close();
	});

	afterEach(() => {
		userAgents.length = 0;
	});

	async function get(path: string) {
		return await app.inject({ method: 'GET', url: path });
	}

	test('/url?url= works like /?url= and sends the nanasphere UA', async () => {
		const res = await get(`/url?url=${encodeURIComponent(origin + '/a')}&lang=ja-JP`);
		expect(res.statusCode).toBe(200);
		const body = res.json();
		expect(body.title).toBe('page /a');
		expect(body.url).toBe(origin + '/a');
		expect(body.thumbnailStyle).toBe('summary_large_image');
		expect(userAgents).toContain('nanasphere-summaly/test (+https://nanasphere.7si.app)');
	});

	test('the second request is served from memory', async () => {
		const target = encodeURIComponent(origin + '/b');
		const first = await get(`/?url=${target}&lang=ja-JP`);
		expect(first.headers['x-cache']).toBe('MISS');
		const second = await get(`/url?url=${target}&lang=ja-JP`);
		expect(second.headers['x-cache']).toBe('HIT');
		expect(second.json()).toEqual(first.json());
		expect(hits.get('/b')).toBe(1);
	});

	test('concurrent requests for the same URL reach the origin once', async () => {
		const target = encodeURIComponent(origin + '/slow');
		const results = await Promise.all([1, 2, 3].map(() => get(`/?url=${target}&lang=ja-JP`)));
		expect(results.map(r => r.statusCode)).toEqual([200, 200, 200]);
		expect(results.filter(r => r.headers['x-cache'] === 'HIT-COALESCED')).toHaveLength(2);
		expect(hits.get('/slow')).toBe(1);
	});

	test('errors are cached too', async () => {
		const target = encodeURIComponent(origin + '/missing');
		const first = await get(`/?url=${target}`);
		expect(first.statusCode).toBe(500);
		expect(first.json().error.category).toBe('not_found');
		const second = await get(`/?url=${target}`);
		expect(second.statusCode).toBe(500);
		expect(second.headers['x-cache']).toBe('HIT');
		expect(hits.get('/missing')).toBe(1);
	});

	test('url is required', async () => {
		const res = await get('/url');
		expect(res.statusCode).toBe(400);
	});

	test('its own URL is refused', async () => {
		for (const path of ['/url', '/', '/embed']) {
			const res = await get(`${path}?url=${encodeURIComponent('https://summaly.fdhost-usercontent.jp/url?url=https://example.com')}`);
			expect(res.statusCode).toBe(400);
			expect(res.json().error.category).toBe('ssrf_blocked');
		}
	});

	test('/healthz', async () => {
		const res = await get('/healthz');
		expect(res.statusCode).toBe(200);
		expect(res.json()).toEqual({ ok: true });
	});
});
