#!/usr/bin/env node
/**
 * Executa o fluxo de release diretamente via @semantic-release/core.
 *
 * Por que este script existe: o pacote meta `semantic-release` puxa
 * `@semantic-release/npm` -> `npm` (com dependências embutidas vulneráveis),
 * mas esta extensão nunca publica no npm e declara todos os plugins usados
 * explicitamente em `app/.releaserc.json`.
 *
 * Uso:
 *   npm run release                # CI (publica em main; pula PRs; dry-run fora do CI)
 *   npm run release -- --dry-run   # simula sem criar tag nem GitHub Release
 *   npm run release -- --no-ci     # desativa guardas de CI (ex.: teste local)
 *   npm run release -- --debug     # ativa logs de debug do semantic-release
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspect, parseArgs } from 'node:util';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(__dirname, '..');

const SECRET_ENV_PATTERN = /token|password|credential|secret|private|key|auth|webhook/i;
const SECRET_MIN_SIZE = 5;

function redactSensitive(text, env) {
	let output = text;
	for (const [name, rawValue] of Object.entries(env)) {
		if (name === 'GOPRIVATE' || typeof rawValue !== 'string') continue;
		if (!SECRET_ENV_PATTERN.test(name)) continue;
		const trimmed = rawValue.trim();
		if (trimmed.length < SECRET_MIN_SIZE) continue;
		const variants = new Set([
			rawValue,
			encodeURI(rawValue),
			encodeURIComponent(rawValue),
			rawValue.split(':').map(encodeURIComponent).join(':'),
		]);
		for (const variant of variants) {
			if (variant.length >= SECRET_MIN_SIZE) {
				output = output.replaceAll(variant, '[secure]');
			}
		}
	}
	return output;
}

export function parseReleaseArgs(argv) {
	const { values } = parseArgs({
		args: argv,
		strict: true,
		allowPositionals: false,
		allowNegative: true,
		options: {
			'dry-run': { type: 'boolean', short: 'd' },
			ci: { type: 'boolean' },
			debug: { type: 'boolean' },
		},
	});

	const options = {};
	if (values['dry-run'] !== undefined) {
		options.dryRun = values['dry-run'];
	}
	if (values.ci !== undefined) {
		options.ci = values.ci;
	}
	return {
		options,
		debug: values.debug === true,
	};
}

export async function runRelease(
	runtimeOptions = {},
	{ cwd = appDir, env = process.env, stdout = process.stdout, stderr = process.stderr } = {},
) {
	const {
		default: semanticReleaseCore,
		getLogger,
		resolveConfig,
		resolveEnvCi,
	} = await import('@semantic-release/core');

	const envCi = resolveEnvCi({ env, cwd });
	const logger = getLogger({ stdout, stderr });
	const context = {
		cwd,
		env,
		envCi,
		logger,
		stdout,
		stderr,
	};

	const { options, plugins } = await resolveConfig(context, runtimeOptions, {
		buildPlugins: true,
	});

	if (!Array.isArray(options.plugins) || options.plugins.length === 0) {
		throw new Error('Release configuration must declare explicit plugins in app/.releaserc.json');
	}

	const noCi = Boolean(options.noCi);

	if (envCi.isCi && envCi.isPr && !noCi) {
		logger.log(
			"This run was triggered by a pull request and therefore a new version won't be published.",
		);
		return false;
	}

	if (!envCi.isCi && !options.dryRun && !noCi) {
		options.dryRun = true;
		logger.warn('This run was not triggered in a known CI environment, running in dry-run mode.');
	}

	return semanticReleaseCore({
		context: { ...context, options },
		plugins,
	});
}

async function main() {
	const { options, debug } = parseReleaseArgs(process.argv.slice(2));
	if (debug) {
		process.env.DEBUG = process.env.DEBUG
			? `${process.env.DEBUG},semantic-release:*`
			: 'semantic-release:*';
	}
	await runRelease(options);
}

const isDirectExecution =
	typeof process.argv[1] === 'string' &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
	main().catch((error) => {
		const formatted = redactSensitive(
			inspect(error, { colors: process.stderr.isTTY }),
			process.env,
		);
		process.stderr.write(`${formatted}\n`);
		process.exitCode = 1;
	});
}
