// Smoke test of the built server: `vite dev` hides failures that only the production
// build shows (0.4.0: every page 500 with "$state is not defined"), so start the real
// server and request pages.
//
// Usage:
//   node scripts/smoke-test.mjs              start `node build` (run `npm run build` first)
//   SMOKE_URL=http://host:port node scripts/smoke-test.mjs
//                                            check a server that already runs (the Docker image)
//
// Passes when every page answers 200 and the server prints no error.
import { spawn } from 'node:child_process';

const PAGES = ['/', '/about'];
const ERROR_PATTERN = /error/i;
const START_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;

const externalUrl = process.env.SMOKE_URL;
const port = process.env.SMOKE_PORT ?? '4319';
const baseUrl = externalUrl ?? `http://127.0.0.1:${port}`;

let server;
let serverOutput = '';

function startServer() {
	const env = {
		// The pages read these at runtime ($env/dynamic/public); no backend is needed to render them.
		PUBLIC_SINDIT_BACKEND_API: 'http://127.0.0.1:9017',
		PUBLIC_SINDIT_BACKEND_API_BASE_URI: 'http://',
		PUBLIC_USE_KEYCLOAK: 'false',
		PUBLIC_ENABLE_PROTOTYPES: 'false',
		...process.env,
		HOST: '127.0.0.1',
		PORT: port,
		ORIGIN: baseUrl
	};
	server = spawn(process.execPath, ['build'], { env, stdio: ['ignore', 'pipe', 'pipe'] });
	server.stdout.on('data', (chunk) => (serverOutput += chunk));
	server.stderr.on('data', (chunk) => (serverOutput += chunk));
	server.on('exit', (code) => {
		if (code !== null && code !== 0) serverOutput += `\n[server exited with code ${code}]\n`;
	});
}

async function waitUntilListening() {
	const deadline = Date.now() + START_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (server && server.exitCode !== null) throw new Error('the server exited before listening');
		try {
			await fetch(baseUrl, {
				redirect: 'manual',
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
			});
			return;
		} catch {
			await new Promise((resolve) => setTimeout(resolve, 250));
		}
	}
	throw new Error(`the server did not answer within ${START_TIMEOUT_MS / 1000} s`);
}

async function main() {
	if (!externalUrl) startServer();
	await waitUntilListening();

	const failures = [];
	for (const path of PAGES) {
		// The signal also bounds reading the body.
		const response = await fetch(new URL(path, baseUrl), {
			redirect: 'manual',
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
		const body = await response.text();
		console.log(`${response.status} ${path}`);
		if (response.status !== 200) failures.push(`${path} answered ${response.status}`);
		else if (!body.includes('<html')) failures.push(`${path} returned no HTML page`);
	}
	// Give the server a moment to print errors from the last request.
	await new Promise((resolve) => setTimeout(resolve, 200));
	if (!externalUrl && ERROR_PATTERN.test(serverOutput)) {
		failures.push('the server printed an error');
	}
	return failures;
}

let failures;
try {
	failures = await main();
} catch (error) {
	failures = [error.message];
} finally {
	server?.kill();
}

if (serverOutput.trim()) {
	const lines = serverOutput.trim().split('\n');
	const shown = lines.slice(0, 40).join('\n');
	const more = lines.length > 40 ? `\n[${lines.length - 40} more lines]` : '';
	console.log(`--- server output ---\n${shown}${more}`);
}
if (failures.length) {
	console.error(`Smoke test failed:\n- ${failures.join('\n- ')}`);
	process.exit(1);
}
console.log(`Smoke test passed: ${PAGES.join(', ')} answered 200.`);
