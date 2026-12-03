/**
 * Dual-Rail Permissionless Solana Payment Gate + Credit Pack API Keys:
 *   Rail A: PayAI x402 v2 Facilitator (`PAYMENT-SIGNATURE` / `X-PAYMENT`, secondary fallback Dexter)
 *           with dynamic `/supported` feePayer lookup and dynamic on-chain USDC ATA gating.
 *   Rail B: Direct On-Chain Solana Mainnet Tx-Proof (`X-Solana-Tx`) via JSON-RPC `getTransaction`
 *           supporting native SOL (cached live SOL/USD with 5% tolerance), SPL USDT, and SPL USDC.
 *   Rail C: Durable KV-backed API Keys (`X-API-Key` / `Authorization: Bearer <key>`) redeemed via `POST /v1/keys/redeem`.
 *
 * 100% Web Standards (zero Node-only Buffer/crypto imports) — compatible with Cloudflare Workers and Node 20+.
 */

export const DEFAULT_SOLANA_RPC_URL = "https://solana-rpc.publicnode.com";
export const DEFAULT_SOLANA_FALLBACK_RPCS = [
  "https://solana-rpc.publicnode.com",
  "https://api.mainnet-beta.solana.com",
];
export const DEFAULT_RECIPIENT_WALLET = "CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt";
export const DEFAULT_USDT_ATA = "B3wn5B19BwAyV2Zeimb5nQKNEHqyzeebJ5WbG12AanTo";
export const DEFAULT_USDT_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB";
export const DEFAULT_USDC_ATA = "B1vzGkmrQSQhEBb9HBsuC7DpcwdeXUZLVZZYZd8kBjQr";
export const DEFAULT_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const DEFAULT_X402_NETWORK = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
export const DEFAULT_X402_FACILITATOR_URL = "https://facilitator.payai.network";
export const DEFAULT_X402_FALLBACK_FACILITATOR_URL = "https://x402.dexter.cash";
export const DEFAULT_PAYAI_FEE_PAYER = "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww";
export const DEFAULT_DEXTER_FEE_PAYER = "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8";
export const DEFAULT_FALLBACK_SOL_USD_PRICE = 75;
export const USDC_ATA_RENT_DISCLOSURE =
  "First USDC payment to this wallet may require ~0.00149 SOL refundable token-account rent funded by sender plus network fees; SOL and USDT require no new recipient account.";

const ATA_CACHE_TTL_SECONDS = 300; // 5 min
const SOL_PRICE_CACHE_TTL_SECONDS = 300; // 5 min
const SUPPORTED_CACHE_TTL_SECONDS = 900; // 15 min

const SOLANA_MEMO_PROGRAMS = new Set([
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
  "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
]);

const BASE58_SIG_RE = /^[1-9A-HJ-NP-Za-km-z]{64,90}$/;

export const CREDIT_PACK_TIERS = {
  delta_pack_5: {
    id: "delta_pack_5",
    name: "Crypto-ETF Filing Delta Pack ($5)",
    usd: 5.0,
    usdStr: "5.00",
    atomic6: 5_000_000n,
    calls: 100,
    durationDays: null,
    exports: true,
    snapshotPack: false,
    filingDeltaPack: true,
    cryptoEtf: true,
    description:
      "Full 20-business-day SEC Crypto-ETF & Treasury Filing Delta Pack (JSONL + SHA-256 manifest) + 100 paid API/MCP calls.",
  },
  starter: {
    id: "starter",
    name: "Starter Pack",
    usd: 2.0,
    usdStr: "2.00",
    atomic6: 2_000_000n,
    calls: 50,
    durationDays: null,
    exports: false,
    snapshotPack: false,
    filingDeltaPack: false,
    cryptoEtf: true,
    description: "50 paid API/MCP calls across Form D and Crypto-ETF endpoints.",
  },
  builder: {
    id: "builder",
    name: "Builder Pack",
    usd: 10.0,
    usdStr: "10.00",
    atomic6: 10_000_000n,
    calls: 500,
    durationDays: null,
    exports: true,
    snapshotPack: false,
    filingDeltaPack: true,
    cryptoEtf: true,
    description: "500 paid API/MCP calls + CSV/JSONL exports + Crypto-ETF Filing Delta Pack access.",
  },
  snapshot_90d: {
    id: "snapshot_90d",
    name: "90-Day Operating-Startup Snapshot Pack",
    usd: 15.0,
    usdStr: "15.00",
    atomic6: 15_000_000n,
    calls: 100,
    durationDays: null,
    exports: true,
    snapshotPack: true,
    filingDeltaPack: true,
    cryptoEtf: true,
    description: "Instant 90-day Operating-Startup Form D Snapshot Pack (JSONL & CSV) + 100 API calls.",
  },
  pro_30d: {
    id: "pro_30d",
    name: "30-Day Pro Pass",
    usd: 25.0,
    usdStr: "25.00",
    atomic6: 25_000_000n,
    calls: 5000,
    durationDays: 30,
    exports: true,
    snapshotPack: true,
    filingDeltaPack: true,
    cryptoEtf: true,
    description: "30-day Pro pass: 5,000 calls + 90-day Snapshot packs + Crypto-ETF feed.",
  },
};

