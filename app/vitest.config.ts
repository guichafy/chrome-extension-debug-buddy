import { defineConfig } from 'vitest/config';
import path from 'path';
import { rrwebPlayerRawResolver } from './vite-plugins/rrwebPlayerRawResolver.ts';

const rootDir = import.meta.dirname;

export default defineConfig({
	test: {
		environment: 'jsdom',
		globals: true,
		setupFiles: ['./vitest.setup.ts'],
		include: [
			'src/**/__tests__/**/*.{ts,tsx}',
			'src/**/*.{test,spec}.{ts,tsx}',
		],
	},
	resolve: {
		alias: {
			'@': path.resolve(rootDir, 'src'),
		},
	},
	plugins: [rrwebPlayerRawResolver(rootDir)],
});

