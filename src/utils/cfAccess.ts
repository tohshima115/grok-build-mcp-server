/**
 * Cloudflare Access JWT verification for HTTP mode.
 *
 * Enabled only when CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are both set.
 * Each request must carry a Cf-Access-Jwt-Assertion header signed by the
 * team's Access keys (RS256), issued for the configured application audience,
 * and naming an email in CF_ACCESS_ALLOWED_EMAILS. With an empty allow list
 * every request is refused.
 *
 * This is the only authentication the server does: it deliberately asks for
 * no API key or Authorization header of its own, so it sits behind Access (or
 * an MCP portal in front of Access) without a second, conflicting credential.
 */

import { JsonWebKey, KeyObject, createPublicKey, verify } from 'crypto';
import { CF_ACCESS } from '../constants.js';
import { Logger } from './logger.js';

export interface AccessConfig {
  /** e.g. myteam.cloudflareaccess.com (no scheme, no trailing slash) */
  teamDomain: string;
  issuer: string;
  certsUrl: string;
  audience: string;
  allowedEmails: Set<string>;
}

export type AccessResult =
  | { ok: true; email: string }
  | { ok: false; reason: string };

/** Accepts "myteam", "myteam.cloudflareaccess.com" or a full https URL. */
function normalizeTeamDomain(raw: string): string {
  let domain = raw.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (domain && !domain.includes('.')) {
    domain = `${domain}.cloudflareaccess.com`;
  }
  return domain.toLowerCase();
}

function parseEmails(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? '')
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Read the Access settings from the environment. Returns null when the check
 * is off (either variable missing), which is meant for local development on
 * 127.0.0.1 only.
 */
export function loadAccessConfig(): AccessConfig | null {
  const teamRaw = process.env.CF_ACCESS_TEAM_DOMAIN?.trim();
  const audience = process.env.CF_ACCESS_AUD?.trim();
  if (!teamRaw || !audience) return null;

  const teamDomain = normalizeTeamDomain(teamRaw);
  const config: AccessConfig = {
    teamDomain,
    issuer: `https://${teamDomain}`,
    certsUrl: `https://${teamDomain}${CF_ACCESS.CERTS_PATH}`,
    audience,
    allowedEmails: parseEmails(process.env.CF_ACCESS_ALLOWED_EMAILS),
  };
  if (config.allowedEmails.size === 0) {
    Logger.warn(
      'CF_ACCESS_ALLOWED_EMAILS is empty: every request will be refused.'
    );
  }
  return config;
}

// ---------------------------------------------------------------------------
// Signing keys (JWKS), cached per process
// ---------------------------------------------------------------------------

interface KeyCache {
  keys: Map<string, KeyObject>;
  fetchedAt: number;
}

let cache: KeyCache | undefined;
let inflight: Promise<KeyCache> | undefined;

async function fetchKeys(certsUrl: string): Promise<KeyCache> {
  const res = await fetch(certsUrl, {
    signal: AbortSignal.timeout(CF_ACCESS.CERTS_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Access certs fetch failed: HTTP ${res.status}`);
  }
  const body = (await res.json()) as { keys?: Array<Record<string, unknown>> };
  const keys = new Map<string, KeyObject>();
  for (const jwk of body.keys ?? []) {
    if (typeof jwk.kid !== 'string' || jwk.kty !== 'RSA') continue;
    try {
      keys.set(
        jwk.kid,
        createPublicKey({ key: jwk as JsonWebKey, format: 'jwk' })
      );
    } catch {
      /* skip malformed key */
    }
  }
  if (keys.size === 0) throw new Error('Access certs contained no RSA keys');
  return { keys, fetchedAt: Date.now() };
}

function refreshKeys(certsUrl: string): Promise<KeyCache> {
  if (!inflight) {
    inflight = fetchKeys(certsUrl)
      .then((fresh) => {
        cache = fresh;
        return fresh;
      })
      .finally(() => {
        inflight = undefined;
      });
  }
  return inflight;
}

async function getKey(
  config: AccessConfig,
  kid: string
): Promise<KeyObject | undefined> {
  const now = Date.now();
  if (!cache || now - cache.fetchedAt > CF_ACCESS.CERTS_TTL_MS) {
    await refreshKeys(config.certsUrl);
  } else if (
    !cache.keys.has(kid) &&
    now - cache.fetchedAt > CF_ACCESS.CERTS_REFETCH_MIN_MS
  ) {
    // Keys rotate; an unknown kid may be a new key. Rate-limited so forged
    // tokens cannot make us hammer the certs endpoint.
    await refreshKeys(config.certsUrl);
  }
  return cache?.keys.get(kid);
}

// ---------------------------------------------------------------------------
// Token check
// ---------------------------------------------------------------------------

function decodeJson(segment: string): Record<string, unknown> {
  const parsed = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('not an object');
  }
  return parsed as Record<string, unknown>;
}

export async function verifyAccessToken(
  config: AccessConfig,
  token: string | undefined
): Promise<AccessResult> {
  if (!token) return { ok: false, reason: 'missing Cf-Access-Jwt-Assertion' };

  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'malformed token' };
  const [headerB64, payloadB64, signatureB64] = parts;

  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = decodeJson(headerB64);
    payload = decodeJson(payloadB64);
  } catch {
    return { ok: false, reason: 'malformed token' };
  }

  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    return { ok: false, reason: 'unsupported token algorithm' };
  }

  let key: KeyObject | undefined;
  try {
    key = await getKey(config, header.kid);
  } catch (error) {
    Logger.error('Could not load Cloudflare Access keys:', error);
    return { ok: false, reason: 'signing keys unavailable' };
  }
  if (!key) return { ok: false, reason: 'unknown signing key' };

  const signed = verify(
    'RSA-SHA256',
    Buffer.from(`${headerB64}.${payloadB64}`),
    key,
    Buffer.from(signatureB64, 'base64url')
  );
  if (!signed) return { ok: false, reason: 'bad signature' };

  const now = Math.floor(Date.now() / 1000);
  const skew = CF_ACCESS.CLOCK_SKEW_SECONDS;
  if (typeof payload.exp !== 'number' || payload.exp + skew < now) {
    return { ok: false, reason: 'token expired' };
  }
  if (typeof payload.nbf === 'number' && payload.nbf - skew > now) {
    return { ok: false, reason: 'token not yet valid' };
  }
  if (payload.iss !== config.issuer) {
    return { ok: false, reason: 'wrong issuer' };
  }
  const aud = payload.aud;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.includes(config.audience)) {
    return { ok: false, reason: 'wrong audience' };
  }

  const email =
    typeof payload.email === 'string' ? payload.email.toLowerCase() : '';
  if (!email) return { ok: false, reason: 'token has no email' };
  if (!config.allowedEmails.has(email)) {
    return { ok: false, reason: 'email not allowed' };
  }
  return { ok: true, email };
}