export function encodeBase64Utf8(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function decodeBase64Utf8(b64) {
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const hashBuf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hashBuf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function usdToAtomic6(usdAmount) {
  const num = Number(usdAmount);
  if (!Number.isFinite(num) || num <= 0) {
    throw new Error(`Invalid USD price: ${usdAmount}`);
  }
  return BigInt(Math.round(num * 1_000_000));
}

export function formatAtomic(atomic, decimals) {
  const sign = atomic < 0n ? "-" : "";
  const abs = atomic < 0n ? -atomic : atomic;
  const str = abs.toString().padStart(decimals + 1, "0");
  const whole = str.slice(0, -decimals);
  const frac = str.slice(-decimals).replace(/0+$/, "");
  return frac ? `${sign}${whole}.${frac}` : `${sign}${whole}`;
}

export function getCacheKv(env = {}) {
  return env.FORMD_SEC_CACHE_KV || env.SEC_CACHE_KV || null;
}

export function getApiKeysKv(env = {}) {
  return env.FORMD_API_KEYS_KV || env.API_KEYS_KV || null;
}

export function getPaymentConfig(env = {}) {
  const priceFilingsUsd = String(env.PRICE_FILINGS_USD || "0.05");
  const priceCompanyUsd = String(env.PRICE_COMPANY_USD || "0.05");
  const priceCryptoEtfUsd = String(env.PRICE_CRYPTO_ETF_USD || "0.15");
  const priceSnapshotPackUsd = String(env.PRICE_SNAPSHOT_PACK_USD || "0.15");
  const priceCryptoFilingDeltasUsd = String(env.PRICE_CRYPTO_FILING_DELTAS_USD || "0.05");
  const priceCryptoFilingDeltaPackUsd = String(env.PRICE_CRYPTO_FILING_DELTA_PACK_USD || "5.00");

  const maxTxAgeSeconds = Number.isFinite(Number(env.MAX_TX_AGE_SECONDS))
    ? Number(env.MAX_TX_AGE_SECONDS)
    : 3600;

  const fallbackSolUsdPrice =
    Number.isFinite(Number(env.FALLBACK_SOL_USD_PRICE)) && Number(env.FALLBACK_SOL_USD_PRICE) > 0
      ? Number(env.FALLBACK_SOL_USD_PRICE)
      : DEFAULT_FALLBACK_SOL_USD_PRICE;

  const rawUsdcInit = String(env.SOLANA_USDC_ATA_INITIALIZED || "auto").trim().toLowerCase();
  const usdcAtaInitializedMode =
    rawUsdcInit === "true" || rawUsdcInit === "false" ? rawUsdcInit : "auto";

  const x402FacilitatorUrl =
    env.X402_FACILITATOR_URL === undefined
      ? DEFAULT_X402_FACILITATOR_URL
      : String(env.X402_FACILITATOR_URL).trim().replace(/\/+$/, "");

  const x402FallbackFacilitatorUrl =
    env.X402_FALLBACK_FACILITATOR_URL === undefined
      ? DEFAULT_X402_FALLBACK_FACILITATOR_URL
      : String(env.X402_FALLBACK_FACILITATOR_URL).trim().replace(/\/+$/, "");

  return {
    solanaRpcUrl: env.SOLANA_RPC_URL || DEFAULT_SOLANA_RPC_URL,
    recipientWallet: env.SOLANA_RECIPIENT_WALLET || DEFAULT_RECIPIENT_WALLET,
    usdtAta: env.SOLANA_USDT_ATA || DEFAULT_USDT_ATA,
    usdtMint: env.SOLANA_USDT_MINT || DEFAULT_USDT_MINT,
    usdcAta: env.SOLANA_USDC_ATA || DEFAULT_USDC_ATA,
    usdcMint: env.SOLANA_USDC_MINT || DEFAULT_USDC_MINT,
    usdcAtaInitializedMode,
    maxTxAgeSeconds,
    fallbackSolUsdPrice,
    x402FacilitatorUrl,
    x402FallbackFacilitatorUrl,
    x402FacilitatorAuthHeader: String(env.X402_FACILITATOR_AUTH_HEADER || "").trim(),
    x402Network: env.X402_NETWORK || DEFAULT_X402_NETWORK,
    x402Asset: env.X402_ASSET || DEFAULT_USDT_MINT,
    x402PayTo: env.X402_PAY_TO || env.SOLANA_RECIPIENT_WALLET || DEFAULT_RECIPIENT_WALLET,
    x402SettleMode: env.X402_SETTLE_MODE || "verify-and-settle",
    pricing: {
      filings: {
        usd: priceFilingsUsd,
        usdNum: Number(priceFilingsUsd),
        atomic6: usdToAtomic6(priceFilingsUsd),
      },
      filing: {
        usd: priceFilingsUsd,
        usdNum: Number(priceFilingsUsd),
        atomic6: usdToAtomic6(priceFilingsUsd),
      },
      startups: {
        usd: priceFilingsUsd,
        usdNum: Number(priceFilingsUsd),
        atomic6: usdToAtomic6(priceFilingsUsd),
      },
      company: {
        usd: priceCompanyUsd,
        usdNum: Number(priceCompanyUsd),
        atomic6: usdToAtomic6(priceCompanyUsd),
      },
      crypto_etf: {
        usd: priceCryptoEtfUsd,
        usdNum: Number(priceCryptoEtfUsd),
        atomic6: usdToAtomic6(priceCryptoEtfUsd),
      },
      snapshot_pack: {
        usd: priceSnapshotPackUsd,
        usdNum: Number(priceSnapshotPackUsd),
        atomic6: usdToAtomic6(priceSnapshotPackUsd),
      },
      crypto_filing_deltas: {
        usd: priceCryptoFilingDeltasUsd,
        usdNum: Number(priceCryptoFilingDeltasUsd),
        atomic6: usdToAtomic6(priceCryptoFilingDeltasUsd),
      },
      crypto_filing_delta_pack: {
        usd: priceCryptoFilingDeltaPackUsd,
        usdNum: Number(priceCryptoFilingDeltaPackUsd),
        atomic6: usdToAtomic6(priceCryptoFilingDeltaPackUsd),
      },
    },
  };
}

/**
 * Replay protection store backed by Cloudflare KV (`FORMD_PAYMENT_REPLAY_KV`).
 */
export class ReplayStore {
  constructor(options = {}) {
    this.kv = options.kv || null;
    this.memoryMap = options.memoryMap || new Map();
  }

  get mode() {
    return this.kv ? "kv" : "memory";
  }

  async has(key) {
    if (this.memoryMap.has(key)) return true;
    if (this.kv) {
      const val = await this.kv.get(key);
      if (val !== null) {
        this.memoryMap.set(key, val);
        return true;
      }
    }
    return false;
  }

  async markUsed(key, metadata) {
    if (await this.has(key)) {
      return false;
    }
    const serialized = JSON.stringify({
      ...metadata,
      recordedAt: new Date().toISOString(),
    });
    this.memoryMap.set(key, serialized);
    if (this.kv) {
      await this.kv.put(key, serialized, { expirationTtl: 60 * 60 * 24 * 30 });
    }
    return true;
  }
}

const ISOLATE_REPLAY_MAP = new Map();

export function createReplayStore(env = {}) {
  return new ReplayStore({
    kv: env.FORMD_PAYMENT_REPLAY_KV || env.PAYMENT_REPLAY_KV || null,
    memoryMap: ISOLATE_REPLAY_MAP,
  });
}

/**
 * Durable API key store backed by Cloudflare KV (`FORMD_API_KEYS_KV`), with Map fallback for unit tests.
 */
export class ApiKeyStore {
  constructor(options = {}) {
    this.kv = options.kv || null;
    this.memoryMap = options.memoryMap || new Map();
  }

  get mode() {
    return this.kv ? "kv" : "memory";
  }

  async get(keyHash) {
    const storageKey = `apikey:${keyHash}`;
    if (this.kv) {
      const raw = await this.kv.get(storageKey);
      if (!raw) return null;
      return JSON.parse(raw);
    }
    const raw = this.memoryMap.get(storageKey);
    return raw ? JSON.parse(raw) : null;
  }

  async put(keyHash, record, expirationTtl = null) {
    const storageKey = `apikey:${keyHash}`;
    const serialized = JSON.stringify(record);
    this.memoryMap.set(storageKey, serialized);
    if (this.kv) {
      const opts = expirationTtl ? { expirationTtl } : undefined;
      await this.kv.put(storageKey, serialized, opts);
    }
  }
}

const ISOLATE_API_KEYS_MAP = new Map();

export function createApiKeyStore(env = {}) {
  return new ApiKeyStore({
    kv: getApiKeysKv(env),
    memoryMap: ISOLATE_API_KEYS_MAP,
  });
}

/** Isolate cache for ATA state, SOL price, and facilitator /supported */
const ISOLATE_META_CACHE = new Map();

async function getCachedMeta(cacheKv, key, nowMs = Date.now()) {
  const mem = ISOLATE_META_CACHE.get(key);
  if (mem && mem.expiresAt > nowMs) {
    return mem.value;
  }
  if (cacheKv) {
    try {
      const raw = await cacheKv.get(key);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && (!parsed._expiresAt || parsed._expiresAt > nowMs)) {
          ISOLATE_META_CACHE.set(key, { value: parsed.value ?? parsed, expiresAt: nowMs + 30_000 });
          return parsed.value ?? parsed;
        }
      }
    } catch {
      // Non-fatal
    }
  }
  return null;
}

async function putCachedMeta(cacheKv, key, value, ttlSeconds, nowMs = Date.now()) {
  ISOLATE_META_CACHE.set(key, { value, expiresAt: nowMs + ttlSeconds * 1000 });
  if (cacheKv) {
    try {
      await cacheKv.put(
        key,
        JSON.stringify({ value, _expiresAt: nowMs + ttlSeconds * 1000 }),
        { expirationTtl: ttlSeconds }
      );
    } catch {
      // Non-fatal
    }
  }
}

async function fetchWithTimeout(fetchImpl, url, init = {}, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Execute a Solana JSON-RPC call with automatic fallback across public RPC endpoints
 * (mitigating Cloudflare Workers egress 403/429 blocks on single public RPCs).
 */
async function callSolanaRpc({ config, method, params, fetchImpl, timeoutMs = 5000 }) {
  const candidates = [...new Set([config.solanaRpcUrl, ...DEFAULT_SOLANA_FALLBACK_RPCS].filter(Boolean))];
  let lastStatus = null;
  let lastError = null;

  for (const rpcUrl of candidates) {
    let res;
    try {
      res = await fetchWithTimeout(
        fetchImpl,
        rpcUrl,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": "Octopus-FormDIntel/2.0",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method,
            params,
          }),
        },
        timeoutMs
      );
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }

    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      lastStatus = res.status;
      continue;
    }

    if (!res.ok) {
      return { ok: false, code: "PAYMENT_RPC_HTTP_ERROR", reason: `Solana RPC returned HTTP ${res.status}.` };
    }

    const rpcJson = await res.json().catch(() => null);
    if (!rpcJson) {
      lastError = "malformed JSON-RPC response";
      continue;
    }
    if (rpcJson.error) {
      return {
        ok: false,
        code: "PAYMENT_RPC_ERROR",
        reason: `Solana RPC error: ${rpcJson.error.message || "unknown error"}`,
      };
    }
    return { ok: true, result: rpcJson.result, rpcUrl };
  }

  if (lastStatus !== null) {
    return { ok: false, code: "PAYMENT_RPC_HTTP_ERROR", reason: `Solana RPC returned HTTP ${lastStatus}.` };
  }
  return {
    ok: false,
    code: "PAYMENT_RPC_UNAVAILABLE",
    reason: `Solana RPC request failed: ${lastError || "all RPC endpoints failed"}`,
  };
}

/**
 * Dynamically check on-chain via Solana RPC whether our USDC ATA exists (cached 5 min in KV).
 */
export async function checkUsdcAtaInitialized({
  config,
  cacheKv = null,
  fetchImpl = globalThis.fetch.bind(globalThis),
  nowMs = Date.now(),
}) {
  if (config.usdcAtaInitializedMode === "true") {
    return { initialized: true, source: "env_override", slot: null };
  }
  if (config.usdcAtaInitializedMode === "false") {
    return { initialized: false, source: "env_override", slot: null };
  }

  const cacheKey = `ata:usdc:${config.usdcAta}`;
  const cached = await getCachedMeta(cacheKv, cacheKey, nowMs);
  if (cached && typeof cached.initialized === "boolean") {
    return { ...cached, cached: true };
  }

  const rpc = await callSolanaRpc({
    config,
    method: "getAccountInfo",
    params: [config.usdcAta, { encoding: "jsonParsed" }],
    fetchImpl,
  });
  if (rpc.ok && rpc.result) {
    const initialized = rpc.result.value !== null && rpc.result.value !== undefined;
    const result = {
      initialized,
      source: "solana_rpc",
      rpcUrl: rpc.rpcUrl,
      slot: rpc.result.context?.slot ?? null,
      checkedAt: new Date(nowMs).toISOString(),
    };
    const ttl = initialized ? 86_400 : ATA_CACHE_TTL_SECONDS;
    await putCachedMeta(cacheKv, cacheKey, result, ttl, nowMs);
    return { ...result, cached: false };
  }

  return { initialized: false, source: "rpc_unavailable_fail_closed", slot: null, cached: false };
}

