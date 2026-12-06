/**
 * Cloudflare Worker Entrypoint — SEC EDGAR Form D & Crypto-ETF Intelligence API + Remote MCP Server.
 */

import {
  SecClient,
  DEFAULT_SEC_USER_AGENT,
  normalizeCik,
  filingsToCsv,
  cryptoEtfToCsv,
  recordsToJsonl,
} from "./sec.js";
import {
  enforcePayment,
  getPaymentConfig,
  createReplayStore,
  createApiKeyStore,
  getCacheKv,
  checkUsdcAtaInitialized,
  getFacilitatorSupport,
  getSecondaryFacilitatorSupport,
  getSolUsdPrice,
  redeemApiKey,
  verifyAndConsumeApiKey,
  extractApiKey,
  buildBazaarExtension,
  CREDIT_PACK_TIERS,
  formatAtomic,
} from "./payments.js";
import { buildOpenApiSpec, buildWellKnownX402, buildX402Manifest, buildMcpServerCard, buildLlmsTxt } from "./manifests.js";
import { renderLandingPage } from "./landing.js";
import { handleMcpRequest } from "./mcp.js";
import {
  getCryptoFilingDeltaSample,
  validateCryptoFilingDeltaParams,
  queryCryptoFilingDeltas,
  getCryptoFilingDeltaPack,
} from "./filing_deltas.js";
import { CRYPTO_FILING_DELTAS_SNAPSHOT } from "./filing_deltas_data.js";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Accept, Authorization, X-API-Key, X-Solana-Tx, X-Payment-Memo, PAYMENT-SIGNATURE, X-PAYMENT",
  "Access-Control-Expose-Headers":
    "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-Payment-Required, X-Payment-Receipt, X-API-Key-Remaining, Retry-After",
};

/**
 * KV-backed daily IP rate limiter (20/day/IP) with in-memory fallback for unit tests.
 */
export class PreviewRateLimiter {
  constructor(maxPerDay = 20, cacheKv = null) {
    this.maxPerDay = maxPerDay;
    this.cacheKv = cacheKv;
    this.buckets = new Map();
  }

