/**
 * Machine-readable discovery manifests:
 *  - GET /openapi.json (OpenAPI 3.1.0 with x-payment-info for Indexter/x402gle)
 *  - GET /.well-known/mcp/server-card.json (Remote MCP Streamable HTTP server card)
 *  - GET /.well-known/x402.json (x402 v2 + Solana + API key payment discovery manifest)
 */

import {
  getPaymentConfig,
  CREDIT_PACK_TIERS,
  DEFAULT_PAYAI_FEE_PAYER,
  USDC_ATA_RENT_DISCLOSURE,
  buildBazaarExtension,
  formatAtomic,
} from "./payments.js";
import { getMcpTools, MCP_PROTOCOL_VERSION } from "./mcp.js";
import { CRYPTO_FILING_DELTAS_SNAPSHOT } from "./filing_deltas_data.js";

function buildXPaymentInfo({ cfg, priceUsd, atomic6, dynamicState }) {
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const feePayer = dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER;
  const secondaryFeePayer = dynamicState?.secondaryFeePayer || null;
  const normalizedAmount = Number(priceUsd).toFixed(6);
  const activeAssets = usdcInit
    ? [
        { symbol: "USDC", mint: cfg.usdcMint, ata: cfg.usdcAta, amountAtomic: atomic6.toString(), decimals: 6 },
        { symbol: "USDT", mint: cfg.usdtMint, ata: cfg.usdtAta, amountAtomic: atomic6.toString(), decimals: 6 },
      ]
    : [
        { symbol: "USDT", mint: cfg.usdtMint, ata: cfg.usdtAta, amountAtomic: atomic6.toString(), decimals: 6 },
      ];

  return {
    protocols: [{ x402: {} }],
    x402Version: 2,
    price: {
      amount: normalizedAmount,
      mode: "fixed",
      currency: "USD",
    },
    priceUsd: Number(priceUsd),
    amountAtomic: atomic6.toString(),
    network: cfg.x402Network,
    networks: ["solana"],
    payTo: cfg.x402PayTo,
    facilitator: cfg.x402FacilitatorUrl || undefined,
    fallbackFacilitator: cfg.x402FallbackFacilitatorUrl || undefined,
    facilitators: [
      cfg.x402FacilitatorUrl,
      ...(secondaryFeePayer && secondaryFeePayer !== feePayer && cfg.x402FallbackFacilitatorUrl
        ? [cfg.x402FallbackFacilitatorUrl]
        : []),
    ].filter(Boolean),
    feePayer,
    feePayers: [...new Set([feePayer, secondaryFeePayer].filter(Boolean))],
    assets: activeAssets,
    directSolanaAssets: ["USDT", "USDC", "SOL"],
    alternativeAuth: ["solana-tx-proof", "api-key"],
  };
}

/**
 * Build OpenAPI 3.1.0 specification using the live request origin dynamically.
 */
