import { loadConfig } from './config.js';
import { PubPubDb } from './db.js';
import { isValidArkSyntax, runMintCycle } from './minter.js';

const args = process.argv.slice(2);
const hasFlag = (flag: string) => args.includes(flag);
const getFlagValue = (flag: string): string | undefined => {
	const idx = args.indexOf(flag);
	return idx !== -1 ? args[idx + 1] : undefined;
};

const main = async () => {
	const config = loadConfig();
	const db = new PubPubDb(config.databaseUrl);

	try {
		if (hasFlag('--check')) {
			const dbOk = await db.ping();
			let upstreamOk = false;
			try {
				const res = await fetch(new URL('/api/health', config.upstreamPubPubUrl), {
					signal: AbortSignal.timeout(5000),
				});
				upstreamOk = res.status < 500;
			} catch {
				upstreamOk = false;
			}
			console.log(
				JSON.stringify(
					{
						dbOk,
						upstreamOk,
						arkNaan: config.arkNaan,
						baseDomain: config.baseDomain,
						autoMint: config.arkAutoMint,
					},
					null,
					2,
				),
			);
			process.exitCode = dbOk ? 0 : 1;
			return;
		}

		if (hasFlag('--backfill')) {
			const dryRun = hasFlag('--dry-run');
			const limit = Number(getFlagValue('--limit') ?? 500);
			const summary = await runMintCycle(db, config, { dryRun, limit });
			console.log(JSON.stringify({ dryRun, ...summary }, null, 2));
			return;
		}

		if (hasFlag('--audit')) {
			const rows = await db.listAllArks();
			const invalid: typeof rows = [];
			const seen = new Map<string, string>();
			const duplicates: Array<{ ark: string; first: string; second: string }> = [];

			for (const row of rows) {
				if (!isValidArkSyntax(row.doi)) {
					invalid.push(row);
				}
				const norm = row.doi.trim().replace(/^ark:\//i, 'ark:').toLowerCase();
				const ref = `${row.kind}:${row.id}`;
				if (seen.has(norm)) {
					duplicates.push({ ark: norm, first: seen.get(norm)!, second: ref });
				} else {
					seen.set(norm, ref);
				}
			}

			console.log(
				JSON.stringify(
					{
						totalArks: rows.length,
						invalidCount: invalid.length,
						duplicateCount: duplicates.length,
						invalid,
						duplicates,
					},
					null,
					2,
				),
			);
			process.exitCode = invalid.length === 0 && duplicates.length === 0 ? 0 : 1;
			return;
		}

		console.log(`Usage:
  node dist/cli.js --check
  node dist/cli.js --backfill [--dry-run] [--limit 500]
  node dist/cli.js --audit`);
	} finally {
		await db.close();
	}
};

main().catch((err) => {
	console.error('[pubpub-ark-cli] Error:', err?.message || err);
	process.exit(1);
});
