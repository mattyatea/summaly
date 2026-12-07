// 段階ごとの時間を測る（手で動かす。テストではない）。
//   pnpm exec tsx nanasphere/bench-stages.ts <URL> [回数]
// 通信（getResponse）・文字コードの判定・UTF-8 への変換・cheerio の解析・amazon プラグインの抽出を別々に測る。
import './../bin/setup-version.js';
import { performance } from 'node:perf_hooks';
import * as cheerio from 'cheerio';
import { getGotOptions, getResponse } from '../src/utils/got.js';
import { detectEncoding, toUtf8 } from '../src/utils/encoding.js';
import { parseAmazonHtml } from '../src/plugins/amazon.js';

const url = process.argv[2];
const n = Number(process.argv[3] ?? 3);

for (let i = 0; i < n; i++) {
	const t0 = performance.now();
	const args = getGotOptions(url, process.env.UA ? { pinnedUserAgent: process.env.UA } : {});
	const res = await getResponse({ ...args, method: 'GET' });
	const t1 = performance.now();
	const enc = detectEncoding(res.rawBody);
	const t2 = performance.now();
	const body = toUtf8(res.rawBody, enc);
	const t3 = performance.now();
	const $ = cheerio.load(body);
	const t4 = performance.now();
	const s = parseAmazonHtml($);
	const t5 = performance.now();
	const timings = (res as unknown as { timings?: { phases?: Record<string, number> } }).timings?.phases ?? {};
	console.log(JSON.stringify({
		bytes: res.rawBody.byteLength,
		encoding: enc,
		fetchMs: Math.round(t1 - t0),
		phases: { dns: timings.dns, tcp: timings.tcp, tls: timings.tls, firstByte: timings.firstByte, download: timings.download },
		detectMs: Math.round(t2 - t1),
		decodeMs: Math.round(t3 - t2),
		cheerioMs: Math.round(t4 - t3),
		pluginMs: Math.round(t5 - t4),
		totalMs: Math.round(t5 - t0),
		title: s.title?.slice(0, 30),
	}));
}