export function buildOpenApiSpec(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.1.1";

  const authParams = [
    { name: "PAYMENT-SIGNATURE", in: "header", schema: { type: "string" }, description: "x402 v2 payment signature payload (base64 JSON)" },
    { name: "X-PAYMENT", in: "header", schema: { type: "string" }, description: "Legacy x402 v1 payment header" },
    { name: "X-Solana-Tx", in: "header", schema: { type: "string" }, description: "Confirmed Solana Mainnet transaction signature (SOL, USDT, or USDC)" },
    { name: "X-API-Key", in: "header", schema: { type: "string" }, description: "Prepaid API key redeemed via POST /v1/keys/redeem" },
  ];

  return {
    openapi: "3.1.0",
    info: {
      title: serviceName,
      version,
      description:
        "Real-time SEC EDGAR Form D & D/A operating-startup intelligence and Crypto-ETF / Digital-Asset Treasury filings API + Remote MCP server. Automatically strips Pooled Investment Funds & SPVs. Permissionless payment via PayAI x402 v2, direct Solana Mainnet tx-proof (SOL/USDT/USDC), or prepaid credit-pack API keys.",
      "x-guidance":
        "Free unauthenticated previews: GET /v1/preview (operating-startup Form D raises, 20/day/IP), GET /v1/crypto-etf/preview (Crypto-ETF & DAT filings, 20/day/IP), and GET /v1/crypto-filing-deltas/sample (3 verified watchlist filings + JSONL loader). Paid endpoints use x402 v2 PAYMENT-SIGNATURE (Solana Mainnet USDC or USDT via PayAI or Dexter), X-Solana-Tx (SOL/USDT/USDC), or X-API-Key (redeemed via POST /v1/keys/redeem). Paid Form D queries: GET /v1/filings ($0.01), GET /v1/startups ($0.01), GET /v1/filings/{accession} ($0.01), GET /v1/company/{cik} ($0.01). Paid Crypto-ETF queries: GET /v1/crypto-etf ($0.02), GET /v1/crypto-filing-deltas ($0.01), GET /v1/crypto-filing-deltas/packs/latest ($5.00 20-day JSONL + SHA-256 manifest).",
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/health": {
        get: {
          security: [],
          summary: "Health, KV bindings, and live Solana/x402 rail readiness",
          responses: { "200": { description: "Service health and active payment rail configuration" } },
        },
      },
      "/llms.txt": {
        get: {
          security: [],
          summary: "Agent-readable service index, endpoints, MCP tools, and Solana/x402 payment rails",
          responses: { "200": { description: "Plain-text Markdown llms.txt index" } },
        },
      },
      "/.well-known/x402.json": {
        get: {
          security: [],
          summary: "Machine-readable x402 v2 and Solana payment discovery manifest",
          responses: { "200": { description: "x402 discovery manifest" } },
        },
      },
      "/.well-known/x402": {
        get: {
          security: [],
          summary: "Standard x402 well-known discovery document (version 1 resources list)",
          responses: { "200": { description: "x402 v1 resource URL list" } },
        },
      },
      "/.well-known/mcp/server-card.json": {
        get: {
          security: [],
          summary: "Remote MCP Streamable HTTP server card with tool schemas and pricing",
          responses: { "200": { description: "MCP server card" } },
        },
      },
      "/v1/preview": {
        get: {
          security: [],
          summary: "Free rate-limited preview (20/day/IP) returning up to 5 cleaned operating-company Form D filings",
          parameters: [
            { name: "state", in: "query", schema: { type: "string" }, description: "Optional 2-letter US state code" },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 5, default: 5 } },
          ],
          responses: {
            "200": { description: "Up to 5 recent operating-company Form D filings" },
            "429": { description: "Daily preview rate limit exceeded" },
          },
        },
      },
      "/v1/crypto-etf/preview": {
        get: {
          security: [],
          summary: "Free rate-limited preview (20/day/IP) of up to 5 recent SEC Crypto-ETF & Digital-Asset Treasury filings",
          parameters: [
            { name: "asset", in: "query", schema: { type: "string" }, description: "Optional asset filter (BTC, ETH, SOL, XRP, MULTI_CRYPTO)" },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 5, default: 5 } },
          ],
          responses: {
            "200": { description: "Up to 5 recent crypto-ETF filings" },
            "429": { description: "Daily preview rate limit exceeded" },
          },
        },
      },
      "/v1/filings": {
        get: {
          summary: "Paid search of structured SEC EDGAR Form D / D/A filings",
          description: `Requires $${cfg.pricing.filings.usd} USD via x402 PAYMENT-SIGNATURE, X-Solana-Tx, or X-API-Key.`,
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.filings.usd, atomic6: cfg.pricing.filings.atomic6, dynamicState }),
          parameters: [
            { name: "startDate", in: "query", schema: { type: "string", format: "date" } },
            { name: "endDate", in: "query", schema: { type: "string", format: "date" } },
            { name: "state", in: "query", schema: { type: "string" } },
            { name: "minAmountSold", in: "query", schema: { type: "number" } },
            { name: "maxAmountSold", in: "query", schema: { type: "number" } },
            { name: "industry", in: "query", schema: { type: "string" } },
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "excludeFunds", in: "query", schema: { type: "boolean", default: true } },
            { name: "includeSpvs", in: "query", schema: { type: "boolean", default: false } },
            { name: "formType", in: "query", schema: { type: "string", enum: ["all", "D", "D/A"], default: "all" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 25, default: 10 } },
            { name: "format", in: "query", schema: { type: "string", enum: ["json", "jsonl", "csv"], default: "json" } },
            ...authParams,
          ],
          responses: {
            "200": { description: "Normalized Form D filings", content: { "application/json": { schema: { type: "object", properties: { filings: { type: "array", items: { type: "object" } }, count: { type: "integer" } } } } } },
            "402": { description: "Payment Required — x402 v2 PAYMENT-REQUIRED header + Solana tx-proof instructions" },
          },
        },
      },
      "/v1/filings/{accession}": {
        get: {
          summary: "Paid single Form D / D/A filing lookup by accession number",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.filings.usd, atomic6: cfg.pricing.filings.atomic6, dynamicState }),
          parameters: [
            { name: "accession", in: "path", required: true, schema: { type: "string", example: "0002168209-26-000001" }, example: "0002168209-26-000001", description: "SEC accession number (NNNNNNNNNN-NN-NNNNNN)" },
            ...authParams,
          ],
          responses: {
            "200": { description: "Parsed Form D record", content: { "application/json": { schema: { type: "object", properties: { filing: { type: "object" } } } } } },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/startups": {
        get: {
          summary: "Paid curated Operating-Startup Form D feed (excludes funds and SPVs)",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.startups.usd, atomic6: cfg.pricing.startups.atomic6, dynamicState }),
          parameters: [
            { name: "startDate", in: "query", schema: { type: "string", format: "date" } },
            { name: "endDate", in: "query", schema: { type: "string", format: "date" } },
            { name: "state", in: "query", schema: { type: "string" } },
            { name: "minAmountSold", in: "query", schema: { type: "number" } },
            { name: "industry", in: "query", schema: { type: "string" } },
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 25, default: 10 } },
            { name: "format", in: "query", schema: { type: "string", enum: ["json", "jsonl", "csv"], default: "json" } },
            ...authParams,
          ],
          responses: {
            "200": { description: "Operating-startup Form D filings", content: { "application/json": { schema: { type: "object", properties: { filings: { type: "array", items: { type: "object" } }, count: { type: "integer" } } } } } },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/company/{cik}": {
        get: {
          summary: "Paid normalized Form D history and chronological raise deltas for a CIK",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.company.usd, atomic6: cfg.pricing.company.atomic6, dynamicState }),
          parameters: [
            { name: "cik", in: "path", required: true, schema: { type: "string", example: "0002168209" }, example: "0002168209" },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 30, default: 15 } },
            ...authParams,
          ],
          responses: {
            "200": { description: "Normalized company Form D history with raise deltas", content: { "application/json": { schema: { type: "object", properties: { filings: { type: "array", items: { type: "object" } }, cik: { type: "string" } } } } } },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/crypto-etf": {
        get: {
          summary: "Paid Crypto-ETF & Digital-Asset Treasury SEC Filings feed (S-1, 19b-4, 8-K, 424B3, N-1A)",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.crypto_etf.usd, atomic6: cfg.pricing.crypto_etf.atomic6, dynamicState }),
          parameters: [
            { name: "asset", in: "query", schema: { type: "string" }, description: "BTC, ETH, SOL, XRP, MULTI_CRYPTO, ALTCOIN, DIGITAL_ASSET_TREASURY" },
            { name: "forms", in: "query", schema: { type: "string" } },
            { name: "startDate", in: "query", schema: { type: "string", format: "date" } },
            { name: "endDate", in: "query", schema: { type: "string", format: "date" } },
            { name: "q", in: "query", schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50, default: 15 } },
            { name: "format", in: "query", schema: { type: "string", enum: ["json", "jsonl", "csv"], default: "json" } },
            ...authParams,
          ],
          responses: {
            "200": { description: "Structured crypto ETF and digital-asset treasury SEC filings", content: { "application/json": { schema: { type: "object", properties: { filings: { type: "array", items: { type: "object" } }, count: { type: "integer" } } } } } },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/packs/operating-startups-90d": {
        get: {
          summary: "90-day Operating-Startup Form D Snapshot Pack (JSON, JSONL, or CSV export)",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.snapshot_pack.usd, atomic6: cfg.pricing.snapshot_pack.atomic6, dynamicState }),
          parameters: [
            { name: "format", in: "query", schema: { type: "string", enum: ["json", "jsonl", "csv"], default: "json" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 25, default: 25 } },
            ...authParams,
          ],
          responses: {
            "200": { description: "90-day cleaned operating-startup Form D snapshot pack", content: { "application/json": { schema: { type: "object", properties: { filings: { type: "array", items: { type: "object" } }, count: { type: "integer" } } } } } },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/crypto-filing-deltas/sample": {
        get: {
          security: [],
          summary: "Free dated sample (up to 3 verified SEC EDGAR filings) + schema + Python/Node.js loader for the $5 Crypto-ETF Filing Delta Pack",
          responses: {
            "200": {
              description: "Dated sample records, field definitions, 10-issuer verified watchlist, and JSONL loader snippets",
            },
          },
        },
      },
      "/v1/crypto-filing-deltas": {
        get: {
          summary: "Paid filterable SEC Crypto-ETF & Digital-Asset Treasury watchlist filing deltas ($0.01)",
          description: `Requires $${cfg.pricing.crypto_filing_deltas.usd} USD via x402 PAYMENT-SIGNATURE (${dynamicState?.usdcAtaInitialized ? "USDC or USDT" : "USDT while USDC ATA is uninitialized"}), X-Solana-Tx, or X-API-Key. Public SEC EDGAR filing metadata only; publication is not SEC approval.`,
          "x-payment-info": buildXPaymentInfo({
            cfg,
            priceUsd: cfg.pricing.crypto_filing_deltas.usd,
            atomic6: cfg.pricing.crypto_filing_deltas.atomic6,
            dynamicState,
          }),
          parameters: [
            {
              name: "since",
              in: "query",
              schema: { type: "string", format: "date", example: "2026-11-15" },
              example: "2026-11-15",
              description: "Filter filings on or after this YYYY-MM-DD date (strict validation; malformed dates return 400).",
            },
            {
              name: "limit",
              in: "query",
              schema: { type: "integer", minimum: 1, maximum: 50, default: 20, example: 5 },
              example: 5,
              description: "Maximum records to return per page (1-50).",
            },
            {
              name: "cik",
              in: "query",
              schema: { type: "string", example: "0001050446" },
              description: "Optional SEC CIK filter (1-10 numeric digits).",
            },
            {
              name: "form",
              in: "query",
              schema: { type: "string", example: "8-K,10-Q" },
              description: "Optional SEC form or comma-separated forms (e.g. 8-K, 10-Q, 10-K, S-3ASR).",
            },
            {
              name: "category",
              in: "query",
              schema: { type: "string", enum: ["spot_crypto_etf", "crypto_treasury_and_infra"] },
              description: "Optional issuer bucket filter.",
            },
            {
              name: "cursor",
              in: "query",
              schema: { type: "string" },
              description: "Opaque pagination cursor returned in next_cursor.",
            },
            ...authParams,
          ],
          responses: {
            "200": { description: "Filtered, deduplicated filing deltas with coverage_gaps and pagination cursor", content: { "application/json": { schema: { type: "object", properties: { records: { type: "array", items: { type: "object" } }, coverage_gaps: { type: "array" }, count: { type: "integer" } } } } } },
            "400": { description: "Invalid query parameter (e.g. malformed since date)" },
            "402": { description: "Payment Required — x402 v2 PAYMENT-REQUIRED header + Solana tx-proof instructions" },
          },
        },
      },
      "/v1/crypto-filing-deltas/packs/latest": {
        get: {
          summary: "Paid $5.00 SEC Crypto-ETF & Digital-Asset Treasury Filing Delta Pack (20-business-day JSONL + SHA-256 manifest)",
          description: `Requires $${cfg.pricing.crypto_filing_delta_pack.usd} USD via x402 PAYMENT-SIGNATURE, X-Solana-Tx, or a delta_pack_5/builder/snapshot_90d/pro_30d X-API-Key. Returns bounded 20-business-day typed JSONL, SHA-256 provenance manifest, verified 10-issuer watchlist, and loader snippets.`,
          "x-payment-info": buildXPaymentInfo({
            cfg,
            priceUsd: cfg.pricing.crypto_filing_delta_pack.usd,
            atomic6: cfg.pricing.crypto_filing_delta_pack.atomic6,
            dynamicState,
          }),
          parameters: [...authParams],
          responses: {
            "200": { description: "Full 20-business-day typed JSONL filing delta pack with SHA-256 manifest", content: { "application/json": { schema: { type: "object", properties: { manifest: { type: "object" }, jsonl: { type: "string" }, pack_id: { type: "string" } } } } } },
            "402": { description: "Payment Required — zero paid JSONL leaked on unpaid calls" },
          },
        },
      },
      "/v1/keys/redeem": {
        post: {
          security: [],
          summary: "Redeem a confirmed Solana Mainnet tx (SOL, USDT, or USDC) for a KV-backed API key pack",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["signature"],
                  properties: {
                    signature: { type: "string", description: "Confirmed Solana Mainnet transaction signature" },
                    tier: { type: "string", enum: Object.keys(CREDIT_PACK_TIERS) },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "API key issued with remaining calls and tier entitlements" },
            "400": { description: "Malformed request or invalid signature" },
            "402": { description: "Payment verification failed or underpaid" },
            "409": { description: "Transaction signature already redeemed" },
          },
        },
      },
      "/v1/keys/status": {
        get: {
          security: [],
          summary: "Check remaining calls and tier status for an API key without consuming quota",
          parameters: [
            { name: "X-API-Key", in: "header", schema: { type: "string" } },
          ],
          responses: {
            "200": { description: "API key quota and entitlements" },
            "401": { description: "Missing or invalid API key" },
          },
        },
      },
      "/mcp": {
        post: {
          security: [],
          summary: "Streamable HTTP JSON-RPC 2.0 Remote MCP Server (x402 v2 MCP Transport compliant)",
          responses: {
            "200": { description: "JSON-RPC 2.0 response (paid tool challenges return isError: true + structuredContent PaymentRequired)" },
          },
        },
      },
    },
  };
}