/**
 * Dynamically fetch and cache `/supported` from the secondary facilitator (Dexter)
 * so `accepts[]` can advertise both PayAI and Dexter feePayers for Solana USDC.
 */
export async function getSecondaryFacilitatorSupport({
  config,
  cacheKv = null,
  fetchImpl = globalThis.fetch.bind(globalThis),
  nowMs = Date.now(),
  timeoutMs = 5000,
}) {
  const base = config.x402FallbackFacilitatorUrl;
  if (!base || base === config.x402FacilitatorUrl) {
    return {
      configured: false,
      facilitatorUrl: null,
      feePayer: null,
      source: "unconfigured",
    };
  }

  const cacheKey = `x402:supported:secondary:${base}:${config.x402Network}`;
  const cached = await getCachedMeta(cacheKv, cacheKey, nowMs);
  if (cached && cached.feePayer) {
    return { ...cached, cached: true };
  }

  try {
    const res = await fetchWithTimeout(
      fetchImpl,
      `${base}/supported`,
      { headers: { Accept: "application/json", "User-Agent": "Octopus-FormDIntel/2.1" } },
      timeoutMs
    );
    if (res.ok) {
      const json = await res.json();
      const kinds = Array.isArray(json?.kinds) ? json.kinds : [];
      const exactV2 =
        kinds.find(
          (k) => k.x402Version === 2 && k.scheme === "exact" && k.network === config.x402Network
        ) ||
        kinds.find((k) => k.scheme === "exact" && String(k.network || "").includes("solana"));
      const feePayer = exactV2?.extra?.feePayer;
      if (feePayer) {
        const result = {
          configured: true,
          facilitatorUrl: base,
          feePayer,
          source: "secondary_supported",
          fetchedAt: new Date(nowMs).toISOString(),
        };
        await putCachedMeta(cacheKv, cacheKey, result, SUPPORTED_CACHE_TTL_SECONDS, nowMs);
        return { ...result, cached: false };
      }
    }
  } catch {
    // Fall through to static Dexter fallback when configured for Dexter
  }

  if (base.includes("dexter.cash")) {
    return {
      configured: true,
      facilitatorUrl: base,
      feePayer: DEFAULT_DEXTER_FEE_PAYER,
      source: "static_fallback",
      cached: false,
    };
  }

  return {
    configured: false,
    facilitatorUrl: base,
    feePayer: null,
    source: "unavailable",
    cached: false,
  };
}

/**
 * Dynamically fetch and cache `/supported` from PayAI (or fallback Dexter) to obtain current `feePayer`.
 */
export async function getFacilitatorSupport({
  config,
  cacheKv = null,
  fetchImpl = globalThis.fetch.bind(globalThis),
  nowMs = Date.now(),
  timeoutMs = 7000,
}) {
  if (!config.x402FacilitatorUrl) {
    return {
      configured: false,
      facilitatorUrl: null,
      feePayer: null,
      source: "unconfigured",
    };
  }

  const cacheKey = `x402:supported:${config.x402FacilitatorUrl}:${config.x402Network}`;
  const cached = await getCachedMeta(cacheKv, cacheKey, nowMs);
  if (cached && cached.feePayer && cached.source === "primary_supported") {
    return { ...cached, cached: true };
  }

  const candidates = [config.x402FacilitatorUrl];
  if (config.x402FallbackFacilitatorUrl && config.x402FallbackFacilitatorUrl !== config.x402FacilitatorUrl) {
    candidates.push(config.x402FallbackFacilitatorUrl);
  }

  for (const base of candidates) {
    try {
      const res = await fetchWithTimeout(
        fetchImpl,
        `${base}/supported`,
        { headers: { Accept: "application/json", "User-Agent": "Octopus-FormDIntel/2.1" } },
        timeoutMs
      );
      if (!res.ok) continue;
      const json = await res.json();
      const kinds = Array.isArray(json?.kinds) ? json.kinds : [];
      const exactV2 =
        kinds.find(
          (k) => k.x402Version === 2 && k.scheme === "exact" && k.network === config.x402Network
        ) ||
        kinds.find((k) => k.scheme === "exact" && String(k.network || "").includes("solana"));
      const feePayer = exactV2?.extra?.feePayer;
      if (feePayer) {
        const isPrimary = base === config.x402FacilitatorUrl;
        const result = {
          configured: true,
          facilitatorUrl: base,
          feePayer,
          source: isPrimary ? "primary_supported" : "fallback_supported",
          fetchedAt: new Date(nowMs).toISOString(),
        };
        if (isPrimary) {
          await putCachedMeta(cacheKv, cacheKey, result, SUPPORTED_CACHE_TTL_SECONDS, nowMs);
        }
        return { ...result, cached: false };
      }
    } catch {
      // Try next facilitator
    }
  }

  return {
    configured: true,
    facilitatorUrl: config.x402FacilitatorUrl,
    feePayer: DEFAULT_PAYAI_FEE_PAYER,
    source: "static_fallback",
    cached: false,
  };
}

/**
 * Fetch and cache live SOL/USD spot price (CoinGecko -> Coinbase -> Jupiter -> safe fallback).
 */
export async function getSolUsdPrice({
  config,
  cacheKv = null,
  fetchImpl = globalThis.fetch.bind(globalThis),
  nowMs = Date.now(),
  timeoutMs = 4000,
}) {
  const cacheKey = "price:sol_usd";
  const cached = await getCachedMeta(cacheKv, cacheKey, nowMs);
  if (cached && Number.isFinite(cached.usd) && cached.usd > 1) {
    return { ...cached, cached: true };
  }

  const providers = [
    {
      name: "coingecko",
      url: "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd",
      extract: (j) => Number(j?.solana?.usd),
    },
    {
      name: "coinbase",
      url: "https://api.coinbase.com/v2/prices/SOL-USD/spot",
      extract: (j) => Number(j?.data?.amount),
    },
    {
      name: "jupiter",
      url: "https://lite-api.jup.ag/price/v3?ids=So11111111111111111111111111111111111111112",
      extract: (j) => Number(j?.So11111111111111111111111111111111111111112?.usdPrice || j?.data?.So11111111111111111111111111111111111111112?.price),
    },
  ];

  for (const p of providers) {
    try {
      const res = await fetchWithTimeout(
        fetchImpl,
        p.url,
        { headers: { Accept: "application/json" } },
        timeoutMs
      );
      if (!res.ok) continue;
      const json = await res.json();
      const usd = p.extract(json);
      if (Number.isFinite(usd) && usd > 1 && usd < 100_000) {
        const out = { usd, source: p.name, fetchedAt: new Date(nowMs).toISOString() };
        await putCachedMeta(cacheKv, cacheKey, out, SOL_PRICE_CACHE_TTL_SECONDS, nowMs);
        return { ...out, cached: false };
      }
    } catch {
      // Try next provider
    }
  }

  return {
    usd: config.fallbackSolUsdPrice,
    source: "fallback_static",
    fetchedAt: new Date(nowMs).toISOString(),
    cached: false,
  };
}

/**
 * Compute minimum SOL lamports required for a USD price using 5% price tolerance.
 */
export function usdToMinLamports(usdAmount, solUsdPrice) {
  const usd = Number(usdAmount);
  const price = Number(solUsdPrice);
  if (!Number.isFinite(usd) || usd <= 0 || !Number.isFinite(price) || price <= 0) {
    throw new Error("Invalid USD amount or SOL price");
  }
  const minSol = (usd * 0.95) / price;
  return BigInt(Math.max(1, Math.floor(minSol * 1_000_000_000)));
}

/**
 * Build Bazaar discovery extension metadata for x402 v2 PAYMENT-REQUIRED.
 */
