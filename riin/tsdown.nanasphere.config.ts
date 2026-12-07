// nanasphere の summaly サーバーを built/main.js に 1 本でまとめる。
//   pnpm exec tsdown --config tsdown.nanasphere.config.ts
// dependencies・optionalDependencies（undici・fastify など）はまとめず、node_modules から読む。
// devDependencies の smol-toml（riin の config-loader が使う）は中に含める。
import { readFileSync } from 'node:fs';
import { defineConfig } from 'tsdown';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8')) as {
	version: string;
	dependencies?: Record<string, string>;
	optionalDependencies?: Record<string, string>;
};
const runtimeDeps = [...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.optionalDependencies ?? {})];

export default defineConfig({
	entry: { main: './nanasphere/main.ts' },
	outExtensions: () => ({ js: '.js' }),
	tsconfig: './nanasphere/tsconfig.json',
	dts: false,
	outDir: './built-nanasphere',
	platform: 'node',
	deps: {
		neverBundle: [...runtimeDeps.map(d => new RegExp(`^${d.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|$)`))],
	},
	define: {
		_VERSION_: JSON.stringify(process.env.NANASPHERE_VERSION || pkg.version),
		_GIT_COMMIT_: JSON.stringify(process.env.GIT_COMMIT || 'unknown'),
		_GIT_MESSAGE_: JSON.stringify(process.env.GIT_MESSAGE || 'unknown'),
	},
});