/**
 * Build Remote MCP Streamable HTTP Server Card (`GET /.well-known/mcp/server-card.json`).
 */
export function buildMcpServerCard(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.1.1";
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const feePayer = dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER;
  const secondaryFeePayer = dynamicState?.secondaryFeePayer || null;

  return {
    schemaVersion: "1.0",
    serverInfo: {
      name: "sec-formd-intel",
      title: serviceName,
      version,
      description:
        "Real-time SEC EDGAR Form D operating-startup intelligence and Spot/Futures Crypto-ETF filings over Remote MCP Streamable HTTP with x402 v2 & Solana payment gating.",
      homepage: baseUrl,
      openapi: `${baseUrl}/openapi.json`,
    },
    protocolVersion: MCP_PROTOCOL_VERSION,
    transport: {
      type: "streamable-http",
      url: `${baseUrl}/mcp`,
    },
    authentication: {
      modes: ["x402-v2", "solana-tx-proof", "api-key"],
      freeTools: ["preview_operating_startups", "crypto_filing_delta_sample"],
      x402MetaKey: "x402/payment",
      x402ResponseMetaKey: "x402/payment-response",
      headers: ["PAYMENT-SIGNATURE", "X-PAYMENT", "X-Solana-Tx", "X-API-Key", "Authorization"],
      redeemEndpoint: `${baseUrl}/v1/keys/redeem`,
    },
    payment: {
      network: cfg.x402Network,
      payTo: cfg.x402PayTo,
      facilitator: cfg.x402FacilitatorUrl || null,
      fallbackFacilitator: cfg.x402FallbackFacilitatorUrl || null,
      feePayer,
      ...(secondaryFeePayer && secondaryFeePayer !== feePayer ? { secondaryFeePayer } : {}),
      usdcAtaInitialized: usdcInit,
      activeX402Assets: usdcInit ? ["USDC", "USDT"] : ["USDT"],
    },
    capabilities: {
      tools: { listChanged: false },
    },
    tools: getMcpTools(env),
  };
}

