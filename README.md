# pubpub-ark

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25638353.svg)](https://doi.org/10.5281/zenodo.25638353)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-24-green.svg)](Dockerfile)

A plugin enabling native **Archival Resource Key (ARK)** persistent identifiers on self-hosted **MIT PubPub** instances without modifying or rebuilding PubPub's core code.

## Overview

Stock MIT PubPub is built around paid Crossref and DataCite memberships to mint persistent identifiers. Many university presses, Diamond Open Access journals, and institutional libraries already hold (or can register for free at [arks.org](https://arks.org)) an ARK Name Assigning Authority Number (NAAN) and want zero-marginal-cost persistent identifiers without maintaining a PubPub fork.

`pubpub-ark` sits cleanly in front of an existing PubPub container and provides:

* **Zero Core Modifications**: Runs as a ~60 MB sidecar container alongside your existing PubPub image.
* **Automatic ARK Minting**: Assigns ARKs under your NAAN and opaque shoulder (e.g. `j1`, `c1`) to newly released Pubs and public Collections, without ever overwriting existing external DOIs (`10.xxxx`) or manual identifiers.
* **ARK Resolution & Inflections**: Resolves `/ark:<naan>/...` with `301` redirects to canonical URLs, plus `?` / `?info` (ERC metadata) and `??` (persistence commitment) inflections per the ARK specification (`draft-kunze-ark`) for [N2T.net](https://n2t.net) longest-prefix matching.
* **Modern-Form & Classic-Form Dual Resolution**: Emits Modern-Form ARKs (`ark:99999/...`) while seamlessly resolving legacy Classic-Form (`ark:/99999/...`) and percent-encoded (`ark%3A99999/...`) requests.
* **Stock PubPub Link Compatibility**: Fixes stock PubPub's hardcoded `https://doi.org/ark:...` links and `citation_doi` tags so ARK links resolve properly via `https://n2t.net/ark:...` without forking PubPub.

## Architecture

```mermaid
flowchart LR
    USER["Reader / N2T.net"]
    PROXY["Reverse Proxy<br/>(Nginx / Traefik / Cloudflare)"]
    ARK["pubpub-ark (:8080)<br/>1. /ark:* Resolver (301, ?, ??)<br/>2. HTML Meta + Link Fix<br/>3. Auto-Minter for New Releases"]
    PUB["Existing Stock PubPub (:3000)"]
    DB["PubPub PostgreSQL"]

    USER --> PROXY --> ARK
    ARK -->|"/ark:<naan>/..."| DB
    ARK -->|"All other HTTP + WebSockets"| PUB
    PUB -->|"HTML containing ark:"| ARK
    ARK -.->|"Assign ARK if doi IS NULL"| DB
```

### What Changes vs. What Stays Untouched

| Handled by `pubpub-ark` | Passes Through Untouched |
| :--- | :--- |
| `/ark:<naan>/...` (`301`, `?`, `?info`, `??`) | PubPub sessions (`__Host-pubpub`), `Origin`, and `Set-Cookie` headers |
| `<head>` meta tags (`citation_ark`, `dc.identifier`) for ARKs | External `10.xxxx` DOIs in `<head>`, UI, and citations |
| Clickable `doi.org/ark:` → `n2t.net/ark:` links (`/__pubpub_ark/fix.js`) | WebSockets (collaborative editor), `/api/*`, uploads, and static assets |
| Atomic ARK assignment (`WHERE doi IS NULL`) for new releases | Drafts, private Pubs, and existing manual identifiers |

## Quick Start

### 1. Register a Free ARK NAAN

Request a free 5-digit NAAN at [arks.org](https://arks.org). In your NAAN record for N2T.net global resolution, set your target redirect rule to:

```text
https://<your-pubpub-domain>/ark:<YOUR_NAAN>/$id
```

### 2. Add `pubpub-ark` to Docker Compose

Copy `.env.example` to `.env`, set `ARK_NAAN`, `BASE_DOMAIN`, `UPSTREAM_PUBPUB_URL`, and `DATABASE_URL`, and start the sidecar using [`docker-compose.example.yml`](docker-compose.example.yml).

### 3. Point Your Reverse Proxy to `pubpub-ark:8080`

Route traffic to `pubpub-ark:8080` instead of `pubpub:3000` (example Nginx snippet):

```nginx
location / {
    proxy_pass http://pubpub-ark:8080;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

## Configuration Reference

| Environment Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `UPSTREAM_PUBPUB_URL` | Yes | `http://pubpub:3000` | Internal URL of your existing PubPub container (`http:` or `https:`) |
| `DATABASE_URL` | Yes | — | PubPub PostgreSQL connection string |
| `ARK_NAAN` | Yes | — | Your 5-digit institutional NAAN from `arks.org` (e.g. `99999`) |
| `BASE_DOMAIN` | Yes | — | Base domain of your PubPub instance (e.g. `press.example.edu`) |
| `ARK_PUB_SHOULDER` | No | `j1` | Reserved opaque shoulder prefix for Pubs |
| `ARK_COLLECTION_SHOULDER` | No | `c1` | Reserved opaque shoulder prefix for Collections |
| `ARK_RESOLVER_BASE_URL` | No | `https://n2t.net` | ARK resolver base URL |
| `PUBLISHER_NAME` | No | *(community title)* | Organization name shown in `??` persistence commitment |
| `ARK_AUTO_MINT` | No | `true` | Auto-mint ARKs for newly released Pubs and public Collections |
| `ARK_POLL_INTERVAL_SECONDS` | No | `60` | Auto-minter polling interval in seconds |
| `PORT` | No | `8080` | Port `pubpub-ark` listens on |

> [!TIP]
> **Read-Only Postgres Mode**: If you assign ARKs manually or via CLI rather than auto-minting, set `ARK_AUTO_MINT=false` and connect with a read-only Postgres role:
> `GRANT SELECT ON "Pubs", "Collections", "Communities", "Releases" TO pubpub_ark_ro;`

## Modern-Form vs. Classic-Form ARKs

Per the [ARK Alliance July 2025 documentation update](https://arks.org/news/2025-07-28-documentation-change-from-classic-to-modern-arks/), `pubpub-ark` emits **Modern-Form ARKs** (`ark:99999/...`, resolving via `https://n2t.net/ark:...`) without a slash after `ark:`. To guarantee permanent interoperability, the resolver supports dual-resolution for legacy **Classic-Form ARKs** (`ark:/99999/...`) and percent-encoded paths (`ark%3A99999/...`).

## Admin CLI

```bash
# 1. Verify database, upstream PubPub, and NAAN configuration
docker exec pubpub-ark node dist/src/cli.js --check

# 2. Preview or backfill ARKs for existing released Pubs and public Collections
docker exec pubpub-ark node dist/src/cli.js --backfill --dry-run
docker exec pubpub-ark node dist/src/cli.js --backfill --limit 500

# 3. Audit all stored ARKs for ARK specification syntax or duplicates
docker exec pubpub-ark node dist/src/cli.js --audit
```

## Notes & Limitations

* Existing DOIs (`10.xxxx`) and manually entered identifiers are never overwritten.
* If a Pub or Collection slug collides with an existing ARK, the auto-minter appends a deterministic 4-character ID suffix (`ark:<naan>/<shoulder><slug>-<id4>`) instead of failing.
* If PostgreSQL restarts transiently, the sidecar recovers automatically, returns `503 Retry-After: 30` on `/ark:*`, and keeps proxying PubPub pages without crashing.
* Downloaded Pandoc/BibTeX/RIS export files generated by PubPub's background worker are not rewritten by the HTTP proxy.
* Healthcheck endpoint: `GET /__pubpub_ark/healthz`.

## Institutional Background

Engineered by [OBRA Incorporated](https://obra.openscience.ph) as part of the **[OpenScience.ph](https://journals.openscience.ph)** open scholarly infrastructure.

## License

Apache License, Version 2.0. See [LICENSE](LICENSE).