export function buildBazaarExtension({
  type = "http",
  method = "GET",
  queryParams = null,
  queryParamsSchema = null,
  pathParams = null,
  pathParamsSchema = null,
  routeTemplate = null,
  bodyType = "json",
  body = null,
  bodySchema = null,
  toolName = null,
  description = null,
  transport = "streamable-http",
  inputSchema = null,
  example = null,
  outputExample = null,
  exampleOutput = null,
} = {}) {
  const resolvedOutput = outputExample ?? exampleOutput ?? {};

  if (type === "mcp" && toolName) {
    const mcpSchema = inputSchema || { type: "object", properties: {} };
    return {
      info: {
        input: {
          type: "mcp",
          toolName,
          ...(description ? { description } : {}),
          transport,
          inputSchema: mcpSchema,
          ...(example !== undefined && example !== null ? { example } : {}),
        },
        output: {
          type: "json",
          example: resolvedOutput,
        },
      },
      schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        required: ["input"],
        properties: {
          input: {
            type: "object",
            required: ["type", "toolName", "inputSchema"],
            additionalProperties: false,
            properties: {
              type: { type: "string", const: "mcp" },
              toolName: { type: "string" },
              ...(description ? { description: { type: "string" } } : {}),
              transport: { type: "string", enum: ["streamable-http", "sse"] },
              inputSchema: { type: "object" },
              ...(example !== undefined && example !== null ? { example: { type: "object" } } : {}),
            },
          },
          output: {
            type: "object",
            required: ["type"],
            properties: {
              type: { type: "string" },
              example: { type: "object" },
            },
          },
        },
      },
    };
  }

  const upperMethod = String(method || "GET").toUpperCase();
  const isBodyMethod = upperMethod === "POST" || upperMethod === "PUT" || upperMethod === "PATCH";
  const input = isBodyMethod
    ? {
        type: "http",
        method: upperMethod,
        bodyType: bodyType || "json",
        body: body || {},
        ...(pathParams ? { pathParams } : {}),
      }
    : {
        type: "http",
        method: upperMethod,
        ...(queryParams ? { queryParams } : {}),
        ...(pathParams ? { pathParams } : {}),
      };

  const inputProps = {
    type: { type: "string", const: "http" },
    method: { type: "string", enum: [upperMethod] },
    ...(isBodyMethod
      ? {
          bodyType: { type: "string", enum: [bodyType || "json"] },
          body: {
            type: "object",
            ...(bodySchema && typeof bodySchema === "object" ? bodySchema : {}),
          },
        }
      : {}),
    ...(!isBodyMethod && (queryParams || queryParamsSchema)
      ? {
          queryParams: {
            type: "object",
            ...(queryParamsSchema && typeof queryParamsSchema === "object" ? queryParamsSchema : {}),
          },
        }
      : {}),
    ...(pathParams || pathParamsSchema
      ? {
          pathParams: {
            type: "object",
            ...(pathParamsSchema && typeof pathParamsSchema === "object" ? pathParamsSchema : {}),
          },
        }
      : {}),
  };

  return {
    ...(routeTemplate ? { routeTemplate } : {}),
    info: {
      input,
      output: {
        type: "json",
        example: resolvedOutput,
      },
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      required: ["input"],
      properties: {
        input: {
          type: "object",
          required: isBodyMethod ? ["type", "method", "bodyType", "body"] : ["type", "method"],
          additionalProperties: false,
          properties: inputProps,
        },
        output: {
          type: "object",
          required: ["type"],
          properties: {
            type: { type: "string" },
            example: { type: "object" },
          },
        },
      },
    },
  };
}

/**
 * Build x402 v2 PaymentRequired challenge + direct Solana & credit pack instructions.
 * CRITICAL: While `usdcAtaInitialized` is false, `accepts[]` advertises ONLY USDT
 * so standard x402 clients never fail with `transaction_simulation_failed`.
 * Once `usdcAtaInitialized` becomes true on-chain, USDC is automatically advertised FIRST.
 */
export function buildPaymentChallenge(params) {
  const {
    config,
    priceTier,
    resourceUrl,
    description,
    reason,
    code,
    details,
    usdcAtaInitialized = false,
    feePayer = DEFAULT_PAYAI_FEE_PAYER,
    secondaryFeePayer = null,
    solUsdPrice = DEFAULT_FALLBACK_SOL_USD_PRICE,
    bazaarExtension = null,
  } = params;

  const price = config.pricing[priceTier] || config.pricing.filings;
  const atomicStr = price.atomic6.toString();
  const minLamports = usdToMinLamports(price.usdNum, solUsdPrice);
  const lamportsStr = minLamports.toString();

  const usdcOption = {
    scheme: "exact",
    network: config.x402Network,
    asset: config.usdcMint,
    amount: atomicStr,
    maxAmountRequired: atomicStr,
    payTo: config.x402PayTo,
    maxTimeoutSeconds: 300,
    extra: {
      feePayer,
      symbol: "USDC",
      decimals: 6,
      usdEquivalent: price.usd,
      ata: config.usdcAta,
    },
  };

  const usdtOption = {
    scheme: "exact",
    network: config.x402Network,
    asset: config.usdtMint,
    amount: atomicStr,
    maxAmountRequired: atomicStr,
    payTo: config.x402PayTo,
    maxTimeoutSeconds: 300,
    extra: {
      feePayer,
      symbol: "USDT",
      decimals: 6,
      usdEquivalent: price.usd,
      ata: config.usdtAta,
    },
  };

  const usdcSecondaryOption =
    usdcAtaInitialized && secondaryFeePayer && secondaryFeePayer !== feePayer
      ? {
          ...usdcOption,
          extra: {
            ...usdcOption.extra,
            feePayer: secondaryFeePayer,
          },
        }
      : null;

  const accepts = usdcAtaInitialized
    ? [usdcOption, ...(usdcSecondaryOption ? [usdcSecondaryOption] : []), usdtOption]
    : [usdtOption];

  const x402Payload = {
    x402Version: 2,
    error: reason || "Payment required to access this resource.",
    resource: {
      url: resourceUrl,
      description,
      mimeType: "application/json",
    },
    accepts,
    extensions: {
      bazaar:
        bazaarExtension ||
        buildBazaarExtension({
          method: "GET",
          queryParams: { limit: "10" },
          exampleOutput: { filings: [], meta: {} },
        }),
    },
  };

  const fullBody = {
    ...x402Payload,
    code: code || "PAYMENT_REQUIRED",
    ...(details ? { details } : {}),
    directSolana: {
      rail: "solana-tx-proof",
      network: "solana-mainnet-beta",
      header: "X-Solana-Tx",
      optionalMemoHeader: "X-Payment-Memo",
      commitment: "confirmed",
      maxTxAgeSeconds: config.maxTxAgeSeconds,
      recipientWallet: config.recipientWallet,
      solUsdSpotPrice: solUsdPrice,
      acceptedAssets: [
        {
          symbol: "USDT",
          standard: "SPL",
          mint: config.usdtMint,
          destinationAta: config.usdtAta,
          ataInitialized: true,
          minAmountAtomic: atomicStr,
          minAmountDisplay: `${formatAtomic(price.atomic6, 6)} USDT`,
        },
        {
          symbol: "USDC",
          standard: "SPL",
          mint: config.usdcMint,
          destinationAta: config.usdcAta,
          ataInitialized: usdcAtaInitialized,
          minAmountAtomic: atomicStr,
          minAmountDisplay: `${formatAtomic(price.atomic6, 6)} USDC`,
          ...(usdcAtaInitialized
            ? {}
            : {
                note: USDC_ATA_RENT_DISCLOSURE,
              }),
        },
        {
          symbol: "SOL",
          standard: "native",
          destinationWallet: config.recipientWallet,
          minAmountLamports: lamportsStr,
          minAmountDisplay: `${formatAtomic(minLamports, 9)} SOL`,
          toleranceNote: "Includes 5% live SOL/USD spot tolerance",
        },
      ],
      instructions:
        "Send >= required USDT, USDC, or SOL on Solana Mainnet, then retry with `X-Solana-Tx: <txSignature>`, OR redeem a multi-call API key via `POST /v1/keys/redeem`.",
    },
    apiKeyPacks: {
      redeemEndpoint: "/v1/keys/redeem",
      acceptedHeaders: ["X-API-Key", "Authorization: Bearer <key>"],
      tiers: Object.values(CREDIT_PACK_TIERS).map((t) => ({
        tier: t.id,
        usd: t.usdStr,
        calls: t.calls,
        durationDays: t.durationDays,
      })),
    },
  };

  return { x402Payload, fullBody };
}

export function buildPaymentRequiredResponse(params, extraHeaders = {}) {
  const { x402Payload, fullBody } = buildPaymentChallenge(params);
  const paymentRequiredHeader = encodeBase64Utf8(JSON.stringify(x402Payload));

  return new Response(JSON.stringify(fullBody, null, 2), {
    status: 402,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Payment-Required": "true",
      "PAYMENT-REQUIRED": paymentRequiredHeader,
      "WWW-Authenticate": `Solana-Tx realm="sec-formd-intel", recipient="${params.config.recipientWallet}", x402="v2"`,
      ...extraHeaders,
    },
  });
}

function extractAccountKeys(txResult) {
  const rawKeys = txResult?.transaction?.message?.accountKeys || [];
  const keys = rawKeys.map((k) => (typeof k === "string" ? k : k?.pubkey || ""));
  const loaded = txResult?.meta?.loadedAddresses;
  if (loaded) {
    if (Array.isArray(loaded.writable)) keys.push(...loaded.writable);
    if (Array.isArray(loaded.readonly)) keys.push(...loaded.readonly);
  }
  return keys;
}

