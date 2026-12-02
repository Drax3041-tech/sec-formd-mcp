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
  formatAtomic,
} from "./payments.js";
import { getMcpTools, MCP_PROTOCOL_VERSION } from "./mcp.js";

function buildXPaymentInfo({ cfg, priceUsd, atomic6, dynamicState }) {
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const feePayer = dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER;
  const activeAssets = usdcInit
    ? [
        { symbol: "USDC", mint: cfg.usdcMint, ata: cfg.usdcAta, amountAtomic: atomic6.toString(), decimals: 6 },
        { symbol: "USDT", mint: cfg.usdtMint, ata: cfg.usdtAta, amountAtomic: atomic6.toString(), decimals: 6 },
      ]
    : [
        { symbol: "USDT", mint: cfg.usdtMint, ata: cfg.usdtAta, amountAtomic: atomic6.toString(), decimals: 6 },
      ];

  return {
    protocols: ["x402", "solana-tx-proof", "api-key"],
    x402Version: 2,
    pricingMode: "fixed",
    price: `$${priceUsd}`,
    priceUsd: Number(priceUsd),
    network: cfg.x402Network,
    payTo: cfg.x402PayTo,
    facilitator: cfg.x402FacilitatorUrl || undefined,
    fallbackFacilitator: cfg.x402FallbackFacilitatorUrl || undefined,
    feePayer,
    assets: activeAssets,
    directSolanaAssets: ["USDT", "USDC", "SOL"],
  };
}

/**
 * Build OpenAPI 3.1.0 specification using the live request origin dynamically.
 */
export function buildOpenApiSpec(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.0.0";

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
    },
    servers: [{ url: baseUrl }],
    paths: {
      "/health": {
        get: {
          summary: "Health, KV bindings, and live Solana/x402 rail readiness",
          responses: { "200": { description: "Service health and active payment rail configuration" } },
        },
      },
      "/.well-known/x402.json": {
        get: {
          summary: "Machine-readable x402 v2 and Solana payment discovery manifest",
          responses: { "200": { description: "x402 discovery manifest" } },
        },
      },
      "/.well-known/mcp/server-card.json": {
        get: {
          summary: "Remote MCP Streamable HTTP server card with tool schemas and pricing",
          responses: { "200": { description: "MCP server card" } },
        },
      },
      "/v1/preview": {
        get: {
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
            "200": { description: "Normalized Form D filings" },
            "402": { description: "Payment Required — x402 v2 PAYMENT-REQUIRED header + Solana tx-proof instructions" },
          },
        },
      },
      "/v1/filings/{accession}": {
        get: {
          summary: "Paid single Form D / D/A filing lookup by accession number",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.filings.usd, atomic6: cfg.pricing.filings.atomic6, dynamicState }),
          parameters: [
            { name: "accession", in: "path", required: true, schema: { type: "string" }, description: "SEC accession number (NNNNNNNNNN-NN-NNNNNN)" },
            ...authParams,
          ],
          responses: {
            "200": { description: "Parsed Form D record" },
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
            "200": { description: "Operating-startup Form D filings" },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/company/{cik}": {
        get: {
          summary: "Paid normalized Form D history and chronological raise deltas for a CIK",
          "x-payment-info": buildXPaymentInfo({ cfg, priceUsd: cfg.pricing.company.usd, atomic6: cfg.pricing.company.atomic6, dynamicState }),
          parameters: [
            { name: "cik", in: "path", required: true, schema: { type: "string" } },
            { name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 30, default: 15 } },
            ...authParams,
          ],
          responses: {
            "200": { description: "Normalized company Form D history with raise deltas" },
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
            "200": { description: "Structured crypto ETF and digital-asset treasury SEC filings" },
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
            "200": { description: "90-day cleaned operating-startup Form D snapshot pack" },
            "402": { description: "Payment Required" },
          },
        },
      },
      "/v1/keys/redeem": {
        post: {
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
  const version = env.SERVICE_VERSION || "2.0.0";
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);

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
      freeTools: ["preview_operating_startups"],
      x402MetaKey: "x402/payment",
      x402ResponseMetaKey: "x402/payment-response",
      headers: ["PAYMENT-SIGNATURE", "X-PAYMENT", "X-Solana-Tx", "X-API-Key", "Authorization"],
      redeemEndpoint: `${baseUrl}/v1/keys/redeem`,
    },
    payment: {
      network: cfg.x402Network,
      payTo: cfg.x402PayTo,
      facilitator: cfg.x402FacilitatorUrl || null,
      feePayer: dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER,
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
export function buildX402Manifest(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.0.0";
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const feePayer = dynamicState?.feePayer || DEFAULT_PAYAI_FEE_PAYER;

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
      tags: ["sec-edgar", "form-d", "crypto-etf", "startups", "fundraising", "solana", "x402", "mcp"],
    },
    payment: {
      network: cfg.x402Network,
      payTo: cfg.x402PayTo,
      facilitator: cfg.x402FacilitatorUrl || null,
      fallbackFacilitator: cfg.x402FallbackFacilitatorUrl || null,
      feePayer,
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
