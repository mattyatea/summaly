/**
 * nanasphere の summaly サーバー（riin-summaly を Misskey のサマリープロキシとして動かす入口）。
 *
 * - 設定は TOML（riin の bin/config-loader.ts の形式）と、下の環境変数で決める。
 * - `/url?url=...` も `/?url=...` と同じに扱う（Misskey の urlPreviewSummaryProxyUrl に `.../url` を書いたテナントがあるため）。
 * - 既定の User-Agent は `nanasphere-summaly/<version> (+https://nanasphere.7si.app)`。
 *
 * このディレクトリ（riin/nanasphere/）は nanasphere が足したもので、fruitriin/riin-summaly にはない。
 */

import process from 'node:process';
import { readFileSync } from 'node:fs';
import { parse as parseToml, stringify as stringifyToml } from 'smol-toml';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ParsedConfig } from '../bin/config-loader.js';

export const NANASPHERE_SITE_URL = 'https://nanasphere.7si.app';

export function defaultUserAgent(version: string): string {
	return `nanasphere-summaly/${version} (+${NANASPHERE_SITE_URL})`;
}

/**
 * riin の got.ts は、読み込んだときに SUMMALY_USER_AGENT を既定の UA として読む。
 * riin のモジュールを import する前に呼ぶこと。
 */
export function applyDefaultUserAgent(env: NodeJS.ProcessEnv): string {
	if (env.SUMMALY_USER_AGENT == null || env.SUMMALY_USER_AGENT === '') {
		env.SUMMALY_USER_AGENT = defaultUserAgent(env.NANASPHERE_VERSION || 'dev');
	}
	return env.SUMMALY_USER_AGENT;
}

type TomlTable = Record<string, unknown>;

function table(parent: TomlTable, key: string): TomlTable {
	const v = parent[key];
	if (v == null) {
		const t: TomlTable = {};
		parent[key] = t;
		return t;
	}
	if (typeof v !== 'object' || Array.isArray(v)) throw new TypeError(`config: [${key}] must be a table`);
	return v as TomlTable;
}

/**
 * TOML の文字列に環境変数を重ねる。
 *
 * - `SUMMALY_HOST` / `SUMMALY_PORT`：待ち受けるアドレスとポート（misskey-dev/summaly 5.6.0 と同じ名前）
 * - `SUMMALY_PROXY_URL`：Cloudflare Workers の proxy の URL。値があれば `[scraping.proxy]` を有効にする。
 *   空なら proxy の経路は使わない（TOML に書いた `[scraping.proxy]` も無効にする）。
 * - `SUMMALY_PROXY_SECRET`：proxy の HMAC の共有鍵（riin の config-loader が直接読む）
 * - `SUMMALY_STRATEGY_RUNTIME_PATH`：経路学習キャッシュを書き足すファイル
 */
export function overlayEnv(tomlText: string, env: NodeJS.ProcessEnv): string {
	const root = parseToml(tomlText) as TomlTable;

	if (env.SUMMALY_HOST) table(root, 'server').host = env.SUMMALY_HOST;
	if (env.SUMMALY_PORT) {
		const port = Number(env.SUMMALY_PORT);
		if (!Number.isInteger(port)) throw new RangeError(`SUMMALY_PORT must be an integer, got ${env.SUMMALY_PORT}`);
		table(root, 'server').port = port;
	}

	const scraping = table(root, 'scraping');
	if (env.SUMMALY_PROXY_URL) {
		const proxy = table(scraping, 'proxy');
		proxy.enabled = true;
		proxy.url = env.SUMMALY_PROXY_URL;
	} else if (scraping.proxy != null) {
		table(scraping, 'proxy').enabled = false;
	}

	if (env.SUMMALY_STRATEGY_RUNTIME_PATH) {
		table(scraping, 'strategy_cache').runtimePath = env.SUMMALY_STRATEGY_RUNTIME_PATH;
	}

	if (env.SUMMALY_HEDGED_THRESHOLD_MS) {
		const ms = Number(env.SUMMALY_HEDGED_THRESHOLD_MS);
		if (!Number.isInteger(ms) || ms < 0) throw new RangeError(`SUMMALY_HEDGED_THRESHOLD_MS must be a non-negative integer, got ${env.SUMMALY_HEDGED_THRESHOLD_MS}`);
		table(scraping, 'fallback').hedgedThresholdMs = ms;
	}

	if (env.SUMMALY_EMBED_PUBLIC_URL) {
		table(root, 'embed').publicUrl = env.SUMMALY_EMBED_PUBLIC_URL;
	}

	return stringifyToml(root);
}

export async function loadConfig(path: string, env: NodeJS.ProcessEnv): Promise<ParsedConfig> {
	const { parseTomlConfigString } = await import('../bin/config-loader.js');
	return parseTomlConfigString(overlayEnv(readFileSync(path, 'utf8'), env));
}

/**
 * `/url`・`/url/` で始まるパスを `/` に読み替える（クエリはそのまま）。
 */
export function rewriteLegacyPath(url: string): string {
	if (!/^\/url(\/|\?|$)/.test(url)) return url;
	const rest = url.slice('/url'.length);
	return rest.startsWith('/') ? rest : `/${rest}`;
}

/** 要約しないホスト名（自分自身）。自分の URL を要約しに行くと、自分を呼び続けてしまう。 */
export const DEFAULT_SELF_HOSTS = ['summaly.fdhost-usercontent.jp', 'summaly.mattyaski.co'];

export function selfHostsFromEnv(env: NodeJS.ProcessEnv): string[] {
	const raw = env.SUMMALY_SELF_HOSTS;
	if (raw == null || raw === '') return DEFAULT_SELF_HOSTS;
	return raw.split(',').map(h => h.trim().toLowerCase()).filter(h => h !== '');
}

export function isSelfUrl(url: string, selfHosts: string[]): boolean {
	let host: string;
	try {
		host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
	} catch {
		return false;
	}
	return selfHosts.includes(host);
}

export async function buildServer(config: ParsedConfig, opts: { logger?: boolean; selfHosts?: string[] } = {}): Promise<FastifyInstance> {
	const { default: Summaly } = await import('../src/index.js');
	const selfHosts = opts.selfHosts ?? DEFAULT_SELF_HOSTS;

	const app = Fastify({
		logger: opts.logger ?? true,
		rewriteUrl: (req) => rewriteLegacyPath(req.url ?? '/'),
	});

	// 自分自身の URL は要約しない（/ と /embed）
	app.addHook('preHandler', async (req, reply) => {
		const url = (req.query as { url?: unknown } | undefined)?.url;
		if (typeof url === 'string' && isSelfUrl(url, selfHosts)) {
			reply.header('Cache-Control', 'no-store');
			return reply.status(400).send({ error: { name: 'Error', message: 'self url is not allowed', category: 'ssrf_blocked' } });
		}
	});

	// riin の bin/summaly-server.ts と同じ。summaly の外で起きた例外の内容は返さない。
	app.setErrorHandler((err, req, reply) => {
		req.log.error({ err, url: req.url }, 'unhandled fastify error');
		reply.status(500).send({
			error: { name: 'InternalServerError', message: 'unhandled error' },
		});
	});

	// Pod の readiness / liveness 用。数秒おきに呼ばれるので、要求のログは出さない。
	app.get('/healthz', { logLevel: 'warn' }, async (_req, reply) => {
		reply.header('Cache-Control', 'no-store');
		return { ok: true };
	});

	await app.register(Summaly, config.summaly);
	return app;
}

export function nanasphereVersion(env: NodeJS.ProcessEnv = process.env): string {
	return env.NANASPHERE_VERSION || 'dev';
}
