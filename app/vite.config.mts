import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import path from 'path';
import { inlineContentScripts } from './vite-plugins/inlineContentScripts.ts';
import { rrwebPlayerRawResolver } from './vite-plugins/rrwebPlayerRawResolver.ts';

const REACT_DEVTOOLS_URL = 'http://localhost:8097';

// Injeta o standalone React DevTools (npm run devtools) em options.html/sidepanel.html
// somente quando mode === 'development'. A extensão React Developer Tools do Chrome
// não consegue inspecionar páginas chrome-extension://, então usamos a versão Electron
// que escuta WebSocket em localhost:8097.
function reactDevtoolsHtmlInject(mode: string): Plugin {
	return {
		name: 'debug-buddy:inject-react-devtools',
		apply: 'build',
		transformIndexHtml: {
			order: 'pre',
			handler(_html, ctx) {
				if (mode !== 'development') return;
				const file = ctx.filename.replace(/\\/g, '/');
				if (!/\/(options|sidepanel)\.html$/.test(file)) return;
				return [
					{
						tag: 'script',
						attrs: { src: REACT_DEVTOOLS_URL },
						injectTo: 'head-prepend',
					},
				];
			},
		},
	};
}

export default defineConfig(({ mode }) => {
	if (mode === 'development') {
		// `vite build` força NODE_ENV=production por default no processo Node, mesmo
		// com --mode development. Isso fazia @vitejs/plugin-react escolher jsx-runtime
		// em vez de jsx-dev-runtime, e sem ele o Babel não injeta __source/__self —
		// resultado: o React DevTools cai no stack-trace fallback e mostra o arquivo
		// bundled (routes-*.js) em vez do .tsx original. Forçar NODE_ENV aqui é
		// suficiente porque este callback roda antes do plugin react ser instanciado.
		process.env.NODE_ENV = 'development';
	}
	const rootDir = import.meta.dirname;
	return {
		root: '.',
		build: {
			outDir: 'dist',
			emptyOutDir: true,
			rolldownOptions: {
				input: {
					options: path.resolve(rootDir, 'options.html'),
					sidepanel: path.resolve(rootDir, 'sidepanel.html'),
					sandbox: path.resolve(rootDir, 'sandbox.html'),
					offscreen: path.resolve(rootDir, 'offscreen.html'),
					background: path.resolve(rootDir, 'src/entrypoints/background.ts'),
					main: path.resolve(rootDir, 'src/entrypoints/options/main.tsx'),
					'probe-main': path.resolve(rootDir, 'src/probe/main.ts'),
					'probe-bridge': path.resolve(rootDir, 'src/probe/bridge.ts'),
					'rrweb-recorder': path.resolve(rootDir, 'src/probe/rrwebRecorder.ts'),
				},
				output: {
					entryFileNames: '[name].js',
				},
			},
			sourcemap: mode !== 'production',
			minify: mode === 'production',
		},
		resolve: {
			alias: {
				'@': path.resolve(rootDir, 'src'),
			},
			extensions: ['.tsx', '.ts', '.js', '.jsx'],
		},
		plugins: [
			rrwebPlayerRawResolver(rootDir),
			react(),
			tailwindcss(),
			reactDevtoolsHtmlInject(mode),
			viteStaticCopy({
				targets: [
					{
						src: 'manifest.json',
						dest: '.',
						transform: (content) => {
							if (mode !== 'development') return content;
							const manifest = JSON.parse(content.toString());
							manifest.content_security_policy = {
								extension_pages: `script-src 'self' ${REACT_DEVTOOLS_URL}; object-src 'self'`,
							};
							return JSON.stringify(manifest, null, 2);
						},
					},
					{ src: 'images', dest: '.' },
				],
			}),
			// Após Vite/Rolldown terminar, re-bundle content scripts com esbuild IIFE
			// (charset: 'ascii' para evitar rejeição UTF-8 do Chrome com U+FFFE do rrweb/postcss
			// e inlinar imports, já que MV3 content_scripts não suporta ESM).
			inlineContentScripts(path.resolve(rootDir, 'dist')),
		],
	};
});