/**
 * Build `/.well-known/x402.json` discovery manifest.
 */
export function buildWellKnownX402(baseUrl) {
  return {
    version: 1,
    resources: [
      `${baseUrl}/v1/filings?limit=5`,
      `${baseUrl}/v1/startups?limit=5`,
      `${baseUrl}/v1/filings/0002168209-26-000001`,
      `${baseUrl}/v1/company/0002168209?limit=5`,
      `${baseUrl}/v1/crypto-etf?asset=SOL&limit=5`,
      `${baseUrl}/v1/packs/operating-startups-90d?limit=5`,
      `${baseUrl}/v1/crypto-filing-deltas?since=2026-11-15&limit=5`,
      `${baseUrl}/v1/crypto-filing-deltas/packs/latest`,
    ],
  };
}

export function buildX402Manifest(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.1.1";
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const feePayer = dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER;
  const secondaryFeePayer = dynamicState?.secondaryFeePayer || null;

  return {
    x402Version: 2,
    service: {
      name: serviceName,
      version,
      homepage: baseUrl,
      openapi: `${baseUrl}/openapi.json`,
      mcp: `${baseUrl}/mcp`,
      mcpServerCard: `${baseUrl}/.well-known/mcp/server-card.json`,
      category: "financial-intelligence",
      tags: ["sec-edgar", "form-d", "crypto-etf", "filing-deltas", "startups", "fundraising", "solana", "x402", "mcp"],
    },
    extensions: {
      bazaar: buildBazaarExtension({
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
    },
    payment: {
      network: cfg.x402Network,
      payTo: cfg.x402PayTo,
      facilitator: cfg.x402FacilitatorUrl || null,
      fallbackFacilitator: cfg.x402FallbackFacilitatorUrl || null,
      feePayer,
      ...(secondaryFeePayer && secondaryFeePayer !== feePayer ? { secondaryFeePayer } : {}),
      usdcAtaInitialized: usdcInit,
      activeX402Assets: usdcInit ? [cfg.usdcMint, cfg.usdtMint] : [cfg.usdtMint],
      rails: [
        {
          type: "x402",
          version: 2,
          status: "active",
          headers: ["PAYMENT-SIGNATURE", "X-PAYMENT"],
          network: cfg.x402Network,
          facilitator: cfg.x402FacilitatorUrl,
          fallbackFacilitator: cfg.x402FallbackFacilitatorUrl,
          feePayer,
          ...(secondaryFeePayer && secondaryFeePayer !== feePayer ? { secondaryFeePayer } : {}),
          activeAssets: usdcInit ? ["USDC", "USDT"] : ["USDT"],
        },
        {
          type: "solana-tx-proof",
          status: "active",
          header: "X-Solana-Tx",
          commitment: "confirmed",
          recipientWallet: cfg.recipientWallet,
          assets: [
            {
              symbol: "USDT",
              standard: "SPL",
              mint: cfg.usdtMint,
              ata: cfg.usdtAta,
              ataInitialized: true,
              decimals: 6,
            },
            {
              symbol: "USDC",
              standard: "SPL",
              mint: cfg.usdcMint,
              ata: cfg.usdcAta,
              ataInitialized: usdcInit,
              decimals: 6,
              ...(usdcInit ? {} : { rentDisclosure: USDC_ATA_RENT_DISCLOSURE }),
            },
            {
              symbol: "SOL",
              standard: "native",
              wallet: cfg.recipientWallet,
              decimals: 9,
              tolerancePct: 5,
            },
          ],
        },
        {
          type: "api-key",
          status: "active",
          headers: ["X-API-Key", "Authorization: Bearer <key>"],
          redeemEndpoint: `${baseUrl}/v1/keys/redeem`,
          tiers: Object.values(CREDIT_PACK_TIERS).map((t) => ({
            id: t.id,
            name: t.name,
            usd: t.usdStr,
            calls: t.calls,
            durationDays: t.durationDays,
            exports: t.exports,
            snapshotPack: t.snapshotPack,
            filingDeltaPack: Boolean(t.filingDeltaPack),
          })),
        },
      ],
    },
    resources: [
      {
        path: "/v1/preview",
        url: `${baseUrl}/v1/preview`,
        method: "GET",
        pricing: { free: true, rateLimit: "20/day/IP" },
        description: "Free preview returning up to 5 cleaned operating-company Form D filings.",
      },
      {
        path: "/v1/crypto-etf/preview",
        url: `${baseUrl}/v1/crypto-etf/preview`,
        method: "GET",
        pricing: { free: true, rateLimit: "20/day/IP" },
        description: "Free preview returning up to 5 recent Crypto-ETF & Digital-Asset Treasury SEC filings.",
      },
      {
        path: "/v1/filings",
        url: `${baseUrl}/v1/filings`,
        method: "GET",
        pricing: {
          usd: cfg.pricing.filings.usd,
          atomic6: cfg.pricing.filings.atomic6.toString(),
          display: `${formatAtomic(cfg.pricing.filings.atomic6, 6)} USDT/USDC`,
        },
      },
      {
        path: "/v1/filings/:accession",
        url: `${baseUrl}/v1/filings/{accession}`,
        method: "GET",
        pricing: { usd: cfg.pricing.filing.usd, atomic6: cfg.pricing.filing.atomic6.toString() },
      },
      {
        path: "/v1/startups",
        url: `${baseUrl}/v1/startups`,
        method: "GET",
        pricing: { usd: cfg.pricing.startups.usd, atomic6: cfg.pricing.startups.atomic6.toString() },
      },
      {
        path: "/v1/company/:cik",
        url: `${baseUrl}/v1/company/{cik}`,
        method: "GET",
        pricing: { usd: cfg.pricing.company.usd, atomic6: cfg.pricing.company.atomic6.toString() },
      },
      {
        path: "/v1/crypto-etf",
        url: `${baseUrl}/v1/crypto-etf`,
        method: "GET",
        pricing: { usd: cfg.pricing.crypto_etf.usd, atomic6: cfg.pricing.crypto_etf.atomic6.toString() },
      },
      {
        path: "/v1/packs/operating-startups-90d",
        url: `${baseUrl}/v1/packs/operating-startups-90d`,
        method: "GET",
        pricing: { usd: cfg.pricing.snapshot_pack.usd, atomic6: cfg.pricing.snapshot_pack.atomic6.toString() },
      },
      {
        path: "/v1/crypto-filing-deltas/sample",
        url: `${baseUrl}/v1/crypto-filing-deltas/sample`,
        method: "GET",
        pricing: { free: true },
        description: "Free dated sample (<= 3 verified SEC filings), field definitions, watchlist CIKs, and loader snippets.",
      },
      {
        path: "/v1/crypto-filing-deltas",
        url: `${baseUrl}/v1/crypto-filing-deltas`,
        method: "GET",
        pricing: {
          usd: cfg.pricing.crypto_filing_deltas.usd,
          atomic6: cfg.pricing.crypto_filing_deltas.atomic6.toString(),
          display: `${formatAtomic(cfg.pricing.crypto_filing_deltas.atomic6, 6)} USDT${usdcInit ? "/USDC" : ""}`,
        },
        extensions: {
          bazaar: buildBazaarExtension({
            method: "GET",
            queryParams: { since: "2026-11-15", limit: "5" },
            exampleOutput: {
              pack_id: CRYPTO_FILING_DELTAS_SNAPSHOT.pack_id,
              as_of: CRYPTO_FILING_DELTAS_SNAPSHOT.as_of,
              count: 5,
              records: [],
            },
          }),
        },
      },
      {
        path: "/v1/crypto-filing-deltas/packs/latest",
        url: `${baseUrl}/v1/crypto-filing-deltas/packs/latest`,
        method: "GET",
        pricing: {
          usd: cfg.pricing.crypto_filing_delta_pack.usd,
          atomic6: cfg.pricing.crypto_filing_delta_pack.atomic6.toString(),
          display: `${formatAtomic(cfg.pricing.crypto_filing_delta_pack.atomic6, 6)} USDT${usdcInit ? "/USDC" : ""}`,
        },
        extensions: {
          bazaar: buildBazaarExtension({
            method: "GET",
            queryParams: {},
            exampleOutput: {
              pack_id: CRYPTO_FILING_DELTAS_SNAPSHOT.pack_id,
              as_of: CRYPTO_FILING_DELTAS_SNAPSHOT.as_of,
              manifest: {
                record_count: CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.record_count,
                sha256_jsonl: CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.sha256_jsonl,
              },
            },
          }),
        },
      },
      {
        path: "/mcp",
        url: `${baseUrl}/mcp`,
        method: "POST",
        protocol: "mcp-streamable-http-jsonrpc-2.0",
        tools: getMcpTools(env).map((t) => ({
          name: t.name,
          free: Boolean(t.annotations?.free),
          priceUsd: t.annotations?.priceUsd || null,
        })),
      },
    ],
  };
}

/**
 * Build concise agent-readable `GET /llms.txt` index (llmstxt.org convention).
 */
export function buildLlmsTxt(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.1.1";
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const activeX402Assets = usdcInit ? "USDC, USDT" : "USDT only (USDC ATA currently uninitialized)";
  const feePayer = dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER;
  const secondaryFeePayer = dynamicState?.secondaryFeePayer || null;
  const facNote =
    secondaryFeePayer && secondaryFeePayer !== feePayer
      ? `Facilitators ${cfg.x402FacilitatorUrl} (feePayer ${feePayer}) & ${cfg.x402FallbackFacilitatorUrl} (feePayer ${secondaryFeePayer})`
      : `Facilitator ${cfg.x402FacilitatorUrl} (feePayer ${feePayer})`;
  const packLines = Object.values(CREDIT_PACK_TIERS).map(
    (t) => `- ${t.id} ($${t.usdStr} USD): ${t.calls} calls${t.durationDays ? ` / ${t.durationDays}d` : ""} — ${t.description}`
  );

  return [
    `# ${serviceName} (v${version})`,
    "",
    "> Real-time SEC EDGAR Form D & D/A operating-startup intelligence (automatically strips Pooled Investment Funds & SPVs) and Spot/Futures Crypto-ETF & Digital-Asset Treasury SEC filings via REST API and Remote MCP Server.",
    "",
    "## Discovery",
    `- Homepage: ${baseUrl}/`,
    `- Health & Active Rails: ${baseUrl}/health`,
    `- OpenAPI 3.1 Spec: ${baseUrl}/openapi.json`,
    `- Remote MCP Endpoint (Streamable HTTP JSON-RPC 2.0): ${baseUrl}/mcp`,
    `- MCP Server Card: ${baseUrl}/.well-known/mcp/server-card.json`,
    `- x402 Discovery Manifest: ${baseUrl}/.well-known/x402.json`,
    "- Source Repository: https://github.com/Drax3041-tech/sec-formd-mcp",
    "- Official MCP Registry: io.github.Drax3041-tech/sec-formd-mcp",
    "",
    "## Free Preview Endpoints (20/day/IP, no auth)",
    `- GET ${baseUrl}/v1/preview?state=CA&limit=5 — Up to 5 cleaned operating-startup Form D filings`,
    `- GET ${baseUrl}/v1/crypto-etf/preview?asset=SOL&limit=5 — Up to 5 recent Crypto-ETF & DAT SEC filings`,
    `- GET ${baseUrl}/v1/crypto-filing-deltas/sample — Free dated sample (<= 3 verified filings), schema, 10-issuer watchlist, and Python/Node.js loader for the $5 Filing Delta Pack`,
    "",
    "## Paid REST Endpoints",
    `- GET ${baseUrl}/v1/filings ($${cfg.pricing.filings.usd}) — Filterable SEC Form D / D/A search (JSON, JSONL, CSV)`,
    `- GET ${baseUrl}/v1/startups ($${cfg.pricing.startups.usd}) — Curated operating-startup Form D feed`,
    `- GET ${baseUrl}/v1/filings/{accession} ($${cfg.pricing.filing.usd}) — Single Form D / D/A filing lookup`,
    `- GET ${baseUrl}/v1/company/{cik} ($${cfg.pricing.company.usd}) — Normalized Form D history and chronological raise deltas`,
    `- GET ${baseUrl}/v1/crypto-etf ($${cfg.pricing.crypto_etf.usd}) — Spot/Futures Crypto-ETF & Digital-Asset Treasury filings (S-1, 19b-4, 8-K, 424B3, N-1A)`,
    `- GET ${baseUrl}/v1/packs/operating-startups-90d ($${cfg.pricing.snapshot_pack.usd}) — 90-day Operating-Startup Snapshot Pack (JSON, JSONL, CSV)`,
    `- GET ${baseUrl}/v1/crypto-filing-deltas?since=2026-11-15&limit=20 ($${cfg.pricing.crypto_filing_deltas.usd}) — Filterable, deduplicated SEC Crypto-ETF & Treasury watchlist filing deltas`,
    `- GET ${baseUrl}/v1/crypto-filing-deltas/packs/latest ($${cfg.pricing.crypto_filing_delta_pack.usd}) — Full 20-business-day SEC Crypto-ETF & Treasury Filing Delta Pack (typed JSONL + SHA-256 manifest + watchlist CIKs + loader snippet)`,
    "",
    "## Remote MCP Tools (POST /mcp)",
    "- preview_operating_startups (FREE, 20/day/IP)",
    "- crypto_filing_delta_sample (FREE, no auth)",
    `- search_formd_filings ($${cfg.pricing.filings.usd})`,
    `- get_formd_filing ($${cfg.pricing.filing.usd})`,
    `- get_company_formd_history ($${cfg.pricing.company.usd})`,
    `- get_crypto_etf_filings ($${cfg.pricing.crypto_etf.usd})`,
    `- list_crypto_filing_deltas ($${cfg.pricing.crypto_filing_deltas.usd})`,
    `- get_crypto_filing_delta_pack ($${cfg.pricing.crypto_filing_delta_pack.usd})`,
    "",
    "## Permissionless Payment Rails (Solana Mainnet-Beta)",
    `- Network: ${cfg.x402Network}`,
    `- Settlement Wallet: ${cfg.recipientWallet}`,
    `- Rail 1 (x402 v2): ${facNote}; active x402 assets: ${activeX402Assets}. Send PAYMENT-SIGNATURE header or MCP _meta["x402/payment"].`,
    `- Rail 2 (Direct Solana Tx Proof): Send SOL, USDT (${cfg.usdtMint}), or USDC (${cfg.usdcMint}) directly to ${cfg.recipientWallet} and pass X-Solana-Tx: <signature>.`,
    `- USDC Status: ${usdcInit ? "Canonical USDC ATA initialized on-chain (zero extra recipient account-creation rent)." : USDC_ATA_RENT_DISCLOSURE}`,
    `- Rail 3 (Prepaid API Key Packs): Redeem any confirmed SOL, USDT, or USDC tx at POST ${baseUrl}/v1/keys/redeem and pass X-API-Key: <key>. Check balance at GET ${baseUrl}/v1/keys/status.`,
    ...packLines,
    "",
  ].join("\n");
}
