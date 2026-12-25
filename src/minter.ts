import type { AppConfig } from './config.js';
import type { PubPubDb } from './db.js';

export type MintSummary = {
	pubsChecked: number;
	pubsMinted: number;
	collectionsChecked: number;
	collectionsMinted: number;
	skippedCollisions: number;
};

export const formatPubArk = (
	naan: string,
	shoulder: string,
	slug: string,
	collisionSuffix?: string,
): string => {
	const base = `ark:${naan}/${shoulder}${slug}`;
	return (collisionSuffix ? `${base}-${collisionSuffix}` : base).toLowerCase();
};

export const formatCollectionArk = (
	naan: string,
	shoulder: string,
	subdomain: string,
	slug: string,
	collisionSuffix?: string,
): string => {
	const base = `ark:${naan}/${shoulder}.${subdomain}.${slug}`;
	return (collisionSuffix ? `${base}-${collisionSuffix}` : base).toLowerCase();
};

export const isValidArkSyntax = (value: string): boolean =>
	/^ark:\/?\d+\/[a-zA-Z0-9_.\-/]+$/i.test(value.trim());

export const runMintCycle = async (
	db: PubPubDb,
	config: AppConfig,
	options: { dryRun?: boolean; limit?: number } = {},
): Promise<MintSummary> => {
	const dryRun = options.dryRun ?? false;
	const limit = options.limit ?? 100;

	const summary: MintSummary = {
		pubsChecked: 0,
		pubsMinted: 0,
		collectionsChecked: 0,
		collectionsMinted: 0,
		skippedCollisions: 0,
	};

	const pubs = await db.findUnmintedReleasedPubs(limit);
	summary.pubsChecked = pubs.length;

	for (const pub of pubs) {
		let ark = formatPubArk(config.arkNaan, config.arkPubShoulder, pub.slug);
		if (await db.arkExists(ark)) {
			// Self-healing fallback: append deterministic 4-char ID suffix on cross-community slug collision
			const fallbackArk = formatPubArk(
				config.arkNaan,
				config.arkPubShoulder,
				pub.slug,
				pub.id.replace(/-/g, '').slice(0, 4),
			);
			if (await db.arkExists(fallbackArk)) {
				summary.skippedCollisions += 1;
				console.warn(`[pubpub-ark] Skipping Pub ${pub.id} (${pub.slug}): collision on ${ark} and ${fallbackArk}`);
				continue;
			}
			ark = fallbackArk;
		}
		if (dryRun) {
			console.log(`[pubpub-ark] [dry-run] Would mint Pub ${pub.slug} -> ${ark}`);
			summary.pubsMinted += 1;
			continue;
		}
		const updated = await db.assignPubArk(pub.id, ark);
		if (updated) {
			summary.pubsMinted += 1;
			console.log(`[pubpub-ark] Minted Pub ${pub.slug} -> ${ark}`);
		}
	}

	const collections = await db.findUnmintedPublicCollections(limit);
	summary.collectionsChecked = collections.length;

	for (const col of collections) {
		let ark = formatCollectionArk(
			config.arkNaan,
			config.arkCollectionShoulder,
			col.subdomain,
			col.slug,
		);
		if (await db.arkExists(ark)) {
			const fallbackArk = formatCollectionArk(
				config.arkNaan,
				config.arkCollectionShoulder,
				col.subdomain,
				col.slug,
				col.id.replace(/-/g, '').slice(0, 4),
			);
			if (await db.arkExists(fallbackArk)) {
				summary.skippedCollisions += 1;
				console.warn(
					`[pubpub-ark] Skipping Collection ${col.id} (${col.slug}): collision on ${ark} and ${fallbackArk}`,
				);
				continue;
			}
			ark = fallbackArk;
		}
		if (dryRun) {
			console.log(`[pubpub-ark] [dry-run] Would mint Collection ${col.slug} -> ${ark}`);
			summary.collectionsMinted += 1;
			continue;
		}
		const updated = await db.assignCollectionArk(col.id, ark);
		if (updated) {
			summary.collectionsMinted += 1;
			console.log(`[pubpub-ark] Minted Collection ${col.slug} -> ${ark}`);
		}
	}

	return summary;
};
