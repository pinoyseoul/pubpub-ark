import assert from 'node:assert/strict';
import test from 'node:test';

import { formatCollectionArk, formatPubArk, isValidArkSyntax } from '../src/minter.js';
import {
	buildCanonicalTargetUrl,
	formatCommitmentResponse,
	formatErcResponse,
	parseArkRequestUrl,
} from '../src/resolver.js';
import { buildClientFixScript, rewritePubPubHtml } from '../src/rewriter.js';

test('parseArkRequestUrl handles modern, legacy, and ARK inflections', () => {
	const r1 = parseArkRequestUrl('/ark:99999/j1abc123');
	assert.equal(r1?.modernArk, 'ark:99999/j1abc123');
	assert.equal(r1?.legacyArk, 'ark:/99999/j1abc123');
	assert.equal(r1?.inflection, 'redirect');

	const r2 = parseArkRequestUrl('/ark:/99999/j1abc123?');
	assert.equal(r2?.inflection, 'erc');

	const r3 = parseArkRequestUrl('/ark:99999/j1abc123?info');
	assert.equal(r3?.inflection, 'commitment');

	const r4 = parseArkRequestUrl('/ark:99999/j1abc123??');
	assert.equal(r4?.inflection, 'commitment');

	const r5 = parseArkRequestUrl('/ark%3A99999/j1abc123');
	assert.equal(r5?.modernArk, 'ark:99999/j1abc123');
	assert.equal(r5?.inflection, 'redirect');

	assert.equal(parseArkRequestUrl('/pub/some-article'), null);
});

test('formatErcResponse and formatCommitmentResponse build valid ERC text', () => {
	const work = {
		kind: 'pub' as const,
		id: '1',
		slug: 'my-paper',
		title: 'Open Scholarship in Practice',
		doi: 'ark:99999/j1my-paper',
		customPublishedAt: new Date('2026-05-01T00:00:00Z'),
		createdAt: new Date('2026-04-01T00:00:00Z'),
		subdomain: 'journal',
		domain: null,
		communityTitle: 'Journal of Open Science',
		publishAs: 'Example University Press',
	};
	const url = buildCanonicalTargetUrl(work, 'press.example.edu');
	assert.equal(url, 'https://journal.press.example.edu/pub/my-paper');

	const erc = formatErcResponse(work, url, 'ark:99999/j1my-paper');
	assert.match(erc, /^erc:\nwho: Example University Press/);
	assert.match(erc, /when: 2026-05-01/);
	assert.match(erc, /ark: ark:99999\/j1my-paper/);

	const commit = formatCommitmentResponse(work, url, '99999', null);
	assert.match(commit, /^erc-support:\nwho: Example University Press \| NAAN 99999/);
});

test('rewritePubPubHtml fixes ARK head meta tags and injects fix.js without touching external DOIs', () => {
	const arkHtml = `<html><head>
<meta name="citation_doi" content="doi:ark:99999/j1test" />
<meta property="dc.identifier" content="doi:ark:99999/j1test" />
<meta property="prism.doi" content="doi:ark:99999/j1test" />
</head><body><div id="root"><a href="https://doi.org/ark:99999/j1test">https://doi.org/ark:99999/j1test</a></div></body></html>`;

	const res = rewritePubPubHtml(arkHtml);
	assert.equal(res.modified, true);
	assert.match(res.body, /<meta name="citation_ark" content="ark:99999\/j1test" \/>/);
	assert.match(res.body, /<meta property="dc\.identifier" content="ark:99999\/j1test" \/>/);
	assert.doesNotMatch(res.body, /prism\.doi/);
	assert.match(res.body, /<script src="\/__pubpub_ark\/fix\.js" defer><\/script><\/body>/);
	// Body inside #root is untouched for zero React hydration mismatch
	assert.match(res.body, /<div id="root"><a href="https:\/\/doi\.org\/ark:99999\/j1test">/);

	const doiHtml = `<html><head><meta name="citation_doi" content="doi:10.1234/abcd" /></head><body></body></html>`;
	const doiRes = rewritePubPubHtml(doiHtml);
	assert.equal(doiRes.modified, false);
	assert.equal(doiRes.body, doiHtml);
});

test('minter formatters, collision fallback, and ARK syntax validator', () => {
	assert.equal(formatPubArk('99999', 'j1', 'abc123'), 'ark:99999/j1abc123');
	assert.equal(formatPubArk('99999', 'j1', 'abc123', 'f09a'), 'ark:99999/j1abc123-f09a');
	assert.equal(formatCollectionArk('99999', 'c1', 'press', 'vol-1'), 'ark:99999/c1.press.vol-1');
	assert.equal(formatCollectionArk('99999', 'c1', 'press', 'vol-1', '12ab'), 'ark:99999/c1.press.vol-1-12ab');
	assert.equal(isValidArkSyntax('ark:99999/j1abc123'), true);
	assert.equal(isValidArkSyntax('10.1234/abcd'), false);
	assert.match(buildClientFixScript('https://n2t.net'), /https:\/\/n2t\.net/);
});