function extractMemos(txResult) {
  const memos = [];
  const collect = (ixList) => {
    if (!Array.isArray(ixList)) return;
    for (const ix of ixList) {
      const progId = ix?.programId || "";
      const progName = ix?.program || "";
      if (SOLANA_MEMO_PROGRAMS.has(progId) || progName === "spl-memo") {
        if (typeof ix.parsed === "string" && ix.parsed.trim()) {
          memos.push(ix.parsed.trim());
        }
      }
    }
  };

  collect(txResult?.transaction?.message?.instructions);
  const inner = txResult?.meta?.innerInstructions;
  if (Array.isArray(inner)) {
    for (const group of inner) {
      collect(group?.instructions);
    }
  }

  const logs = txResult?.meta?.logMessages;
  if (Array.isArray(logs)) {
    for (const line of logs) {
      const m = /Program log: Memo \(len \d+\): "([\s\S]*)"$/.exec(String(line));
      if (m && m[1]) {
        memos.push(m[1].trim());
      }
    }
  }

  return [...new Set(memos)];
}

function computeSplCreditAtomic(txResult, accountKeys, targetMint, targetAta, targetOwner) {
  const preList = Array.isArray(txResult?.meta?.preTokenBalances) ? txResult.meta.preTokenBalances : [];
  const postList = Array.isArray(txResult?.meta?.postTokenBalances) ? txResult.meta.postTokenBalances : [];

  const preByIdx = new Map();
  for (const entry of preList) {
    if (entry?.mint !== targetMint) continue;
    const idx = entry.accountIndex;
    const key = accountKeys[idx] || "";
    if (key === targetAta || entry.owner === targetOwner) {
      const amt = BigInt(entry?.uiTokenAmount?.amount || "0");
      preByIdx.set(idx, amt);
    }
  }

  let totalNetCredit = 0n;
  for (const entry of postList) {
    if (entry?.mint !== targetMint) continue;
    const idx = entry.accountIndex;
    const key = accountKeys[idx] || "";
    if (key === targetAta || entry.owner === targetOwner) {
      const postAmt = BigInt(entry?.uiTokenAmount?.amount || "0");
      const preAmt = preByIdx.get(idx) ?? 0n;
      const delta = postAmt - preAmt;
      if (delta > 0n) {
        totalNetCredit += delta;
      }
    }
  }

  return totalNetCredit;
}

function computeNativeSolCreditLamports(txResult, accountKeys, targetWallet) {
  const idx = accountKeys.indexOf(targetWallet);
  if (idx === -1) return 0n;
  const preBalances = txResult?.meta?.preBalances;
  const postBalances = txResult?.meta?.postBalances;
  if (!Array.isArray(preBalances) || !Array.isArray(postBalances)) return 0n;
  if (preBalances[idx] === undefined || postBalances[idx] === undefined) return 0n;
  const delta = BigInt(postBalances[idx]) - BigInt(preBalances[idx]);
  return delta > 0n ? delta : 0n;
}

/**
 * Fetch and validate raw Solana tx balances (before claiming replay slot).
 */
