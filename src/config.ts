export type AppConfig = {
	port: number;
	upstreamPubPubUrl: URL;
	databaseUrl: string;
	arkNaan: string;
	arkPubShoulder: string;
	arkCollectionShoulder: string;
	arkResolverBaseUrl: string;
	baseDomain: string;
	publisherName: string | null;
	arkAutoMint: boolean;
	arkPollIntervalSeconds: number;
};

const requireEnv = (name: string): string => {
	const val = process.env[name]?.trim();
	if (!val) {
		throw new Error(`Missing required environment variable: ${name}`);
	}
	return val;
};

const parseBool = (val: string | undefined, defaultVal: boolean): boolean => {
	if (val === undefined || val.trim() === '') return defaultVal;
	return ['1', 'true', 'yes', 'on'].includes(val.trim().toLowerCase());
};

export const loadConfig = (): AppConfig => {
	const rawUpstream = process.env.UPSTREAM_PUBPUB_URL?.trim() || 'http://pubpub:3000';
	let upstreamPubPubUrl: URL;
	try {
		upstreamPubPubUrl = new URL(rawUpstream);
	} catch {
		throw new Error(`Invalid UPSTREAM_PUBPUB_URL: ${rawUpstream}`);
	}

	const databaseUrl = requireEnv('DATABASE_URL');

	const rawNaan = requireEnv('ARK_NAAN').replace(/^ark:\/?/i, '');
	if (!/^\d{5,9}$/.test(rawNaan)) {
		throw new Error(`Invalid ARK_NAAN "${rawNaan}": expected 5-9 digits (e.g. 99999)`);
	}

	const baseDomain = requireEnv('BASE_DOMAIN').toLowerCase().replace(/^https?:\/\//, '').replace(/\/+$/, '');
	const arkPubShoulder = (process.env.ARK_PUB_SHOULDER?.trim() || 'j1').replace(/^\/+|\/+$/g, '');
	const arkCollectionShoulder = (process.env.ARK_COLLECTION_SHOULDER?.trim() || 'c1').replace(/^\/+|\/+$/g, '');
	const arkResolverBaseUrl = (process.env.ARK_RESOLVER_BASE_URL?.trim() || 'https://n2t.net').replace(/\/+$/, '');
	const publisherName = process.env.PUBLISHER_NAME?.trim() || null;
	const arkAutoMint = parseBool(process.env.ARK_AUTO_MINT, true);

	const port = Number(process.env.PORT ?? 8080);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new Error(`Invalid PORT: ${process.env.PORT}`);
	}

	const arkPollIntervalSeconds = Number(process.env.ARK_POLL_INTERVAL_SECONDS ?? 60);
	if (!Number.isFinite(arkPollIntervalSeconds) || arkPollIntervalSeconds < 5) {
		throw new Error(`Invalid ARK_POLL_INTERVAL_SECONDS: ${process.env.ARK_POLL_INTERVAL_SECONDS}`);
	}

	return {
		port,
		upstreamPubPubUrl,
		databaseUrl,
		arkNaan: rawNaan,
		arkPubShoulder,
		arkCollectionShoulder,
		arkResolverBaseUrl,
		baseDomain,
		publisherName,
		arkAutoMint,
		arkPollIntervalSeconds,
	};
};
