/**
 * nanasphere の summaly サーバーを起動する。
 *
 *   node built/main.js                      # コンテナ（SUMMALY_CONFIG_PATH の TOML を読む）
 *   pnpm exec tsx nanasphere/main.ts        # 手元（./nanasphere/config.toml を読む）
 */

import process from 'node:process';
import { applyDefaultUserAgent, buildServer, loadConfig, selfHostsFromEnv } from './app.js';

// riin のモジュールを読む前に既定の UA を決める（got.ts が読み込み時に SUMMALY_USER_AGENT を見る）。
const userAgent = applyDefaultUserAgent(process.env);

const configPath = process.env.SUMMALY_CONFIG_PATH ?? './nanasphere/config.toml';

async function main(): Promise<void> {
	let config;
	try {
		config = await loadConfig(configPath, process.env);
	} catch (e) {
		console.error(`[nanasphere-summaly] failed to load config ${configPath}: ${e instanceof Error ? e.message : String(e)}`);
		process.exit(1);
	}

	// riin の起動時チェック（curl_cffi の uv が動くか、proxy の URL が仮の値のままでないか など）
	const { runConfigHealthchecks } = await import('../bin/healthcheck.js');
	try {
		runConfigHealthchecks(config);
	} catch (e) {
		console.error(`[nanasphere-summaly] healthcheck failed:\n${e instanceof Error ? e.message : String(e)}`);
		process.exit(1);
	}

	const selfHosts = selfHostsFromEnv(process.env);
	const app = await buildServer(config, { selfHosts });
	app.log.info({
		selfHosts,
		embed: config.summaly.embedBaseUrl ?? false,
		config: configPath,
		userAgent,
		proxy: config.summaly.proxyFallback?.enabled === true ? config.summaly.proxyFallback.url : false,
		curlCffi: config.summaly.curlCffiFallback?.enabled === true,
		strategyCache: config.summaly.domainStrategyCache?.enabled === true,
	}, 'nanasphere-summaly starting');

	let closing = false;
	const shutdown = async (signal: string): Promise<void> => {
		if (closing) return;
		closing = true;
		app.log.info(`received ${signal}, closing`);
		try {
			await app.close();
			process.exit(0);
		} catch (e) {
			app.log.error(e);
			process.exit(1);
		}
	};
	process.once('SIGTERM', () => void shutdown('SIGTERM'));
	process.once('SIGINT', () => void shutdown('SIGINT'));

	await app.listen({ host: config.server.host ?? '127.0.0.1', port: config.server.port ?? 3000 });
}

main().catch((e: unknown) => {
	console.error(e);
	process.exit(1);
});
