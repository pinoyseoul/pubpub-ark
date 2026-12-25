import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import tls from 'node:tls';
import zlib from 'node:zlib';

import { loadConfig } from './config.js';
import { PubPubDb } from './db.js';
import { runMintCycle } from './minter.js';
import { resolveArkRequest } from './resolver.js';
import { buildClientFixScript, rewritePubPubHtml } from './rewriter.js';

const config = loadConfig();
const db = new PubPubDb(config.databaseUrl);
const fixScriptBody = buildClientFixScript(config.arkResolverBaseUrl);
const isHttpsUpstream = config.upstreamPubPubUrl.protocol === 'https:';
const upstreamModule = isHttpsUpstream ? https : http;
const upstreamPort = Number(config.upstreamPubPubUrl.port) || (isHttpsUpstream ? 443 : 80);
const UPSTREAM_TIMEOUT_MS = 30_000;

const isStaticPath = (urlPath: string): boolean =>
	urlPath.startsWith('/dist/') ||
	urlPath.startsWith('/static/') ||
	urlPath.startsWith('/api/') ||
	/\.(js|css|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|map|pdf|zip)$/i.test(urlPath.split('?')[0]);

const decodeHtmlBuffer = (buf: Buffer, encoding?: string): string => {
	const enc = (encoding || '').toLowerCase().trim();
	if (enc === 'gzip') return zlib.gunzipSync(buf).toString('utf8');
	if (enc === 'br') return zlib.brotliDecompressSync(buf).toString('utf8');
	if (enc === 'deflate') return zlib.inflateSync(buf).toString('utf8');
	return buf.toString('utf8');
};

const proxyRequest = (req: http.IncomingMessage, res: http.ServerResponse) => {
	const reqPath = req.url || '/';
	const isGet = req.method === 'GET';
	const headers: http.OutgoingHttpHeaders = { ...req.headers };

	// Request uncompressed HTML on all non-static GET requests (including crawlers sending Accept: */*)
	if (isGet && !isStaticPath(reqPath)) {
		headers['accept-encoding'] = 'identity';
	}

	const upstreamReq = upstreamModule.request(
		{
			hostname: config.upstreamPubPubUrl.hostname,
			port: upstreamPort,
			path: reqPath,
			method: req.method,
			headers,
			timeout: UPSTREAM_TIMEOUT_MS,
		},
		(upstreamRes) => {
			const statusCode = upstreamRes.statusCode ?? 502;
			const contentType = String(upstreamRes.headers['content-type'] ?? '');
			const isHtml =
				isGet &&
				statusCode >= 200 &&
				statusCode < 300 &&
				contentType.toLowerCase().includes('text/html');

			if (!isHtml) {
				res.writeHead(statusCode, upstreamRes.headers);
				upstreamRes.pipe(res);
				return;
			}

			const chunks: Buffer[] = [];
			upstreamRes.on('data', (chunk) =>
				chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)),
			);
			upstreamRes.on('end', () => {
				const rawBuf = Buffer.concat(chunks);
				try {
					const rawHtml = decodeHtmlBuffer(rawBuf, upstreamRes.headers['content-encoding']);
					const { body, modified } = rewritePubPubHtml(rawHtml);

					if (modified) {
						const outHeaders: http.OutgoingHttpHeaders = { ...upstreamRes.headers };
						delete outHeaders['content-length'];
						delete outHeaders['content-encoding'];
						delete outHeaders['transfer-encoding'];
						const outBuf = Buffer.from(body, 'utf8');
						outHeaders['content-length'] = String(outBuf.length);
						if (outHeaders.etag) {
							const tagHash = crypto.createHash('sha1').update(outBuf).digest('hex').slice(0, 12);
							outHeaders.etag = `W/"ark-${tagHash}"`;
						}
						res.writeHead(statusCode, outHeaders);
						res.end(outBuf);
						return;
					}
				} catch (err: any) {
					// Fail-open: never break a reader's page load if decompression/rewriting fails
					console.error('[pubpub-ark] HTML rewrite fail-open:', err?.message || err);
				}

				res.writeHead(statusCode, upstreamRes.headers);
				res.end(rawBuf);
			});
		},
	);

	upstreamReq.on('timeout', () => {
		upstreamReq.destroy(new Error('Upstream request timed out'));
	});

	upstreamReq.on('error', (err) => {
		console.error('[pubpub-ark] Upstream proxy error:', err.message);
		if (!res.headersSent) {
			res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
			res.end('Bad Gateway: upstream PubPub unreachable\n');
		}
	});

	req.on('close', () => {
		if (!res.writableEnded) {
			upstreamReq.destroy();
		}
	});

	req.pipe(upstreamReq);
};

