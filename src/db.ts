import pg from 'pg';

const { Pool } = pg;

export type ResolvedPub = {
	kind: 'pub';
	id: string;
	slug: string;
	title: string;
	doi: string;
	customPublishedAt: Date | null;
	createdAt: Date;
	subdomain: string;
	domain: string | null;
	communityTitle: string | null;
	publishAs: string | null;
};

export type ResolvedCollection = {
	kind: 'collection';
	id: string;
	slug: string;
	title: string;
	doi: string;
	createdAt: Date;
	subdomain: string;
	domain: string | null;
	communityTitle: string | null;
	publishAs: string | null;
};

export type ResolvedWork = ResolvedPub | ResolvedCollection;

export type UnmintedPub = {
	id: string;
	slug: string;
	subdomain: string;
};

export type UnmintedCollection = {
	id: string;
	slug: string;
	subdomain: string;
};

export class PubPubDb {
	private pool: pg.Pool;

	constructor(databaseUrl: string) {
		this.pool = new Pool({
			connectionString: databaseUrl,
			max: 10,
			idleTimeoutMillis: 30_000,
			connectionTimeoutMillis: 5_000,
		});
		// Self-healing: prevent unhandled error events on idle clients from crashing the proxy on DB restarts
		this.pool.on('error', (err) => {
			console.error('[pubpub-ark] Idle PostgreSQL client error (pool will reconnect):', err.message);
		});
	}

	async ping(): Promise<boolean> {
		const res = await this.pool.query('SELECT 1 AS ok');
		return res.rows[0]?.ok === 1;
	}

	async findWorkByArk(modernArk: string, legacyArk: string): Promise<ResolvedWork | null> {
		const pubRes = await this.pool.query(
			`SELECT p.id, p.slug, p.title, p.doi, p."customPublishedAt", p."createdAt",
			        c.subdomain, c.domain, c.title AS "communityTitle", c."publishAs"
			 FROM "Pubs" p
			 JOIN "Communities" c ON c.id = p."communityId"
			 WHERE LOWER(p.doi) = LOWER($1) OR LOWER(p.doi) = LOWER($2)
			 LIMIT 1`,
			[modernArk, legacyArk],
		);

		if (pubRes.rows[0]) {
			return { kind: 'pub', ...pubRes.rows[0] };
		}

		const colRes = await this.pool.query(
			`SELECT col.id, col.slug, col.title, col.doi, col."createdAt",
			        c.subdomain, c.domain, c.title AS "communityTitle", c."publishAs"
			 FROM "Collections" col
			 JOIN "Communities" c ON c.id = col."communityId"
			 WHERE LOWER(col.doi) = LOWER($1)
			    OR LOWER(col.doi) = LOWER($2)
			    OR LOWER(col.metadata->>'doi') = LOWER($1)
			    OR LOWER(col.metadata->>'doi') = LOWER($2)
			 LIMIT 1`,
			[modernArk, legacyArk],
		);

		if (colRes.rows[0]) {
			return { kind: 'collection', ...colRes.rows[0] };
		}

		return null;
	}

	async arkExists(ark: string): Promise<boolean> {
		const legacy = ark.replace(/^ark:/i, 'ark:/');
		const res = await this.pool.query(
			`SELECT 1 FROM "Pubs" WHERE LOWER(doi) = LOWER($1) OR LOWER(doi) = LOWER($2)
			 UNION ALL
			 SELECT 1 FROM "Collections"
			 WHERE LOWER(doi) = LOWER($1) OR LOWER(doi) = LOWER($2)
			    OR LOWER(metadata->>'doi') = LOWER($1) OR LOWER(metadata->>'doi') = LOWER($2)
			 LIMIT 1`,
			[ark, legacy],
		);
		return res.rows.length > 0;
	}

	async findUnmintedReleasedPubs(limit = 100): Promise<UnmintedPub[]> {
		const res = await this.pool.query(
			`SELECT p.id, p.slug, c.subdomain
			 FROM "Pubs" p
			 JOIN "Communities" c ON c.id = p."communityId"
			 WHERE p.doi IS NULL
			   AND EXISTS (SELECT 1 FROM "Releases" r WHERE r."pubId" = p.id)
			 ORDER BY p."createdAt" ASC
			 LIMIT $1`,
			[limit],
		);
		return res.rows;
	}

	async assignPubArk(pubId: string, ark: string): Promise<boolean> {
		const res = await this.pool.query(
			`UPDATE "Pubs"
			 SET doi = $2, "updatedAt" = NOW()
			 WHERE id = $1 AND doi IS NULL
			 RETURNING id`,
			[pubId, ark],
		);
		return res.rows.length === 1;
	}

	async findUnmintedPublicCollections(limit = 100): Promise<UnmintedCollection[]> {
		const res = await this.pool.query(
			`SELECT col.id, col.slug, c.subdomain
			 FROM "Collections" col
			 JOIN "Communities" c ON c.id = col."communityId"
			 WHERE col.doi IS NULL
			   AND (col.metadata->>'doi' IS NULL OR col.metadata->>'doi' = '')
			   AND col."isPublic" = true
			   AND col.kind <> 'tag'
			 ORDER BY col."createdAt" ASC
			 LIMIT $1`,
			[limit],
		);
		return res.rows;
	}

	async assignCollectionArk(collectionId: string, ark: string): Promise<boolean> {
		const res = await this.pool.query(
			`UPDATE "Collections"
			 SET doi = $2, "updatedAt" = NOW()
			 WHERE id = $1 AND doi IS NULL
			 RETURNING id`,
			[collectionId, ark],
		);
		return res.rows.length === 1;
	}

	async listAllArks(): Promise<Array<{ kind: 'pub' | 'collection'; id: string; slug: string; doi: string }>> {
		const res = await this.pool.query(
			`SELECT 'pub' AS kind, id, slug, doi FROM "Pubs" WHERE doi ILIKE 'ark:%'
			 UNION ALL
			 SELECT 'collection' AS kind, id, slug, doi FROM "Collections" WHERE doi ILIKE 'ark:%'`,
		);
		return res.rows;
	}

	async close(): Promise<void> {
		await this.pool.end();
	}
}
