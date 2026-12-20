import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
	test: {
		// nanasphere: riin/ のテストは riin/ の中で走らせる（.github/workflows/nanasphere-test.yml）
		exclude: [...configDefaults.exclude, 'riin/**'],
	},
	resolve: {
		alias: {
			'@': fileURLToPath(new URL('./src', import.meta.url)),
		},
	},
	test: {
		setupFiles: ['./test/setup.ts'],
	},
	define: {
		_VERSION_: JSON.stringify(JSON.parse(readFileSync('./package.json', 'utf-8')).version),
	},
});