const server = http.createServer(async (req, res) => {
	const rawUrl = req.url || '/';

	try {
		if (rawUrl === '/__pubpub_ark/healthz') {
			const dbOk = await db.ping().catch(() => false);
			res.writeHead(dbOk ? 200 : 503, { 'content-type': 'application/json' });
			res.end(
				JSON.stringify({
					ok: dbOk,
					naan: config.arkNaan,
					autoMint: config.arkAutoMint,
				}),
			);
			return;
		}

		if (rawUrl === '/__pubpub_ark/fix.js') {
			res.writeHead(200, {
				'content-type': 'application/javascript; charset=utf-8',
				'cache-control': 'public, max-age=86400',
			});
			res.end(fixScriptBody);
			return;
		}

		if (req.method === 'GET' || req.method === 'HEAD') {
			const resolved = await resolveArkRequest(rawUrl, db, config);
			if (resolved) {
				if (resolved.status === 301) {
					res.writeHead(301, {
						location: resolved.location,
						'cache-control': 'public, max-age=3600',
					});
					res.end();
					return;
				}
				if (resolved.status === 503) {
					res.writeHead(503, {
						'content-type': resolved.contentType,
						'retry-after': String(resolved.retryAfter),
					});
					res.end(req.method === 'HEAD' ? undefined : resolved.body);
					return;
				}
				const extraHeaders: http.OutgoingHttpHeaders = {
					'content-type': resolved.contentType,
				};
				if (resolved.status === 200 && resolved.canonicalArk) {
					extraHeaders.link = `<${resolved.canonicalArk}>; rel="canonical"`;
				}
				res.writeHead(resolved.status, extraHeaders);
				res.end(req.method === 'HEAD' ? undefined : resolved.body);
				return;
			}
		}

		proxyRequest(req, res);
	} catch (err: any) {
		console.error('[pubpub-ark] Request error:', err?.message || err);
		if (!res.headersSent) {
			res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' });
			res.end('Internal Server Error\n');
		}
	}
});

// Transparent raw WebSocket upgrade tunnel (supports both http: and https: upstreams)
server.on('upgrade', (req, clientSocket, head) => {
	const onConnect = () => {
		const rawHeaders = Object.entries(req.headers)
			.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
			.join('\r\n');
		upstreamSocket.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${rawHeaders}\r\n\r\n`);
		if (head.length > 0) {
			upstreamSocket.write(head);
		}
		upstreamSocket.pipe(clientSocket);
		clientSocket.pipe(upstreamSocket);
	};

	const upstreamSocket = isHttpsUpstream
		? tls.connect(
				{
					port: upstreamPort,
					host: config.upstreamPubPubUrl.hostname,
					servername: config.upstreamPubPubUrl.hostname,
				},
				onConnect,
			)
		: net.connect(upstreamPort, config.upstreamPubPubUrl.hostname, onConnect);

	upstreamSocket.on('error', () => clientSocket.destroy());
	clientSocket.on('error', () => upstreamSocket.destroy());
});

let mintTimer: ReturnType<typeof setInterval> | null = null;
let mintRunning = false;
let consecutiveMintErrors = 0;

const startMinter = () => {
	if (!config.arkAutoMint) {
		console.log('[pubpub-ark] Auto-minting disabled (ARK_AUTO_MINT=false). Resolver + rewriter only.');
		return;
	}

	const tick = async () => {
		if (mintRunning) return;
		mintRunning = true;
		try {
			await runMintCycle(db, config);
			if (consecutiveMintErrors > 0) {
				console.log('[pubpub-ark] Database connection recovered; auto-minter healthy.');
				consecutiveMintErrors = 0;
			}
		} catch (err: any) {
			consecutiveMintErrors += 1;
			if (consecutiveMintErrors <= 3 || consecutiveMintErrors % 10 === 0) {
				console.error(
					`[pubpub-ark] Mint cycle error (attempt ${consecutiveMintErrors}, will retry):`,
					err?.message || err,
				);
			}
		} finally {
			mintRunning = false;
		}
	};

	void tick();
	mintTimer = setInterval(() => void tick(), config.arkPollIntervalSeconds * 1000);
};

server.listen(config.port, () => {
	console.log(
		`[pubpub-ark] Listening on :${config.port} -> ${config.upstreamPubPubUrl.origin} (NAAN ${config.arkNaan}, autoMint=${config.arkAutoMint})`,
	);
	startMinter();
});

const shutdown = async (signal: string) => {
	console.log(`[pubpub-ark] Received ${signal}, shutting down...`);
	if (mintTimer) clearInterval(mintTimer);
	server.close(async () => {
		await db.close();
		process.exit(0);
	});
};

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
