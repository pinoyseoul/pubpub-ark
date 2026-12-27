import type { AppConfig } from './config.js';
import type { PubPubDb, ResolvedWork } from './db.js';

export type ArkInflection = 'redirect' | 'erc' | 'commitment';

export type ParsedArkRequest = {
	naan: string;
	name: string;
	modernArk: string;
	legacyArk: string;
	inflection: ArkInflection;
};

export type ArkResolutionResult =
	| { status: 302; location: string }
	| { status: 200; contentType: string; body: string; canonicalArk?: string }
	| { status: 404; contentType: string; body: string }
	| { status: 503; contentType: string; body: string; retryAfter: number };

/**
 * Parse raw HTTP request URL (req.url) for /ark:<naan>/<name>, /ark:/<naan>/<name>,
 * or percent-encoded /ark%3A<naan>/<name>, detecting ARK specification inflections (?, ?info, ??)
 * before query parsing strips bare ?.
 */
export const parseArkRequestUrl = (rawUrl: string): ParsedArkRequest | null => {
	if (!rawUrl || !/^\/ark(?:%3a|:)\/?/i.test(rawUrl)) {
		return null;
	}

	let inflection: ArkInflection = 'redirect';
	let cleanPath = rawUrl.replace(/^\/ark%3a/i, '/ark:');

	if (cleanPath.endsWith('??')) {
		inflection = 'commitment';
		cleanPath = cleanPath.slice(0, -2);
	} else if (cleanPath.endsWith('?info')) {
		inflection = 'commitment';
		cleanPath = cleanPath.slice(0, -5);
	} else if (cleanPath.endsWith('?')) {
		inflection = 'erc';
		cleanPath = cleanPath.slice(0, -1);
	} else {
		const qIdx = cleanPath.indexOf('?');
		if (qIdx !== -1) {
			cleanPath = cleanPath.slice(0, qIdx);
		}
	}

	const match = cleanPath.match(/^\/ark:\/?(\d+)\/([a-zA-Z0-9_.\-/]+?)\/?$/i);
	if (!match) {
		return null;
	}

	const naan = match[1];
	const name = match[2];
	return {
		naan,
		name,
		modernArk: `ark:${naan}/${name}`,
		legacyArk: `ark:/${naan}/${name}`,
		inflection,
	};
};

export const buildCanonicalTargetUrl = (work: ResolvedWork, baseDomain: string): string => {
	const host = work.domain ? work.domain : `${work.subdomain}.${baseDomain}`;
	if (work.kind === 'pub') {
		return `https://${host}/pub/${work.slug}`;
	}
	return `https://${host}/${work.slug}`;
};

export const formatErcResponse = (work: ResolvedWork, targetUrl: string, modernArk: string): string => {
	const dateSource = work.kind === 'pub' ? work.customPublishedAt || work.createdAt : work.createdAt;
	const whenDate = dateSource ? new Date(dateSource).toISOString().slice(0, 10) : '(:unav)';
	const who = work.publishAs || work.communityTitle || '(:unav)';
	const what = work.title || (work.kind === 'pub' ? 'Untitled Pub' : 'Untitled Collection');

	return [
		'erc:',
		`who: ${who}`,
		`what: ${what}`,
		`when: ${whenDate}`,
		`where: ${targetUrl}`,
		`ark: ${modernArk}`,
	].join('\n');
};

export const formatCommitmentResponse = (
	work: ResolvedWork,
	targetUrl: string,
	naan: string,
	publisherName: string | null,
): string => {
	const steward = publisherName || work.publishAs || work.communityTitle || `NAAN ${naan}`;
	const year = new Date().getUTCFullYear();
	const what =
		work.kind === 'pub'
			? 'Permanent scholarly publication archival and open resolution commitment'
			: 'Permanent scholarly collection archival and open resolution commitment';

	return [
		'erc-support:',
		`who: ${steward} | NAAN ${naan}`,
		`what: ${what}`,
		`when: ${year}`,
		`where: ${targetUrl}`,
		`policy: ${steward} commits to long-term persistence and open resolution of works assigned under NAAN ${naan}.`,
	].join('\n');
};

export const resolveArkRequest = async (
	rawUrl: string,
	db: PubPubDb,
	config: AppConfig,
): Promise<ArkResolutionResult | null> => {
	const parsed = parseArkRequestUrl(rawUrl);
	if (!parsed) {
		return null;
	}

	let work: ResolvedWork | null;
	try {
		work = await db.findWorkByArk(parsed.modernArk, parsed.legacyArk);
	} catch (err: any) {
		console.error('[pubpub-ark] Resolver DB lookup failed:', err?.message || err);
		return {
			status: 503,
			contentType: 'text/plain; charset=utf-8',
			body: 'Service temporarily unavailable while database reconnects.\n',
			retryAfter: 30,
		};
	}

	if (!work) {
		return {
			status: 404,
			contentType: 'text/plain; charset=utf-8',
			body: `ARK not found: ${parsed.modernArk}\n`,
		};
	}

	const targetUrl = buildCanonicalTargetUrl(work, config.baseDomain);

	if (parsed.inflection === 'commitment') {
		return {
			status: 200,
			contentType: 'text/plain; charset=utf-8',
			body: `${formatErcResponse(work, targetUrl, parsed.modernArk)}\n\n${formatCommitmentResponse(work, targetUrl, parsed.naan, config.publisherName)}\n`,
			canonicalArk: `${config.arkResolverBaseUrl}/${parsed.modernArk}`,
		};
	}

	if (parsed.inflection === 'erc') {
		return {
			status: 200,
			contentType: 'text/plain; charset=utf-8',
			body: `${formatErcResponse(work, targetUrl, parsed.modernArk)}\n`,
			canonicalArk: `${config.arkResolverBaseUrl}/${parsed.modernArk}`,
		};
	}

	return {
		status: 302,
		location: targetUrl,
	};
};
