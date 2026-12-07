// nanasphere: dlsite プラグインが、リダイレクトした後の URL で成人向けかを判定することのテスト
import process from 'node:process';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import { _tryFetchForTest } from '@/plugins/dlsite.js';

const port = 3071;
const host = `http://localhost:${port}`;
let app: FastifyInstance;

beforeEach(async () => {
	process.env.SUMMALY_ALLOW_PRIVATE_IP = 'true';
	app = Fastify();
	app.get('/home/work/=/product_id/RJ1.html', async (_req, reply) => reply.redirect('/maniax/work/=/product_id/RJ1.html', 301));
	app.get('/*', async (_req, reply) => {
		reply.header('content-type', 'text/html; charset=utf-8');
		return reply.send('<html><head><title>work</title><meta property="og:image" content="https://img.example/x.jpg"></head></html>');
	});
	await app.listen({ port });
});

afterEach(async () => {
	await app.close();
	delete process.env.SUMMALY_ALLOW_PRIVATE_IP;
});

describe('dlsite tryFetch', () => {
	test('uses the URL after redirects', async () => {
		const result = await _tryFetchForTest(new URL(`${host}/home/work/=/product_id/RJ1.html`), undefined, false);
		expect(result?.usedUrl.pathname).toBe('/maniax/work/=/product_id/RJ1.html');
		expect(result?.summary.title).toBe('work');
	});

	test('keeps the URL when there is no redirect', async () => {
		const result = await _tryFetchForTest(new URL(`${host}/home/work/=/product_id/RJ2.html`), undefined, false);
		expect(result?.usedUrl.pathname).toBe('/home/work/=/product_id/RJ2.html');
	});
});