async function inspectSolanaTx({
  signature,
  config,
  replayStore,
  expectedMemo = null,
  fetchImpl = globalThis.fetch.bind(globalThis),
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  const sig = String(signature || "").trim();
  if (!BASE58_SIG_RE.test(sig)) {
    return {
      ok: false,
      code: "PAYMENT_INVALID_SIGNATURE",
      reason: "Invalid Solana transaction signature format.",
    };
  }

  const replayKey = `tx:${sig}`;
  if (await replayStore.has(replayKey)) {
    return {
      ok: false,
      code: "PAYMENT_REPLAY_DETECTED",
      reason: "This Solana transaction signature has already been redeemed.",
    };
  }

  const rpc = await callSolanaRpc({
    config,
    method: "getTransaction",
    params: [
      sig,
      {
        encoding: "jsonParsed",
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      },
    ],
    fetchImpl,
  });
  if (!rpc.ok) {
    return rpc;
  }

  const txResult = rpc.result;
  if (!txResult) {
    return {
      ok: false,
      code: "PAYMENT_TX_NOT_FOUND",
      reason: "Transaction not found or not yet confirmed on Solana Mainnet.",
    };
  }

  if (!txResult.meta || txResult.meta.err !== null) {
    return {
      ok: false,
      code: "PAYMENT_TX_FAILED",
      reason: "Solana transaction failed on-chain (meta.err !== null).",
    };
  }

  if (
    config.maxTxAgeSeconds > 0 &&
    typeof txResult.blockTime === "number" &&
    nowSeconds - txResult.blockTime > config.maxTxAgeSeconds
  ) {
    return {
      ok: false,
      code: "PAYMENT_TX_EXPIRED",
      reason: `Transaction blockTime is older than the ${config.maxTxAgeSeconds}s acceptance window.`,
      details: {
        blockTime: txResult.blockTime,
        ageSeconds: nowSeconds - txResult.blockTime,
        maxTxAgeSeconds: config.maxTxAgeSeconds,
      },
    };
  }

  if (expectedMemo && String(expectedMemo).trim()) {
    const targetMemo = String(expectedMemo).trim();
    const memos = extractMemos(txResult);
    const matched = memos.some((m) => m === targetMemo || m.includes(targetMemo));
    if (!matched) {
      return {
        ok: false,
        code: "PAYMENT_MEMO_MISMATCH",
        reason: "Transaction does not contain the required memo.",
        details: { expectedMemo: targetMemo, observedMemos: memos },
      };
    }
  }

  const accountKeys = extractAccountKeys(txResult);
  const usdtCredit = computeSplCreditAtomic(
    txResult,
    accountKeys,
    config.usdtMint,
    config.usdtAta,
    config.recipientWallet
  );
  const usdcCredit = computeSplCreditAtomic(
    txResult,
    accountKeys,
    config.usdcMint,
    config.usdcAta,
    config.recipientWallet
  );
  const solCredit = computeNativeSolCreditLamports(txResult, accountKeys, config.recipientWallet);

  return {
    ok: true,
    sig,
    replayKey,
    txResult,
    usdtCredit,
    usdcCredit,
    solCredit,
  };
}

/**
 * Rail B: Verify a confirmed Solana Mainnet single-call payment via JSON-RPC `getTransaction`.
 */
export async function verifySolanaTxProof(params) {
  const {
    signature,
    config,
    priceTier,
    replayStore,
    cacheKv = null,
    expectedMemo = null,
    endpoint = "",
    fetchImpl = globalThis.fetch.bind(globalThis),
    nowSeconds = Math.floor(Date.now() / 1000),
  } = params;

  const inspected = await inspectSolanaTx({
    signature,
    config,
    replayStore,
    expectedMemo,
    fetchImpl,
    nowSeconds,
  });
  if (!inspected.ok) return inspected;

  const { sig, replayKey, txResult, usdtCredit, usdcCredit, solCredit } = inspected;
  const price = config.pricing[priceTier] || config.pricing.filings;
  const solPrice = await getSolUsdPrice({ config, cacheKv, fetchImpl, nowMs: nowSeconds * 1000 });
  const minLamports = usdToMinLamports(price.usdNum, solPrice.usd);

  let settled = null;
  if (usdtCredit >= price.atomic6) {
    settled = {
      asset: "USDT",
      amountAtomic: usdtCredit.toString(),
      amountFormatted: `${formatAtomic(usdtCredit, 6)} USDT`,
      recipient: config.usdtAta,
    };
  } else if (usdcCredit >= price.atomic6) {
    settled = {
      asset: "USDC",
      amountAtomic: usdcCredit.toString(),
      amountFormatted: `${formatAtomic(usdcCredit, 6)} USDC`,
      recipient: config.usdcAta,
    };
  } else if (solCredit >= minLamports) {
    settled = {
      asset: "SOL",
      amountAtomic: solCredit.toString(),
      amountFormatted: `${formatAtomic(solCredit, 9)} SOL`,
      recipient: config.recipientWallet,
      solUsdSpotPrice: solPrice.usd,
    };
  }

  if (!settled) {
    if (usdtCredit > 0n) {
      return {
        ok: false,
        code: "PAYMENT_UNDERPAID",
        reason: `Insufficient USDT transfer: received ${formatAtomic(usdtCredit, 6)} USDT, required >= ${formatAtomic(price.atomic6, 6)} USDT.`,
        details: { asset: "USDT", receivedAtomic: usdtCredit.toString(), requiredAtomic: price.atomic6.toString() },
      };
    }
    if (usdcCredit > 0n) {
      return {
        ok: false,
        code: "PAYMENT_UNDERPAID",
        reason: `Insufficient USDC transfer: received ${formatAtomic(usdcCredit, 6)} USDC, required >= ${formatAtomic(price.atomic6, 6)} USDC.`,
        details: { asset: "USDC", receivedAtomic: usdcCredit.toString(), requiredAtomic: price.atomic6.toString() },
      };
    }
    if (solCredit > 0n) {
      return {
        ok: false,
        code: "PAYMENT_UNDERPAID",
        reason: `Insufficient SOL transfer: received ${formatAtomic(solCredit, 9)} SOL, required >= ${formatAtomic(minLamports, 9)} SOL (~$${price.usd} at $${solPrice.usd}/SOL with 5% tolerance).`,
        details: {
          asset: "SOL",
          receivedLamports: solCredit.toString(),
          requiredLamports: minLamports.toString(),
          solUsdSpotPrice: solPrice.usd,
        },
      };
    }
    return {
      ok: false,
      code: "PAYMENT_WRONG_RECIPIENT",
      reason: "Transaction did not transfer SOL, USDT, or USDC to the configured recipient address.",
      details: {
        expectedWallet: config.recipientWallet,
        expectedUsdtAta: config.usdtAta,
        expectedUsdcAta: config.usdcAta,
      },
    };
  }

  const claimed = await replayStore.markUsed(replayKey, {
    rail: "solana-tx-proof",
    endpoint,
    asset: settled.asset,
    amountAtomic: settled.amountAtomic,
    slot: txResult.slot ?? null,
  });

  if (!claimed) {
    return {
      ok: false,
      code: "PAYMENT_REPLAY_DETECTED",
      reason: "This Solana transaction signature has already been redeemed.",
    };
  }

  return {
    ok: true,
    receipt: {
      rail: "solana-tx-proof",
      signature: sig,
      asset: settled.asset,
      amountAtomic: settled.amountAtomic,
      amountFormatted: settled.amountFormatted,
      recipient: settled.recipient,
      ...(settled.solUsdSpotPrice ? { solUsdSpotPrice: settled.solUsdSpotPrice } : {}),
      slot: txResult.slot ?? null,
      blockTime: txResult.blockTime ?? null,
      verifiedAt: new Date(nowSeconds * 1000).toISOString(),
    },
  };
}

/**
 * Redeem a confirmed Solana transaction for a durable KV-backed API key (`POST /v1/keys/redeem`).
 */
export async function redeemApiKey({
  signature,
  requestedTier = null,
  config,
  replayStore,
  apiKeyStore,
  cacheKv = null,
  fetchImpl = globalThis.fetch.bind(globalThis),
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  if (requestedTier && !CREDIT_PACK_TIERS[requestedTier]) {
    return {
      ok: false,
      status: 400,
      code: "INVALID_TIER",
      reason: `Unknown tier "${requestedTier}". Valid tiers: ${Object.keys(CREDIT_PACK_TIERS).join(", ")}.`,
    };
  }

  const inspected = await inspectSolanaTx({
    signature,
    config,
    replayStore,
    fetchImpl,
    nowSeconds,
  });
  if (!inspected.ok) {
    const status =
      inspected.code === "PAYMENT_INVALID_SIGNATURE"
        ? 400
        : inspected.code === "PAYMENT_REPLAY_DETECTED"
          ? 409
          : 402;
    return { ok: false, status, code: inspected.code, reason: inspected.reason, details: inspected.details };
  }

  const { sig, replayKey, txResult, usdtCredit, usdcCredit, solCredit } = inspected;
  const solPrice = await getSolUsdPrice({ config, cacheKv, fetchImpl, nowMs: nowSeconds * 1000 });

  // Compute effective USD value for each asset (with 5% tolerance on SOL)
  const usdtUsd = Number(usdtCredit) / 1_000_000;
  const usdcUsd = Number(usdcCredit) / 1_000_000;
  const solUsdRaw = (Number(solCredit) / 1_000_000_000) * solPrice.usd;
  // For SOL, 5% tolerance means paying 95% of tier USD suffices (i.e. effectiveUSD = solUsdRaw / 0.95)
  const solUsdWithTolerance = solUsdRaw / 0.95;

  let paidAsset = null;
  let amountAtomic = "0";
  let amountFormatted = "";
  let effectiveUsd = 0;

  if (usdtUsd >= usdcUsd && usdtUsd >= solUsdWithTolerance && usdtCredit > 0n) {
    paidAsset = "USDT";
    amountAtomic = usdtCredit.toString();
    amountFormatted = `${formatAtomic(usdtCredit, 6)} USDT`;
    effectiveUsd = usdtUsd;
  } else if (usdcUsd >= solUsdWithTolerance && usdcCredit > 0n) {
    paidAsset = "USDC";
    amountAtomic = usdcCredit.toString();
    amountFormatted = `${formatAtomic(usdcCredit, 6)} USDC`;
    effectiveUsd = usdcUsd;
  } else if (solCredit > 0n) {
    paidAsset = "SOL";
    amountAtomic = solCredit.toString();
    amountFormatted = `${formatAtomic(solCredit, 9)} SOL`;
    effectiveUsd = solUsdWithTolerance;
  }

  if (!paidAsset) {
    return {
      ok: false,
      status: 402,
      code: "PAYMENT_WRONG_RECIPIENT",
      reason: "Transaction did not transfer SOL, USDT, or USDC to the configured recipient address.",
    };
  }

  const sortedTiers = Object.values(CREDIT_PACK_TIERS).sort((a, b) => b.usd - a.usd);
  let grantedTier = null;
  if (requestedTier) {
    const target = CREDIT_PACK_TIERS[requestedTier];
    const meetsUsd =
      paidAsset === "SOL"
        ? solCredit >= usdToMinLamports(target.usd, solPrice.usd)
        : (paidAsset === "USDT" ? usdtCredit : usdcCredit) >= target.atomic6;
    if (!meetsUsd) {
      return {
        ok: false,
        status: 402,
        code: "PAYMENT_UNDERPAID",
        reason: `Transfer (${amountFormatted}) is below the $${target.usdStr} USD requirement for tier "${target.id}".`,
        details: {
          requestedTier: target.id,
          requiredUsd: target.usdStr,
          receivedAsset: paidAsset,
          receivedAmount: amountFormatted,
          ...(paidAsset === "SOL" ? { solUsdSpotPrice: solPrice.usd } : {}),
        },
      };
    }
    grantedTier = target;
  } else {
    grantedTier = sortedTiers.find((t) => effectiveUsd + 1e-9 >= t.usd) || null;
    if (!grantedTier) {
      return {
        ok: false,
        status: 402,
        code: "PAYMENT_UNDERPAID",
        reason: `Transfer (${amountFormatted}) does not meet the minimum $2.00 USD starter tier.`,
        details: { minimumTierUsd: "2.00", receivedAsset: paidAsset, receivedAmount: amountFormatted },
      };
    }
  }

  const claimed = await replayStore.markUsed(replayKey, {
    rail: "api-key-redeem",
    tier: grantedTier.id,
    asset: paidAsset,
    amountAtomic,
    slot: txResult.slot ?? null,
  });
  if (!claimed) {
    return {
      ok: false,
      status: 409,
      code: "PAYMENT_REPLAY_DETECTED",
      reason: "This Solana transaction signature has already been redeemed.",
    };
  }

  const rawBytes = new Uint8Array(18);
  crypto.getRandomValues(rawBytes);
  const randomHex = [...rawBytes].map((b) => b.toString(16).padStart(2, "0")).join("");
  const apiKey = `fdi_live_${randomHex}`;
  const keyHash = await sha256Hex(apiKey);
  const keyId = `key_${randomHex.slice(0, 12)}`;

  const expiresAt = grantedTier.durationDays
    ? new Date((nowSeconds + grantedTier.durationDays * 86400) * 1000).toISOString()
    : null;
  const ttlSeconds = grantedTier.durationDays ? grantedTier.durationDays * 86400 : null;

  const record = {
    keyId,
    tier: grantedTier.id,
    tierName: grantedTier.name,
    remainingCalls: grantedTier.calls,
    totalCalls: grantedTier.calls,
    exports: grantedTier.exports,
    snapshotPack: grantedTier.snapshotPack,
    filingDeltaPack: Boolean(grantedTier.filingDeltaPack),
    cryptoEtf: grantedTier.cryptoEtf,
    createdAt: new Date(nowSeconds * 1000).toISOString(),
    expiresAt,
    payment: {
      signature: sig,
      asset: paidAsset,
      amountAtomic,
      amountFormatted,
      usdTierValue: grantedTier.usdStr,
      ...(paidAsset === "SOL" ? { solUsdSpotPrice: solPrice.usd } : {}),
      slot: txResult.slot ?? null,
    },
  };

  await apiKeyStore.put(keyHash, record, ttlSeconds);

  return {
    ok: true,
    apiKey,
    record,
  };
}

/**
 * Verify and consume 1 call from a durable KV-backed API key (`X-API-Key` or `Authorization: Bearer`).
 */
export async function verifyAndConsumeApiKey({
  apiKey,
  apiKeyStore,
  requiresExports = false,
  requiresSnapshotPack = false,
  requiresFilingDeltaPack = false,
  consume = true,
  nowSeconds = Math.floor(Date.now() / 1000),
}) {
  const cleanKey = String(apiKey || "").trim();
  if (!cleanKey.startsWith("fdi_")) {
    return { ok: false, code: "INVALID_API_KEY", reason: "Malformed API key." };
  }

  const keyHash = await sha256Hex(cleanKey);
  const record = await apiKeyStore.get(keyHash);
  if (!record) {
    return { ok: false, code: "INVALID_API_KEY", reason: "API key not found or expired." };
  }

  if (record.expiresAt) {
    const expSec = Math.floor(Date.parse(record.expiresAt) / 1000);
    if (Number.isFinite(expSec) && nowSeconds >= expSec) {
      return { ok: false, code: "API_KEY_EXPIRED", reason: "API key pass has expired." };
    }
  }

  if (record.remainingCalls <= 0) {
    return {
      ok: false,
      code: "API_KEY_EXHAUSTED",
      reason: "API key call quota exhausted. Redeem a new pack at POST /v1/keys/redeem.",
    };
  }

  if (requiresExports && !record.exports) {
    return {
      ok: false,
      code: "API_KEY_TIER_INSUFFICIENT",
      reason: `Tier "${record.tier}" does not include CSV/JSONL exports. Upgrade to builder, snapshot_90d, or pro_30d.`,
    };
  }

  if (requiresSnapshotPack && !record.snapshotPack) {
    return {
      ok: false,
      code: "API_KEY_TIER_INSUFFICIENT",
      reason: `Tier "${record.tier}" does not include the 90-day snapshot pack. Redeem snapshot_90d ($15) or pro_30d ($25), or pay $0.15 per call.`,
    };
  }

  const hasFilingDeltaPack =
    record.filingDeltaPack === true ||
    ["delta_pack_5", "builder", "snapshot_90d", "pro_30d"].includes(record.tier);
  if (requiresFilingDeltaPack && !hasFilingDeltaPack) {
    return {
      ok: false,
      code: "API_KEY_TIER_INSUFFICIENT",
      reason: `Tier "${record.tier}" does not include the $5 Crypto-ETF Filing Delta Pack. Redeem delta_pack_5 ($5), builder ($10), snapshot_90d ($15), or pro_30d ($25), or pay $5.00 via x402/X-Solana-Tx.`,
    };
  }

  if (consume) {
    record.remainingCalls -= 1;
    record.lastUsedAt = new Date(nowSeconds * 1000).toISOString();
    const remainingTtl = record.expiresAt
      ? Math.max(60, Math.floor(Date.parse(record.expiresAt) / 1000) - nowSeconds)
      : null;
    await apiKeyStore.put(keyHash, record, remainingTtl);
  }

  return {
    ok: true,
    record,
    receipt: {
      rail: "api-key",
      keyId: record.keyId,
      tier: record.tier,
      remainingCalls: record.remainingCalls,
      totalCalls: record.totalCalls,
      expiresAt: record.expiresAt,
      verifiedAt: new Date(nowSeconds * 1000).toISOString(),
    },
  };
}

/**
 * Rail A: PayAI x402 v2 Facilitator Verification & Settlement (with Dexter fallback on transport/5xx).
 */
export async function verifyX402Payment(params) {
  const {
    headerValue,
    headerName,
    config,
    priceTier,
    resourceUrl,
    description,
    replayStore,
    cacheKv = null,
    endpoint = "",
    fetchImpl = globalThis.fetch.bind(globalThis),
    usdcAtaInitialized,
    feePayer,
    secondaryFeePayer,
    bazaarExtension = null,
  } = params;

  if (!config.x402FacilitatorUrl) {
    return {
      ok: false,
      code: "X402_FACILITATOR_NOT_CONFIGURED",
      reason:
        "x402 facilitator URL is not configured on this deployment. Use direct Solana on-chain proof via `X-Solana-Tx` header.",
    };
  }

  let paymentPayload;
  try {
    if (headerValue && typeof headerValue === "object") {
      paymentPayload = headerValue;
    } else {
      const trimmed = String(headerValue || "").trim();
      const rawJson = trimmed.startsWith("{") ? trimmed : decodeBase64Utf8(trimmed);
      paymentPayload = JSON.parse(rawJson);
    }
  } catch {
    return {
      ok: false,
      code: "X402_MALFORMED_HEADER",
      reason: `Malformed x402 payload in ${headerName} header (expected base64-encoded JSON or JSON object).`,
    };
  }

  const ataInit =
    typeof usdcAtaInitialized === "boolean"
      ? usdcAtaInitialized
      : (await checkUsdcAtaInitialized({ config, cacheKv, fetchImpl })).initialized;
  const resolvedFeePayer =
    feePayer || (await getFacilitatorSupport({ config, cacheKv, fetchImpl })).feePayer || DEFAULT_PAYAI_FEE_PAYER;
  const requestedAsset = paymentPayload?.accepted?.asset || paymentPayload?.asset || config.usdtMint;
  const requestedFeePayer = paymentPayload?.accepted?.extra?.feePayer || null;
  const resolvedSecondaryFeePayer =
    secondaryFeePayer !== undefined
      ? secondaryFeePayer
      : feePayer !== undefined && !requestedFeePayer
        ? null
        : (await getSecondaryFacilitatorSupport({ config, cacheKv, fetchImpl })).feePayer;

  const { x402Payload } = buildPaymentChallenge({
    config,
    priceTier,
    resourceUrl,
    description,
    usdcAtaInitialized: ataInit,
    feePayer: resolvedFeePayer,
    secondaryFeePayer: resolvedSecondaryFeePayer,
    bazaarExtension,
  });

  const matchedRequirement =
    (requestedFeePayer
      ? x402Payload.accepts.find(
          (a) => a.asset === requestedAsset && a.extra?.feePayer === requestedFeePayer
        )
      : null) || x402Payload.accepts.find((a) => a.asset === requestedAsset);
  if (!matchedRequirement) {
    if (requestedAsset === config.usdcMint && !ataInit) {
      return {
        ok: false,
        code: "USDC_ATA_UNINITIALIZED",
        reason:
          "USDC ATA is not yet initialized on-chain for x402 settlement. Pay in USDT via x402 or send a direct Solana Pay / X-Solana-Tx USDC transfer to initialize it.",
      };
    }
    return {
      ok: false,
      code: "X402_UNSUPPORTED_ASSET",
      reason: `Asset ${requestedAsset} is not in accepted x402 assets.`,
    };
  }

  const payloadDigest = await sha256Hex(JSON.stringify(paymentPayload));
  const payloadReplayKey = `x402:payload:${payloadDigest}`;
  if (await replayStore.has(payloadReplayKey)) {
    return {
      ok: false,
      code: "PAYMENT_REPLAY_DETECTED",
      reason: "This x402 payment payload has already been redeemed.",
    };
  }

  const facilitatorHeaders = {
    "Content-Type": "application/json",
    ...(config.x402FacilitatorAuthHeader
      ? { Authorization: config.x402FacilitatorAuthHeader }
      : {}),
  };

  const requestBody = JSON.stringify({
    x402Version: paymentPayload.x402Version || 2,
    paymentPayload,
    paymentRequirements: matchedRequirement,
  });

  const isSecondaryMatched =
    Boolean(resolvedSecondaryFeePayer) &&
    resolvedSecondaryFeePayer !== resolvedFeePayer &&
    matchedRequirement.extra?.feePayer === resolvedSecondaryFeePayer &&
    Boolean(config.x402FallbackFacilitatorUrl);

  const facilitators = isSecondaryMatched
    ? [config.x402FallbackFacilitatorUrl]
    : [
        config.x402FacilitatorUrl,
        ...(config.x402FallbackFacilitatorUrl &&
        config.x402FallbackFacilitatorUrl !== config.x402FacilitatorUrl
          ? [config.x402FallbackFacilitatorUrl]
          : []),
      ];

  let verifyJson = null;
  let activeFacilitator = null;
  let lastTransportError = null;

  for (const facUrl of facilitators) {
    let verifyRes;
    try {
      verifyRes = await fetchWithTimeout(
        fetchImpl,
        `${facUrl}/verify`,
        {
          method: "POST",
          headers: facilitatorHeaders,
          body: requestBody,
        },
        15_000
      );
    } catch (err) {
      lastTransportError = `x402 facilitator /verify failed: ${err instanceof Error ? err.message : String(err)}`;
      continue;
    }

    if (verifyRes.status >= 500) {
      lastTransportError = `x402 facilitator /verify HTTP ${verifyRes.status}`;
      continue;
    }

    verifyJson = await verifyRes.json().catch(() => null);
    if (!verifyRes.ok || !verifyJson?.isValid) {
      return {
        ok: false,
        code: "X402_VERIFY_REJECTED",
        reason: `x402 verification failed: ${verifyJson?.invalidReason || verifyJson?.error || `HTTP ${verifyRes.status}`}`,
        details: verifyJson || undefined,
      };
    }

    activeFacilitator = facUrl;
    break;
  }

  if (!activeFacilitator || !verifyJson) {
    return {
      ok: false,
      code: "X402_FACILITATOR_UNAVAILABLE",
      reason: lastTransportError || "All configured x402 facilitators were unreachable.",
    };
  }

  let settleJson = null;
  if (config.x402SettleMode !== "verify-only") {
    let settleRes;
    try {
      settleRes = await fetchWithTimeout(
        fetchImpl,
        `${activeFacilitator}/settle`,
        {
          method: "POST",
          headers: facilitatorHeaders,
          body: requestBody,
        },
        15_000
      );
    } catch (err) {
      return {
        ok: false,
        code: "X402_SETTLE_UNAVAILABLE",
        reason: `x402 facilitator /settle failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    settleJson = await settleRes.json().catch(() => null);
    if (!settleRes.ok || settleJson?.success !== true) {
      return {
        ok: false,
        code: "X402_SETTLE_REJECTED",
        reason: `x402 settlement failed: ${settleJson?.errorReason || settleJson?.error || `HTTP ${settleRes.status}`}`,
        details: settleJson || undefined,
      };
    }
  }

  const txHash = settleJson?.transaction || settleJson?.txHash || null;
  if (txHash) {
    const txClaimed = await replayStore.markUsed(`tx:${txHash}`, {
      rail: "x402",
      endpoint,
      network: matchedRequirement.network,
      asset: matchedRequirement.asset,
    });
    if (!txClaimed) {
      return {
        ok: false,
        code: "PAYMENT_REPLAY_DETECTED",
        reason: "Settled x402 transaction has already been redeemed.",
      };
    }
  }
  await replayStore.markUsed(payloadReplayKey, { rail: "x402", endpoint, txHash });

  const receipt = {
    rail: "x402",
    facilitator: activeFacilitator,
    network: matchedRequirement.network,
    asset: matchedRequirement.extra?.symbol || matchedRequirement.asset,
    amountAtomic: matchedRequirement.amount,
    payer: verifyJson.payer || settleJson?.payer || null,
    transaction: txHash,
    settled: config.x402SettleMode !== "verify-only",
    verifiedAt: new Date().toISOString(),
  };

  const settlementPayload = {
    success: true,
    transaction: txHash,
    network: matchedRequirement.network,
    payer: receipt.payer,
  };
  const paymentResponseHeader = encodeBase64Utf8(JSON.stringify(settlementPayload));

  return {
    ok: true,
    receipt,
    settlementPayload,
    paymentResponseHeader,
  };
}

/**
 * Extract API key from `X-API-Key` or `Authorization: Bearer ...` header.
 * @param {Headers} headers
 */
export function extractApiKey(headers) {
  const xKey = headers.get("x-api-key");
  if (xKey && xKey.trim()) return xKey.trim();
  const auth = headers.get("authorization");
  if (auth && /^bearer\s+/i.test(auth)) {
    return auth.replace(/^bearer\s+/i, "").trim();
  }
  return null;
}

/**
 * Unified Dual-Rail + API Key Payment Gate.
 */
export async function enforcePayment(params) {
  const config = getPaymentConfig(params.env);
  const replayStore = params.replayStore || createReplayStore(params.env);
  const apiKeyStore = params.apiKeyStore || createApiKeyStore(params.env);
  const cacheKv = getCacheKv(params.env);
  const fetchImpl = params.fetchImpl || globalThis.fetch.bind(globalThis);
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const headers = params.request.headers;

  const apiKey = extractApiKey(headers) || params.fallbackApiKey || null;
  const solanaTx = headers.get("x-solana-tx") || params.fallbackSolanaTx || null;
  const paymentSigV2 = headers.get("payment-signature") || params.fallbackPaymentSignature || null;
  const paymentSigV1 = headers.get("x-payment") || null;
  const expectedMemo = headers.get("x-payment-memo") || params.fallbackMemo || null;

  // Dynamic rail readiness (cached in KV)
  const [ataState, facSupport, secFacSupport, solPrice] = await Promise.all([
    checkUsdcAtaInitialized({ config, cacheKv, fetchImpl, nowMs: nowSec * 1000 }),
    getFacilitatorSupport({ config, cacheKv, fetchImpl, nowMs: nowSec * 1000 }),
    getSecondaryFacilitatorSupport({ config, cacheKv, fetchImpl, nowMs: nowSec * 1000 }),
    getSolUsdPrice({ config, cacheKv, fetchImpl, nowMs: nowSec * 1000 }),
  ]);

  const challengeDefaults = {
    config,
    priceTier: params.priceTier,
    resourceUrl: params.resourceUrl,
    description: params.description,
    usdcAtaInitialized: ataState.initialized,
    feePayer: facSupport.feePayer || DEFAULT_PAYAI_FEE_PAYER,
    secondaryFeePayer: secFacSupport.feePayer || null,
    solUsdPrice: solPrice.usd,
    bazaarExtension: params.bazaarExtension || null,
  };

  // 1. API Key authentication
  if (apiKey) {
    const keyRes = await verifyAndConsumeApiKey({
      apiKey,
      apiKeyStore,
      requiresExports: Boolean(params.requiresExports),
      requiresSnapshotPack: Boolean(params.requiresSnapshotPack),
      requiresFilingDeltaPack: Boolean(params.requiresFilingDeltaPack),
      nowSeconds: nowSec,
    });
    if (keyRes.ok) {
      return {
        ok: true,
        rail: "api-key",
        receipt: keyRes.receipt,
        responseHeaders: {
          "X-Payment-Receipt": encodeBase64Utf8(JSON.stringify(keyRes.receipt)),
          "X-API-Key-Remaining": String(keyRes.receipt.remainingCalls),
        },
      };
    }
    return {
      ok: false,
      code: keyRes.code,
      reason: keyRes.reason,
      challenge: buildPaymentChallenge({ ...challengeDefaults, reason: keyRes.reason, code: keyRes.code }),
      response: buildPaymentRequiredResponse(
        { ...challengeDefaults, reason: keyRes.reason, code: keyRes.code },
        params.extraCorsHeaders
      ),
    };
  }

  // 2. Direct Solana Mainnet Tx-Proof
  if (solanaTx) {
    const res = await verifySolanaTxProof({
      signature: solanaTx,
      config,
      priceTier: params.priceTier,
      replayStore,
      cacheKv,
      expectedMemo,
      endpoint: params.endpoint,
      fetchImpl,
      nowSeconds: nowSec,
    });

    if (res.ok) {
      return {
        ok: true,
        rail: "solana-tx-proof",
        receipt: res.receipt,
        responseHeaders: {
          "X-Payment-Receipt": encodeBase64Utf8(JSON.stringify(res.receipt)),
        },
      };
    }

    return {
      ok: false,
      code: res.code,
      reason: res.reason,
      challenge: buildPaymentChallenge({
        ...challengeDefaults,
        reason: res.reason,
        code: res.code,
        details: res.details,
      }),
      response: buildPaymentRequiredResponse(
        {
          ...challengeDefaults,
          reason: res.reason,
          code: res.code,
          details: res.details,
        },
        params.extraCorsHeaders
      ),
    };
  }

  // 3. x402 v2 / v1 Facilitator Proof
  if (paymentSigV2 || paymentSigV1) {
    const res = await verifyX402Payment({
      headerValue: paymentSigV2 || paymentSigV1,
      headerName: paymentSigV2 ? "PAYMENT-SIGNATURE" : "X-PAYMENT",
      config,
      priceTier: params.priceTier,
      resourceUrl: params.resourceUrl,
      description: params.description,
      replayStore,
      cacheKv,
      endpoint: params.endpoint,
      fetchImpl,
      usdcAtaInitialized: ataState.initialized,
      feePayer: facSupport.feePayer || DEFAULT_PAYAI_FEE_PAYER,
      secondaryFeePayer: secFacSupport.feePayer || null,
      bazaarExtension: params.bazaarExtension,
    });

    if (res.ok) {
      return {
        ok: true,
        rail: "x402",
        receipt: res.receipt,
        settlementPayload: res.settlementPayload,
        responseHeaders: {
          "PAYMENT-RESPONSE": res.paymentResponseHeader,
          "X-Payment-Receipt": encodeBase64Utf8(JSON.stringify(res.receipt)),
        },
      };
    }

    return {
      ok: false,
      code: res.code,
      reason: res.reason,
      challenge: buildPaymentChallenge({
        ...challengeDefaults,
        reason: res.reason,
        code: res.code,
        details: res.details,
      }),
      response: buildPaymentRequiredResponse(
        {
          ...challengeDefaults,
          reason: res.reason,
          code: res.code,
          details: res.details,
        },
        params.extraCorsHeaders
      ),
    };
  }

  const defaultReason =
    "Payment required. Provide x402 `PAYMENT-SIGNATURE`, `X-Solana-Tx` signature, or `X-API-Key`.";
  return {
    ok: false,
    code: "PAYMENT_REQUIRED",
    reason: defaultReason,
    challenge: buildPaymentChallenge({ ...challengeDefaults, reason: defaultReason }),
    response: buildPaymentRequiredResponse(
      { ...challengeDefaults, reason: defaultReason },
      params.extraCorsHeaders
    ),
  };
}