  async check(request, nowMs = Date.now()) {
    const ip =
      request.headers.get("cf-connecting-ip") ||
      (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() ||
      "anonymous";
    const dayStr = new Date(nowMs).toISOString().slice(0, 10);
    const key = `rl:preview:${dayStr}:${ip}`;

    const nextMidnightMs = Date.parse(`${dayStr}T00:00:00.000Z`) + 86_400_000;
    const resetSeconds = Math.max(1, Math.ceil((nextMidnightMs - nowMs) / 1000));

    let count = 0;
    if (this.cacheKv) {
      try {
        const raw = await this.cacheKv.get(key);
        if (raw) count = Number(raw) || 0;
      } catch {
        // Fallback to memory
      }
    } else {
      count = this.buckets.get(key) || 0;
    }

    if (count >= this.maxPerDay) {
      return { allowed: false, remaining: 0, limit: this.maxPerDay, resetSeconds };
    }

    const nextCount = count + 1;
    if (this.buckets.size > 5000) this.buckets.clear();
    this.buckets.set(key, nextCount);

    if (this.cacheKv) {
      try {
        await this.cacheKv.put(key, String(nextCount), { expirationTtl: 86_400 });
      } catch {
        // Non-fatal
      }
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxPerDay - nextCount),
      limit: this.maxPerDay,
      resetSeconds,
    };
  }
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function textResponse(body, contentType, status = 200, extraHeaders = {}) {
  return new Response(body, {
    status,
    headers: {
      "Content-Type": contentType,
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

function parseBoolParam(raw, defaultValue) {
  if (raw === null || raw === undefined || raw === "") return defaultValue;
  const v = String(raw).trim().toLowerCase();
  if (v === "true" || v === "1" || v === "yes") return true;
  if (v === "false" || v === "0" || v === "no") return false;
  return defaultValue;
}

function parseOptionalNumber(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function validateIsoDate(raw) {
  if (!raw) return null;
  const s = String(raw).trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

function parseFormatParam(raw) {
  const f = String(raw || "json").trim().toLowerCase();
  if (f === "csv" || f === "jsonl" || f === "json") return f;
  return null;
}

const defaultMemoryLimiter = new PreviewRateLimiter(20, null);

/**
 * Create a Worker fetch handler with optional injected dependencies for clean unit/integration testing.
 */
export function createWorkerHandler(deps = {}) {
  return {
    async fetch(request, env = {}, _ctx) {
      const url = new URL(request.url);
      const pathname = url.pathname.replace(/\/+$/, "") || "/";
      const baseUrl = (env.SERVICE_BASE_URL ? String(env.SERVICE_BASE_URL).trim() : "") || url.origin;
      const cleanBaseUrl = baseUrl.replace(/\/+$/, "");

      if (request.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      const cacheKv = getCacheKv(env);
      const secClient =
        deps.secClient ||
        new SecClient({
          userAgent: env.SEC_USER_AGENT || DEFAULT_SEC_USER_AGENT,
          minIntervalMs: env.SEC_MIN_INTERVAL_MS !== undefined ? Number(env.SEC_MIN_INTERVAL_MS) : 260,
          cacheKv,
        });

      const replayStore = deps.replayStore || createReplayStore(env);
      const apiKeyStore = deps.apiKeyStore || createApiKeyStore(env);
      const paymentFetch = deps.paymentFetch || globalThis.fetch.bind(globalThis);
      const previewLimitPerDay = Math.max(
        1,
        Number(env.PREVIEW_RATE_LIMIT_PER_DAY || env.PREVIEW_RATE_LIMIT_PER_MIN) || 20
      );
      const previewLimiter =
        deps.previewLimiter ||
        (cacheKv
          ? new PreviewRateLimiter(previewLimitPerDay, cacheKv)
          : previewLimitPerDay === defaultMemoryLimiter.maxPerDay
            ? defaultMemoryLimiter
            : new PreviewRateLimiter(previewLimitPerDay, null));

      const nowSec = deps.nowSeconds ? deps.nowSeconds() : Math.floor(Date.now() / 1000);
      const cfg = getPaymentConfig(env);

      const getDynamicState = async () => {
        const [ataState, facSupport, secFacSupport, solPrice] = await Promise.all([
          checkUsdcAtaInitialized({ config: cfg, cacheKv, fetchImpl: paymentFetch, nowMs: nowSec * 1000 }),
          getFacilitatorSupport({ config: cfg, cacheKv, fetchImpl: paymentFetch, nowMs: nowSec * 1000 }),
          getSecondaryFacilitatorSupport({ config: cfg, cacheKv, fetchImpl: paymentFetch, nowMs: nowSec * 1000 }),
          getSolUsdPrice({ config: cfg, cacheKv, fetchImpl: paymentFetch, nowMs: nowSec * 1000 }),
        ]);
        return {
          usdcAtaInitialized: ataState.initialized,
          ataState,
          feePayer: facSupport.feePayer,
          secondaryFeePayer: secFacSupport.feePayer || null,
          facSupport,
          secFacSupport,
          solUsdPrice: solPrice.usd,
          solPrice,
        };
      };

      // 1. GET / — Landing page & documentation
      if (pathname === "/" && request.method === "GET") {
        const dynamicState = await getDynamicState();
        return new Response(renderLandingPage(cleanBaseUrl, env, dynamicState), {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Cache-Control": "public, max-age=120",
            ...CORS_HEADERS,
          },
        });
      }

      // 2. GET /health
      if (pathname === "/health" && request.method === "GET") {
        const dynamicState = await getDynamicState();
        const activeX402Assets = dynamicState.usdcAtaInitialized ? ["USDC", "USDT"] : ["USDT"];
        return jsonResponse({
          status: "ok",
          service: env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence",
          version: env.SERVICE_VERSION || "2.1.1",
          origin: cleanBaseUrl,
          timestamp: new Date(nowSec * 1000).toISOString(),
          usdc_ata_initialized: dynamicState.usdcAtaInitialized,
          active_x402_assets: activeX402Assets,
          kv: {
            FORMD_PAYMENT_REPLAY_KV: Boolean(env.FORMD_PAYMENT_REPLAY_KV || env.PAYMENT_REPLAY_KV),
            FORMD_API_KEYS_KV: Boolean(env.FORMD_API_KEYS_KV || env.API_KEYS_KV),
            FORMD_SEC_CACHE_KV: Boolean(cacheKv),
            replayStoreMode: replayStore.mode,
            apiKeyStoreMode: apiKeyStore.mode,
          },
          sec: {
            userAgentConfigured: Boolean(env.SEC_USER_AGENT || DEFAULT_SEC_USER_AGENT),
            minIntervalMs: secClient.minIntervalMs,
            cacheMode: cacheKv ? "kv+memory" : "memory",
          },
          payments: {
            usdc_ata_initialized: dynamicState.usdcAtaInitialized,
            active_x402_assets: activeX402Assets,
            ataCheckSource: dynamicState.ataState.source,
            solUsdSpotPrice: dynamicState.solUsdPrice,
            solPriceSource: dynamicState.solPrice.source,
            solanaTxProof: {
              active: true,
              recipientWallet: cfg.recipientWallet,
              usdtAta: cfg.usdtAta,
              usdtAtaInitialized: true,
              usdcAta: cfg.usdcAta,
              usdcAtaInitialized: dynamicState.usdcAtaInitialized,
              rpcUrl: cfg.solanaRpcUrl,
            },
            x402: {
              active: Boolean(cfg.x402FacilitatorUrl),
              facilitator: cfg.x402FacilitatorUrl,
              fallbackFacilitator: cfg.x402FallbackFacilitatorUrl,
              feePayer: dynamicState.feePayer,
              secondaryFeePayer: dynamicState.secondaryFeePayer,
              feePayerSource: dynamicState.facSupport.source,
              network: cfg.x402Network,
              payTo: cfg.x402PayTo,
              activeAssets: activeX402Assets,
            },
            pricing: {
              filingsUsd: cfg.pricing.filings.usd,
              companyUsd: cfg.pricing.company.usd,
              cryptoEtfUsd: cfg.pricing.crypto_etf.usd,
              snapshotPackUsd: cfg.pricing.snapshot_pack.usd,
              cryptoFilingDeltasUsd: cfg.pricing.crypto_filing_deltas.usd,
              cryptoFilingDeltaPackUsd: cfg.pricing.crypto_filing_delta_pack.usd,
              creditPacks: Object.values(CREDIT_PACK_TIERS).map((t) => ({
                tier: t.id,
                usd: t.usdStr,
                calls: t.calls,
              })),
            },
            cryptoFilingDeltasSnapshot: {
              packId: CRYPTO_FILING_DELTAS_SNAPSHOT.pack_id,
              asOf: CRYPTO_FILING_DELTAS_SNAPSHOT.as_of,
              windowStart: CRYPTO_FILING_DELTAS_SNAPSHOT.window_start,
              windowEnd: CRYPTO_FILING_DELTAS_SNAPSHOT.window_end,
              recordCount: CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.record_count,
              sha256Jsonl: CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.sha256_jsonl,
            },
          },
        });
      }

      // 3. GET /openapi.json
      if (pathname === "/openapi.json" && request.method === "GET") {
        const dynamicState = await getDynamicState();
        return jsonResponse(buildOpenApiSpec(cleanBaseUrl, env, dynamicState), 200, {
          "Cache-Control": "public, max-age=120",
        });
      }

      // 4. GET /.well-known/mcp/server-card.json
      if (pathname === "/.well-known/mcp/server-card.json" && request.method === "GET") {
        const dynamicState = await getDynamicState();
        return jsonResponse(buildMcpServerCard(cleanBaseUrl, env, dynamicState), 200, {
          "Cache-Control": "public, max-age=120",
        });
      }

      // 5. GET /.well-known/x402.json
      if (pathname === "/.well-known/x402.json" && request.method === "GET") {
        const dynamicState = await getDynamicState();
        return jsonResponse(buildX402Manifest(cleanBaseUrl, env, dynamicState), 200, {
          "Cache-Control": "public, max-age=120",
        });
      }

      // 5a. GET /.well-known/x402
      if (pathname === "/.well-known/x402" && request.method === "GET") {
        return jsonResponse(buildWellKnownX402(cleanBaseUrl), 200, {
          "Cache-Control": "public, max-age=120",
        });
      }

      // 5a2. GET /.well-known/paycheck.json (Lumiere PayCheck seller declaration)
      if (pathname === "/.well-known/paycheck.json" && request.method === "GET") {
        const payTo = env.SOLANA_PAY_TO || "CU3jGXaBX3TLR24iY9SPcoFWbg5vKpyFKQMjuk9DFckt";
        return jsonResponse(
          {
            payTo: [payTo],
            requests: {
              "/v1/startups": { method: "GET", query: { limit: "5" } },
              "/v1/filings": { method: "GET", query: { limit: "5" } },
              "/v1/crypto-etf": { method: "GET", query: { limit: "5" } },
            },
          },
          200,
          { "Cache-Control": "public, max-age=300" }
        );
      }

      // 5b. GET /llms.txt
      if (pathname === "/llms.txt" && request.method === "GET") {
        const dynamicState = await getDynamicState();
        return textResponse(buildLlmsTxt(cleanBaseUrl, env, dynamicState), "text/plain; charset=utf-8", 200, {
          "Cache-Control": "public, max-age=120",
        });
      }

      // 6. GET /v1/preview — Free rate-limited preview (up to 5 recent cleaned operating-company filings)
      if (pathname === "/v1/preview" && request.method === "GET") {
        const rl = await previewLimiter.check(request, nowSec * 1000);
        if (!rl.allowed) {
          return jsonResponse(
            {
              error: "Daily rate limit exceeded for free /v1/preview endpoint (20/day/IP).",
              code: "PREVIEW_RATE_LIMITED",
              retryAfterSeconds: rl.resetSeconds,
              upgradeHint: "Use paid /v1/filings with x402 PAYMENT-SIGNATURE, X-Solana-Tx, or X-API-Key.",
            },
            429,
            { "Retry-After": String(rl.resetSeconds) }
          );
        }

        const state = url.searchParams.get("state") || undefined;
        const requestedLimit = Number(url.searchParams.get("limit")) || 5;
        const limit = Math.max(1, Math.min(requestedLimit, 5));

        try {
          const data = await secClient.searchFormDFilings({
            state,
            excludeFunds: true,
            includeSpvs: false,
            limit,
            maxCandidates: 18,
          });

          return jsonResponse(
            {
              mode: "preview_free",
              rateLimitRemainingToday: rl.remaining,
              upgradeEndpoint: `${cleanBaseUrl}/v1/filings`,
              ...data,
            },
            200,
            { "Cache-Control": "public, max-age=60" }
          );
        } catch (err) {
          return jsonResponse(
            {
              error: "Failed to fetch preview filings from SEC EDGAR.",
              details: err instanceof Error ? err.message : String(err),
            },
            502
          );
        }
      }

      // 7. GET /v1/crypto-etf/preview — Free rate-limited preview (up to 5 recent Crypto-ETF filings)
      if (pathname === "/v1/crypto-etf/preview" && request.method === "GET") {
        const rl = await previewLimiter.check(request, nowSec * 1000);
        if (!rl.allowed) {
          return jsonResponse(
            {
              error: "Daily rate limit exceeded for free /v1/crypto-etf/preview endpoint (20/day/IP).",
              code: "PREVIEW_RATE_LIMITED",
              retryAfterSeconds: rl.resetSeconds,
              upgradeHint: "Use paid /v1/crypto-etf with x402 PAYMENT-SIGNATURE, X-Solana-Tx, or X-API-Key.",
            },
            429,
            { "Retry-After": String(rl.resetSeconds) }
          );
        }

        const asset = url.searchParams.get("asset") || undefined;
        const requestedLimit = Number(url.searchParams.get("limit")) || 5;
        const limit = Math.max(1, Math.min(requestedLimit, 5));

        try {
          const data = await secClient.searchCryptoEtfFilings({ asset, limit });
          return jsonResponse(
            {
              mode: "preview_free",
              rateLimitRemainingToday: rl.remaining,
              upgradeEndpoint: `${cleanBaseUrl}/v1/crypto-etf`,
              ...data,
            },
            200,
            { "Cache-Control": "public, max-age=60" }
          );
        } catch (err) {
          return jsonResponse(
            {
              error: "Failed to fetch crypto-ETF preview filings from SEC EDGAR.",
              details: err instanceof Error ? err.message : String(err),
            },
            502
          );
        }
      }

      // 8. POST /v1/keys/redeem — Redeem confirmed Solana tx for durable API key pack
      if (pathname === "/v1/keys/redeem" && request.method === "POST") {
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: "Invalid JSON body." }, 400);
        }

        const signature = body?.signature || body?.txSignature;
        const tier = body?.tier || null;
        if (!signature) {
          return jsonResponse(
            {
              error: "Missing `signature` (confirmed Solana Mainnet transaction signature).",
              code: "MISSING_SIGNATURE",
              availableTiers: Object.values(CREDIT_PACK_TIERS).map((t) => ({
                tier: t.id,
                usd: t.usdStr,
                calls: t.calls,
                description: t.description,
              })),
            },
            400
          );
        }

        const res = await redeemApiKey({
          signature,
          requestedTier: tier,
          config: cfg,
          replayStore,
          apiKeyStore,
          cacheKv,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
        });

        if (!res.ok) {
          return jsonResponse(
            {
              error: res.reason,
              code: res.code,
              ...(res.details ? { details: res.details } : {}),
            },
            res.status || 402
          );
        }

        return jsonResponse({
          status: "issued",
          apiKey: res.apiKey,
          headerUsage: `X-API-Key: ${res.apiKey}`,
          ...res.record,
        });
      }

      // 9. GET /v1/keys/status — Check API key balance without consuming quota
      if (pathname === "/v1/keys/status" && request.method === "GET") {
        const apiKey = extractApiKey(request.headers);
        if (!apiKey) {
          return jsonResponse({ error: "Provide `X-API-Key` or `Authorization: Bearer <key>` header." }, 401);
        }
        const statusRes = await verifyAndConsumeApiKey({
          apiKey,
          apiKeyStore,
          consume: false,
          nowSeconds: nowSec,
        });
        if (!statusRes.ok) {
          return jsonResponse({ error: statusRes.reason, code: statusRes.code }, 401);
        }
        return jsonResponse({ status: "active", ...statusRes.record });
      }

      // 10. GET /v1/filings & GET /v1/startups — Paid filterable Form D search ($0.05)
      if ((pathname === "/v1/filings" || pathname === "/v1/startups") && request.method === "GET") {
        const isStartupsOnly = pathname === "/v1/startups";
        const startRaw = url.searchParams.get("startDate") || url.searchParams.get("startdt");
        const endRaw = url.searchParams.get("endDate") || url.searchParams.get("enddt");
        if (startRaw && !validateIsoDate(startRaw)) {
          return jsonResponse({ error: "Invalid startDate format. Expected YYYY-MM-DD." }, 400);
        }
        if (endRaw && !validateIsoDate(endRaw)) {
          return jsonResponse({ error: "Invalid endDate format. Expected YYYY-MM-DD." }, 400);
        }
        const format = parseFormatParam(url.searchParams.get("format"));
        if (!format) {
          return jsonResponse({ error: "Invalid format. Expected json, jsonl, or csv." }, 400);
        }

        const gate = await enforcePayment({
          request,
          env,
          priceTier: isStartupsOnly ? "startups" : "filings",
          resourceUrl: `${cleanBaseUrl}${pathname}${url.search}`,
          description: isStartupsOnly
            ? "Curated SEC EDGAR Operating-Startup Form D filings (funds & SPVs excluded)"
            : "Structured SEC EDGAR Form D / D/A filings (up to 25 results)",
          endpoint: `GET ${pathname}`,
          requiresExports: format !== "json",
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            method: "GET",
            queryParams: { state: "CA", limit: "10", excludeFunds: "true" },
            exampleOutput: { filings: [], meta: { returnedCount: 10 } },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        const maxFilings = Math.max(1, Math.min(Number(env.MAX_FILINGS_PER_REQUEST) || 25, 25));
        const requestedLimit = Number(url.searchParams.get("limit")) || 10;
        const limit = Math.max(1, Math.min(requestedLimit, maxFilings));

        try {
          const data = await secClient.searchFormDFilings({
            startDate: startRaw ? validateIsoDate(startRaw) : undefined,
            endDate: endRaw ? validateIsoDate(endRaw) : undefined,
            state: url.searchParams.get("state") || undefined,
            minAmountSold: parseOptionalNumber(url.searchParams.get("minAmountSold")),
            maxAmountSold: parseOptionalNumber(url.searchParams.get("maxAmountSold")),
            industry: url.searchParams.get("industry") || undefined,
            q: url.searchParams.get("q") || undefined,
            excludeFunds: isStartupsOnly ? true : parseBoolParam(url.searchParams.get("excludeFunds"), true),
            includeSpvs: isStartupsOnly ? false : parseBoolParam(url.searchParams.get("includeSpvs"), false),
            formType: url.searchParams.get("formType") || "all",
            limit,
          });

          if (format === "csv") {
            return textResponse(filingsToCsv(data.filings), "text/csv; charset=utf-8", 200, {
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="formd-filings.csv"',
              ...gate.responseHeaders,
            });
          }
          if (format === "jsonl") {
            return textResponse(recordsToJsonl(data.filings), "application/x-ndjson; charset=utf-8", 200, {
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="formd-filings.jsonl"',
              ...gate.responseHeaders,
            });
          }

          return jsonResponse(
            {
              paymentReceipt: gate.receipt,
              ...data,
            },
            200,
            {
              "Cache-Control": "no-store",
              ...gate.responseHeaders,
            }
          );
        } catch (err) {
          return jsonResponse(
            {
              error: "Upstream SEC EDGAR query failed after payment verification.",
              paymentReceipt: gate.receipt,
              details: err instanceof Error ? err.message : String(err),
            },
            502,
            gate.responseHeaders
          );
        }
      }

      // 11. GET /v1/filings/:accession — Paid single Form D / D/A lookup ($0.05)
      const accessionMatch = /^\/v1\/filings\/([^/]+)$/.exec(pathname);
      if (accessionMatch && request.method === "GET") {
        const rawAccession = decodeURIComponent(accessionMatch[1]);
        const gate = await enforcePayment({
          request,
          env,
          priceTier: "filing",
          resourceUrl: `${cleanBaseUrl}/v1/filings/${rawAccession}`,
          description: `Parsed SEC EDGAR Form D / D/A filing for accession ${rawAccession}`,
          endpoint: `GET /v1/filings/${rawAccession}`,
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            type: "http",
            method: "GET",
            routeTemplate: "/v1/filings/:accession",
            pathParams: { accession: rawAccession },
            pathParamsSchema: {
              properties: {
                accession: {
                  type: "string",
                  description: "SEC EDGAR Form D / D/A accession number",
                  examples: ["0002169001-26-000001"],
                },
              },
              required: ["accession"],
            },
            exampleOutput: { filing: { accessionNumber: rawAccession, entityName: "Example Corp" } },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        try {
          const filing = await secClient.getFormDByAccession(rawAccession);
          return jsonResponse(
            {
              paymentReceipt: gate.receipt,
              filing,
            },
            200,
            {
              "Cache-Control": "no-store",
              ...gate.responseHeaders,
            }
          );
        } catch (err) {
          const status = err?.status === 400 ? 400 : err?.status === 404 ? 404 : 502;
          return jsonResponse(
            {
              error: err instanceof Error ? err.message : String(err),
              paymentReceipt: gate.receipt,
            },
            status,
            gate.responseHeaders
          );
        }
      }

      // 12. GET /v1/company/:cik — Paid normalized Form D history + raise deltas ($0.05)
      const companyMatch = /^\/v1\/company\/([^/]+)$/.exec(pathname);
      if (companyMatch && request.method === "GET") {
        const rawCik = decodeURIComponent(companyMatch[1]);
        const normCik = normalizeCik(rawCik);
        if (!normCik) {
          return jsonResponse(
            { error: "Invalid CIK path parameter. Expected numeric SEC CIK (e.g. /v1/company/0002163917)." },
            400
          );
        }

        const gate = await enforcePayment({
          request,
          env,
          priceTier: "company",
          resourceUrl: `${cleanBaseUrl}/v1/company/${normCik.padded}`,
          description: `Normalized SEC Form D / D/A history and raise deltas for CIK ${normCik.padded}`,
          endpoint: `GET /v1/company/${normCik.padded}`,
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            type: "http",
            method: "GET",
            routeTemplate: "/v1/company/:cik",
            pathParams: { cik: normCik.padded },
            pathParamsSchema: {
              properties: {
                cik: {
                  type: "string",
                  description: "SEC Central Index Key (1-10 digits)",
                  examples: ["0002163917"],
                },
              },
              required: ["cik"],
            },
            exampleOutput: { cik: normCik.padded, companyName: "Example Corp", filings: [] },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        const limit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 15, 30));

        try {
          const history = await secClient.getCompanyFormDHistory(normCik.padded, { limit });
          return jsonResponse(
            {
              paymentReceipt: gate.receipt,
              ...history,
            },
            200,
            {
              "Cache-Control": "no-store",
              ...gate.responseHeaders,
            }
          );
        } catch (err) {
          const status = err?.status === 404 ? 404 : 502;
          return jsonResponse(
            {
              error:
                status === 404
                  ? `No SEC EDGAR submission record found for CIK ${normCik.padded}.`
                  : "Upstream SEC EDGAR company history fetch failed.",
              paymentReceipt: gate.receipt,
              details: err instanceof Error ? err.message : String(err),
            },
            status,
            gate.responseHeaders
          );
        }
      }

      // 13. GET /v1/crypto-etf — Paid Crypto-ETF & Digital-Asset Treasury SEC filings ($0.15)
      if (pathname === "/v1/crypto-etf" && request.method === "GET") {
        const startRaw = url.searchParams.get("startDate") || url.searchParams.get("startdt");
        const endRaw = url.searchParams.get("endDate") || url.searchParams.get("enddt");
        if (startRaw && !validateIsoDate(startRaw)) {
          return jsonResponse({ error: "Invalid startDate format. Expected YYYY-MM-DD." }, 400);
        }
        if (endRaw && !validateIsoDate(endRaw)) {
          return jsonResponse({ error: "Invalid endDate format. Expected YYYY-MM-DD." }, 400);
        }
        const format = parseFormatParam(url.searchParams.get("format"));
        if (!format) {
          return jsonResponse({ error: "Invalid format. Expected json, jsonl, or csv." }, 400);
        }

        const gate = await enforcePayment({
          request,
          env,
          priceTier: "crypto_etf",
          resourceUrl: `${cleanBaseUrl}/v1/crypto-etf${url.search}`,
          description: "Spot/Futures Crypto-ETF & Digital-Asset Treasury SEC filings (S-1, 19b-4, 8-K, 424B3, N-1A)",
          endpoint: "GET /v1/crypto-etf",
          requiresExports: format !== "json",
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            method: "GET",
            queryParams: { asset: "SOL", limit: "15" },
            exampleOutput: { filings: [], meta: { returnedCount: 15 } },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        try {
          const data = await secClient.searchCryptoEtfFilings({
            asset: url.searchParams.get("asset") || undefined,
            forms: url.searchParams.get("forms") || undefined,
            startDate: startRaw ? validateIsoDate(startRaw) : undefined,
            endDate: endRaw ? validateIsoDate(endRaw) : undefined,
            q: url.searchParams.get("q") || undefined,
            limit: Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 15, 50)),
          });

          if (format === "csv") {
            return textResponse(cryptoEtfToCsv(data.filings), "text/csv; charset=utf-8", 200, {
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="crypto-etf-filings.csv"',
              ...gate.responseHeaders,
            });
          }
          if (format === "jsonl") {
            return textResponse(recordsToJsonl(data.filings), "application/x-ndjson; charset=utf-8", 200, {
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="crypto-etf-filings.jsonl"',
              ...gate.responseHeaders,
            });
          }

          return jsonResponse(
            {
              paymentReceipt: gate.receipt,
              ...data,
            },
            200,
            {
              "Cache-Control": "no-store",
              ...gate.responseHeaders,
            }
          );
        } catch (err) {
          return jsonResponse(
            {
              error: "Upstream SEC EDGAR crypto-ETF query failed after payment verification.",
              paymentReceipt: gate.receipt,
              details: err instanceof Error ? err.message : String(err),
            },
            502,
            gate.responseHeaders
          );
        }
      }

      // 14. GET /v1/packs/operating-startups-90d — 90-day Operating-Startup Snapshot Pack ($0.15 or Snapshot/Pro key)
      if (pathname === "/v1/packs/operating-startups-90d" && request.method === "GET") {
        const format = parseFormatParam(url.searchParams.get("format"));
        if (!format) {
          return jsonResponse({ error: "Invalid format. Expected json, jsonl, or csv." }, 400);
        }
        const snapshotLimit = Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 25, 25));

        const gate = await enforcePayment({
          request,
          env,
          priceTier: "snapshot_pack",
          resourceUrl: `${cleanBaseUrl}/v1/packs/operating-startups-90d${url.search}`,
          description: "90-day Operating-Startup Form D Snapshot Pack (JSON, JSONL, CSV)",
          endpoint: "GET /v1/packs/operating-startups-90d",
          requiresExports: format !== "json",
          requiresSnapshotPack: true,
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            type: "http",
            method: "GET",
            queryParams: { format, limit: String(snapshotLimit) },
            queryParamsSchema: {
              properties: {
                format: { type: "string", enum: ["json", "jsonl", "csv"], default: "json" },
                limit: { type: "integer", minimum: 1, maximum: 25, default: 25 },
              },
            },
            exampleOutput: { pack: "operating-startups-90d", filings: [] },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        try {
          const data = await secClient.getOperatingStartups90dPack({
            limit: Math.max(1, Math.min(Number(url.searchParams.get("limit")) || 25, 25)),
          });

          if (format === "csv") {
            return textResponse(filingsToCsv(data.filings), "text/csv; charset=utf-8", 200, {
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="operating-startups-90d.csv"',
              ...gate.responseHeaders,
            });
          }
          if (format === "jsonl") {
            return textResponse(recordsToJsonl(data.filings), "application/x-ndjson; charset=utf-8", 200, {
              "Cache-Control": "no-store",
              "Content-Disposition": 'attachment; filename="operating-startups-90d.jsonl"',
              ...gate.responseHeaders,
            });
          }

          return jsonResponse(
            {
              paymentReceipt: gate.receipt,
              ...data,
            },
            200,
            {
              "Cache-Control": "no-store",
              ...gate.responseHeaders,
            }
          );
        } catch (err) {
          return jsonResponse(
            {
              error: "Failed to build 90-day operating-startup snapshot pack.",
              paymentReceipt: gate.receipt,
              details: err instanceof Error ? err.message : String(err),
            },
            502,
            gate.responseHeaders
          );
        }
      }

      // 14b. GET /v1/crypto-filing-deltas/sample — FREE dated sample (<= 3 verified records + schema + loader snippet)
      if (pathname === "/v1/crypto-filing-deltas/sample" && request.method === "GET") {
        const sample = getCryptoFilingDeltaSample({ baseUrl: cleanBaseUrl });
        return jsonResponse(sample, 200, {
          "Cache-Control": "public, max-age=120",
        });
      }

      // 14c. GET /v1/crypto-filing-deltas — Paid filterable SEC Crypto-ETF & Treasury filing deltas ($0.05)
      if (pathname === "/v1/crypto-filing-deltas" && request.method === "GET") {
        const rawParams = {
          since: url.searchParams.get("since"),
          limit: url.searchParams.get("limit"),
          cik: url.searchParams.get("cik"),
          form: url.searchParams.get("form"),
          category: url.searchParams.get("category"),
          cursor: url.searchParams.get("cursor"),
        };
        const check = validateCryptoFilingDeltaParams(rawParams);
        if (!check.ok) {
          return jsonResponse({ error: check.error, code: check.code }, check.status || 400);
        }

        const gate = await enforcePayment({
          request,
          env,
          priceTier: "crypto_filing_deltas",
          resourceUrl: `${cleanBaseUrl}/v1/crypto-filing-deltas${url.search}`,
          description:
            "Filterable, deduplicated SEC Crypto-ETF & Digital-Asset Treasury watchlist filing deltas ($0.05)",
          endpoint: "GET /v1/crypto-filing-deltas",
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            method: "GET",
            queryParams: { since: "2026-11-15", limit: "5" },
            exampleOutput: {
              pack_id: CRYPTO_FILING_DELTAS_SNAPSHOT.pack_id,
              as_of: CRYPTO_FILING_DELTAS_SNAPSHOT.as_of,
              count: 5,
              records: [],
              coverage_gaps: [],
            },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        const result = queryCryptoFilingDeltas(rawParams);
        if (!result.ok) {
          return jsonResponse({ error: result.error, code: result.code }, result.status || 400, gate.responseHeaders);
        }

        return jsonResponse(
          {
            paymentReceipt: gate.receipt,
            ...result.data,
          },
          200,
          {
            "Cache-Control": "no-store",
            ...gate.responseHeaders,
          }
        );
      }

      // 14d. GET /v1/crypto-filing-deltas/packs/latest — Paid $5.00 full 20-business-day JSONL pack + SHA-256 manifest
      if (pathname === "/v1/crypto-filing-deltas/packs/latest" && request.method === "GET") {
        const gate = await enforcePayment({
          request,
          env,
          priceTier: "crypto_filing_delta_pack",
          resourceUrl: `${cleanBaseUrl}/v1/crypto-filing-deltas/packs/latest`,
          description:
            "Full 20-business-day SEC Crypto-ETF & Digital-Asset Treasury Filing Delta Pack (typed JSONL + SHA-256 manifest + watchlist CIK map + Python/Node loader)",
          endpoint: "GET /v1/crypto-filing-deltas/packs/latest",
          requiresFilingDeltaPack: true,
          replayStore,
          apiKeyStore,
          fetchImpl: paymentFetch,
          nowSeconds: nowSec,
          extraCorsHeaders: CORS_HEADERS,
          bazaarExtension: buildBazaarExtension({
            method: "GET",
            queryParams: {},
            exampleOutput: {
              pack_id: CRYPTO_FILING_DELTAS_SNAPSHOT.pack_id,
              as_of: CRYPTO_FILING_DELTAS_SNAPSHOT.as_of,
              manifest: {
                record_count: CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.record_count,
                sha256_jsonl: CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.sha256_jsonl,
              },
              jsonl: "...",
            },
          }),
        });

        if (!gate.ok) {
          return gate.response;
        }

        const pack = getCryptoFilingDeltaPack({ baseUrl: cleanBaseUrl });
        return jsonResponse(
          {
            paymentReceipt: gate.receipt,
            ...pack,
          },
          200,
          {
            "Cache-Control": "no-store",
            ...gate.responseHeaders,
          }
        );
      }

      // 15. POST /mcp — Streamable HTTP JSON-RPC 2.0 Remote MCP Server
      if (pathname === "/mcp") {
        if (request.method === "POST") {
          return handleMcpRequest({
            request,
            env,
            secClient,
            replayStore,
            apiKeyStore,
            paymentFetch,
            checkPreviewRateLimit: (req) => previewLimiter.check(req, nowSec * 1000),
            corsHeaders: CORS_HEADERS,
            baseUrl: cleanBaseUrl,
            nowSeconds: nowSec,
          });
        }
        return jsonResponse(
          {
            error: "Method Not Allowed. Send JSON-RPC 2.0 requests via POST /mcp.",
            protocol: "mcp-streamable-http-jsonrpc-2.0",
            methods: ["initialize", "tools/list", "tools/call", "ping"],
          },
          405,
          { Allow: "POST, OPTIONS" }
        );
      }

      return jsonResponse(
        {
          error: "Not Found",
          availableEndpoints: [
            "GET /",
            "GET /health",
            "GET /llms.txt",
            "GET /openapi.json",
            "GET /.well-known/mcp/server-card.json",
            "GET /.well-known/x402",
            "GET /.well-known/x402.json",
            "GET /v1/preview",
            "GET /v1/crypto-etf/preview",
            "GET /v1/filings",
            "GET /v1/filings/:accession",
            "GET /v1/startups",
            "GET /v1/company/:cik",
            "GET /v1/crypto-etf",
            "GET /v1/packs/operating-startups-90d",
            "GET /v1/crypto-filing-deltas/sample",
            "GET /v1/crypto-filing-deltas",
            "GET /v1/crypto-filing-deltas/packs/latest",
            "POST /v1/keys/redeem",
            "GET /v1/keys/status",
            "POST /mcp",
          ],
        },
        404
      );
    },
  };
}

export default createWorkerHandler();
