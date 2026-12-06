/**
 * Streamable HTTP JSON-RPC 2.0 MCP Server (`POST /mcp`) with x402 v2 MCP Transport Compliance.
 *
 * Exposes:
 *  - preview_operating_startups (FREE, rate-limited 20/day/IP)
 *  - search_formd_filings (PAID $0.05)
 *  - get_formd_filing (PAID $0.05)
 *  - get_company_formd_history (PAID $0.05)
 *  - get_crypto_etf_filings (PAID $0.15)
 */

import { enforcePayment, getPaymentConfig, formatAtomic, buildBazaarExtension } from "./payments.js";
import {
  getCryptoFilingDeltaSample,
  validateCryptoFilingDeltaParams,
  queryCryptoFilingDeltas,
  getCryptoFilingDeltaPack,
} from "./filing_deltas.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

/**
 * Build tool catalog for `tools/list` and `/.well-known/mcp/server-card.json`.
 * @param {Record<string, any>} env
 */
export function getMcpTools(env = {}) {
  const cfg = getPaymentConfig(env);
  const filingsPrice = `$${cfg.pricing.filings.usd} (${formatAtomic(cfg.pricing.filings.atomic6, 6)} USDT/USDC or SOL)`;
  const companyPrice = `$${cfg.pricing.company.usd} (${formatAtomic(cfg.pricing.company.atomic6, 6)} USDT/USDC or SOL)`;
  const cryptoPrice = `$${cfg.pricing.crypto_etf.usd} (${formatAtomic(cfg.pricing.crypto_etf.atomic6, 6)} USDT/USDC or SOL)`;
  const deltaPrice = `$${cfg.pricing.crypto_filing_deltas.usd} (${formatAtomic(cfg.pricing.crypto_filing_deltas.atomic6, 6)} USDT/USDC or SOL)`;
  const deltaPackPrice = `$${cfg.pricing.crypto_filing_delta_pack.usd} (${formatAtomic(cfg.pricing.crypto_filing_delta_pack.atomic6, 6)} USDT/USDC or SOL)`;

  return [
    {
      name: "preview_operating_startups",
      description:
        "FREE (20 calls/day/IP, zero auth): Returns up to 5 recent cleaned operating-company SEC EDGAR Form D filings (Pooled Investment Funds and SPVs automatically excluded).",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          state: {
            type: "string",
            description: "Optional 2-letter US state filter (e.g. CA, NY, TX).",
          },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 5,
            default: 5,
            description: "Number of verified operating-company filings to return (1-5).",
          },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        free: true,
      },
    },
    {
      name: "search_formd_filings",
      description: `PAID (${filingsPrice} via _meta["x402/payment"], PAYMENT-SIGNATURE, X-Solana-Tx, or X-API-Key): Search and parse SEC EDGAR Form D & D/A filings with operating-company vs fund/SPV classification.`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          startDate: { type: "string", description: "Start filing date (YYYY-MM-DD)." },
          endDate: { type: "string", description: "End filing date (YYYY-MM-DD)." },
          state: { type: "string", description: "2-letter US state/country code.", examples: ["CA"] },
          minAmountSold: { type: "number", description: "Minimum totalAmountSold in USD." },
          maxAmountSold: { type: "number", description: "Maximum totalAmountSold in USD." },
          industry: { type: "string", description: "Case-insensitive industryGroup filter." },
          q: { type: "string", description: "Full-text query term passed to SEC EFTS." },
          excludeFunds: { type: "boolean", default: true, description: "Exclude pooled investment funds and SPVs." },
          includeSpvs: { type: "boolean", default: false, description: "Include spv_or_holding entities when excludeFunds=true." },
          formType: { type: "string", enum: ["all", "D", "D/A"], default: "all" },
          limit: { type: "integer", minimum: 1, maximum: 25, default: 10 },
          solanaTx: { type: "string", description: "Optional Solana Mainnet tx signature if not sent via X-Solana-Tx HTTP header." },
          paymentMemo: { type: "string", description: "Optional memo to verify inside the Solana tx." },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        priceUsd: cfg.pricing.filings.usd,
      },
    },
    {
      name: "get_formd_filing",
      description: `PAID (${filingsPrice}): Fetch and parse a single SEC EDGAR Form D / D/A filing by accession number (e.g. 0002168001-26-000001).`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["accession"],
        properties: {
          accession: {
            type: "string",
            description: "SEC accession number (NNNNNNNNNN-NN-NNNNNN).",
            examples: ["0002169001-26-000001"],
          },
          solanaTx: { type: "string", description: "Optional Solana Mainnet tx signature." },
          paymentMemo: { type: "string", description: "Optional memo to verify inside the Solana tx." },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        priceUsd: cfg.pricing.filings.usd,
      },
    },
    {
      name: "get_company_formd_history",
      description: `PAID (${companyPrice}): Fetch normalized SEC Form D / D/A filing history and chronological raise deltas for a specific CIK.`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["cik"],
        properties: {
          cik: {
            type: "string",
            description: "SEC Central Index Key (1-10 digits).",
            examples: ["0002163917"],
          },
          limit: { type: "integer", minimum: 1, maximum: 30, default: 15 },
          solanaTx: { type: "string", description: "Optional Solana Mainnet tx signature." },
          paymentMemo: { type: "string", description: "Optional memo to verify inside the Solana tx." },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        priceUsd: cfg.pricing.company.usd,
      },
    },
    {
      name: "get_crypto_etf_filings",
      description: `PAID (${cryptoPrice}): Search recent Spot/Futures Crypto ETF & Digital-Asset Treasury SEC filings (S-1, 19b-4, 8-K, 424B3, N-1A) matching BTC, ETH, SOL, XRP, and treasury issuers.`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          asset: { type: "string", description: "Optional asset focus filter: BTC, ETH, SOL, XRP, MULTI_CRYPTO, ALTCOIN, DIGITAL_ASSET_TREASURY." },
          forms: { type: "string", description: "Comma-separated SEC forms (default S-1,19b-4,8-K,424B3,N-1A)." },
          startDate: { type: "string", description: "Start filing date (YYYY-MM-DD)." },
          endDate: { type: "string", description: "End filing date (YYYY-MM-DD)." },
          q: { type: "string", description: "Custom SEC EFTS full-text search query." },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 15 },
          solanaTx: { type: "string", description: "Optional Solana Mainnet tx signature." },
          paymentMemo: { type: "string", description: "Optional memo to verify inside the Solana tx." },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: true,
        priceUsd: cfg.pricing.crypto_etf.usd,
      },
    },
    {
      name: "crypto_filing_delta_sample",
      description:
        "FREE (zero auth): Returns a dated sample (up to 3 verified SEC EDGAR filings) from the 10-issuer Crypto-ETF & Digital-Asset Treasury watchlist, explicit field definitions, watchlist CIKs, and copyable Python/Node.js JSONL loader snippets. Does not leak the full paid pack.",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {},
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        free: true,
      },
    },
    {
      name: "list_crypto_filing_deltas",
      description: `PAID (${deltaPrice} via _meta["x402/payment"], PAYMENT-SIGNATURE, X-Solana-Tx, or X-API-Key): Query deduplicated SEC Crypto-ETF & Digital-Asset Treasury watchlist filing deltas filtered by since (YYYY-MM-DD), cik, form, category, limit (1-50), and cursor.`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          since: {
            type: "string",
            description: "Start filing date filter (strict YYYY-MM-DD).",
            examples: ["2026-11-15"],
          },
          limit: { type: "integer", minimum: 1, maximum: 50, default: 20, description: "Max records per page (1-50)." },
          cik: { type: "string", description: "Filter by 1-10 digit SEC CIK (e.g. 0001050446 or 1050446)." },
          form: { type: "string", description: "Optional SEC form or comma-separated forms (e.g. 8-K,10-Q,S-3ASR)." },
          category: {
            type: "string",
            enum: ["spot_crypto_etf", "crypto_treasury_and_infra"],
            description: "Issuer category filter.",
          },
          cursor: { type: "string", description: "Opaque pagination cursor from a previous response." },
          solanaTx: { type: "string", description: "Optional Solana Mainnet tx signature." },
          paymentMemo: { type: "string", description: "Optional memo to verify inside the Solana tx." },
          apiKey: { type: "string", description: "Optional prepaid X-API-Key." },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        priceUsd: cfg.pricing.crypto_filing_deltas.usd,
      },
    },
    {
      name: "get_crypto_filing_delta_pack",
      description: `PAID (${deltaPackPrice} via _meta["x402/payment"], PAYMENT-SIGNATURE, X-Solana-Tx, or delta_pack_5+ X-API-Key): Download the full 20-business-day SEC Crypto-ETF & Treasury Filing Delta Pack (typed JSONL dataset + SHA-256 provenance manifest + verified 10-issuer watchlist CIK mapping + Python/Pandas & Node.js loaders).`,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          solanaTx: { type: "string", description: "Optional Solana Mainnet tx signature." },
          paymentMemo: { type: "string", description: "Optional memo to verify inside the Solana tx." },
          apiKey: { type: "string", description: "Optional prepaid X-API-Key (delta_pack_5, builder, snapshot_90d, or pro_30d)." },
        },
      },
      annotations: {
        readOnlyHint: true,
        openWorldHint: false,
        priceUsd: cfg.pricing.crypto_filing_delta_pack.usd,
      },
    },
  ];
}

function jsonRpcResult(id, result, extraHeaders = {}, status = 200) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      result,
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...extraHeaders,
      },
    }
  );
}

function jsonRpcError(id, code, message, data, extraHeaders = {}, status = 200) {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...extraHeaders,
      },
    }
  );
}

const TOOL_ALIASES = {
  formd_preview: "preview_operating_startups",
  formd_search_operating_startups: "search_formd_filings",
  formd_company_history: "get_company_formd_history",
};

/**
 * Handle an incoming `POST /mcp` JSON-RPC 2.0 request.
 */
export async function handleMcpRequest(ctx) {
  const {
    request,
    env,
    secClient,
    replayStore,
    apiKeyStore,
    paymentFetch,
    checkPreviewRateLimit,
    corsHeaders,
    baseUrl,
    nowSeconds,
  } = ctx;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonRpcError(null, -32700, "Parse error: invalid JSON body", undefined, corsHeaders, 400);
  }

  if (!body || typeof body !== "object" || body.jsonrpc !== "2.0" || typeof body.method !== "string") {
    return jsonRpcError(
      body?.id ?? null,
      -32600,
      "Invalid Request: expected JSON-RPC 2.0 object with method",
      undefined,
      corsHeaders,
      400
    );
  }

  const { id, method, params = {} } = body;

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return new Response(null, { status: 202, headers: corsHeaders });
  }

  if (method === "initialize") {
    return jsonRpcResult(
      id,
      {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
        },
        serverInfo: {
          name: "sec-formd-intel",
          version: env.SERVICE_VERSION || "2.1.1",
        },
      },
      corsHeaders
    );
  }

  if (method === "ping") {
    return jsonRpcResult(id, {}, corsHeaders);
  }

  if (method === "tools/list") {
    return jsonRpcResult(id, { tools: getMcpTools(env) }, corsHeaders);
  }

  if (method === "tools/call") {
    const rawToolName = params?.name;
    const toolName = TOOL_ALIASES[rawToolName] || rawToolName;
    const args = params?.arguments && typeof params.arguments === "object" ? params.arguments : {};
    const meta = params?._meta && typeof params._meta === "object" ? params._meta : {};
    const legacyMetaPay = meta.payment || args?._meta?.payment || null;

    // 1. Free tool: preview_operating_startups
    if (toolName === "preview_operating_startups") {
      const rl = await checkPreviewRateLimit(request);
      if (!rl.allowed) {
        return jsonRpcResult(
          id,
          {
            isError: true,
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  error: "Daily free preview limit exceeded (20/day/IP).",
                  retryAfterSeconds: rl.resetSeconds,
                  upgradeHint: "Use paid `search_formd_filings` with x402, X-Solana-Tx, or X-API-Key.",
                }),
              },
            ],
          },
          { ...corsHeaders, "Retry-After": String(rl.resetSeconds) },
          200
        );
      }

      try {
        const limit = Math.max(1, Math.min(Number(args.limit) || 5, 5));
        const data = await secClient.searchFormDFilings({
          state: args.state,
          excludeFunds: true,
          includeSpvs: false,
          limit,
          maxCandidates: 18,
        });

        const payload = {
          mode: "preview_free",
          rateLimitRemainingToday: rl.remaining,
          ...data,
        };
        return jsonRpcResult(
          id,
          {
            content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
            structuredContent: payload,
          },
          corsHeaders
        );
      } catch (err) {
        return jsonRpcResult(
          id,
          {
            isError: true,
            content: [
              {
                type: "text",
                text: `SEC EDGAR preview failed: ${err instanceof Error ? err.message : String(err)}`,
              },
            ],
          },
          corsHeaders
        );
      }
    }

    // 1b. Free tool: crypto_filing_delta_sample
    if (toolName === "crypto_filing_delta_sample") {
      const payload = getCryptoFilingDeltaSample({ baseUrl });
      return jsonRpcResult(
        id,
        {
          content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        },
        corsHeaders
      );
    }

    // 2. Paid MCP tools
    const paidSpecs = {
      search_formd_filings: {
        priceTier: "filings",
        description: "MCP tool search_formd_filings — fund-filtered SEC Form D search",
      },
      get_formd_filing: {
        priceTier: "filing",
        description: "MCP tool get_formd_filing — single parsed Form D / D/A filing",
      },
      get_company_formd_history: {
        priceTier: "company",
        description: "MCP tool get_company_formd_history — normalized Form D history & raise deltas",
      },
      get_crypto_etf_filings: {
        priceTier: "crypto_etf",
        description: "MCP tool get_crypto_etf_filings — spot/futures crypto ETF & digital-asset treasury SEC filings",
      },
      list_crypto_filing_deltas: {
        priceTier: "crypto_filing_deltas",
        description: "MCP tool list_crypto_filing_deltas — filterable SEC Crypto-ETF & Treasury watchlist filing deltas ($0.05)",
      },
      get_crypto_filing_delta_pack: {
        priceTier: "crypto_filing_delta_pack",
        requiresFilingDeltaPack: true,
        description: "MCP tool get_crypto_filing_delta_pack — full 20-business-day SEC Crypto-ETF & Treasury Filing Delta Pack ($5.00)",
      },
    };

    const spec = paidSpecs[toolName];
    if (!spec) {
      return jsonRpcError(id, -32602, `Unknown tool: ${String(rawToolName)}`, undefined, corsHeaders, 400);
    }

    if (toolName === "get_company_formd_history" && (!args.cik || !String(args.cik).replace(/\D/g, ""))) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: `cik` must be a non-empty numeric SEC CIK.",
        undefined,
        corsHeaders,
        400
      );
    }
    if (toolName === "get_formd_filing" && !args.accession) {
      return jsonRpcError(
        id,
        -32602,
        "Invalid params: `accession` is required (e.g. 0002168001-26-000001).",
        undefined,
        corsHeaders,
        400
      );
    }
    if (toolName === "list_crypto_filing_deltas") {
      const check = validateCryptoFilingDeltaParams(args);
      if (!check.ok) {
        return jsonRpcError(id, -32602, `Invalid params: ${check.error}`, { code: check.code }, corsHeaders, 400);
      }
    }

    const x402MetaPayment = meta["x402/payment"] ?? args?._meta?.["x402/payment"] ?? legacyMetaPay?.paymentSignature ?? null;
    const solanaTxFallback = args.solanaTx || meta["x402/solana-tx"] || legacyMetaPay?.solanaTx || null;
    const apiKeyFallback = args.apiKey || meta["api-key"] || null;
    const toolDef = getMcpTools(env).find((t) => t.name === toolName);

    const gate = await enforcePayment({
      request,
      env,
      priceTier: spec.priceTier,
      resourceUrl: `${baseUrl}/mcp`,
      description: spec.description,
      endpoint: `mcp:${toolName}`,
      requiresFilingDeltaPack: Boolean(spec.requiresFilingDeltaPack),
      fallbackSolanaTx: solanaTxFallback,
      fallbackPaymentSignature: x402MetaPayment,
      fallbackApiKey: apiKeyFallback,
      fallbackMemo: args.paymentMemo || legacyMetaPay?.memo || null,
      replayStore,
      apiKeyStore,
      fetchImpl: paymentFetch,
      nowSeconds,
      extraCorsHeaders: corsHeaders,
      bazaarExtension: buildBazaarExtension({
        type: "mcp",
        toolName,
        description: toolDef?.description || spec.description,
        transport: "streamable-http",
        inputSchema: toolDef?.inputSchema || { type: "object", properties: {} },
        example: args,
        exampleOutput: { content: [{ type: "text", text: "{...}" }], structuredContent: {} },
      }),
    });

    if (!gate.ok) {
      // x402 v2 MCP Transport: JSON-RPC result with isError: true and identical PaymentRequired
      // object in structuredContent and content[0].text
      const paymentRequired = gate.challenge.x402Payload;
      return jsonRpcResult(
        id,
        {
          isError: true,
          content: [{ type: "text", text: JSON.stringify(paymentRequired) }],
          structuredContent: paymentRequired,
        },
        {
          ...corsHeaders,
          "Cache-Control": "no-store",
          "X-Payment-Required": "true",
          "PAYMENT-REQUIRED": gate.response.headers.get("PAYMENT-REQUIRED") || "",
        },
        200
      );
    }

    try {
      let resultData;
      if (toolName === "search_formd_filings") {
        resultData = await secClient.searchFormDFilings({
          startDate: args.startDate,
          endDate: args.endDate,
          state: args.state,
          minAmountSold: args.minAmountSold,
          maxAmountSold: args.maxAmountSold,
          industry: args.industry,
          q: args.q,
          excludeFunds: args.excludeFunds !== false,
          includeSpvs: args.includeSpvs === true,
          formType: args.formType,
          limit: Math.min(Number(args.limit) || 10, Number(env.MAX_FILINGS_PER_REQUEST) || 25),
        });
      } else if (toolName === "get_formd_filing") {
        resultData = await secClient.getFormDByAccession(args.accession);
      } else if (toolName === "get_company_formd_history") {
        resultData = await secClient.getCompanyFormDHistory(args.cik, { limit: args.limit });
      } else if (toolName === "list_crypto_filing_deltas") {
        const deltaRes = queryCryptoFilingDeltas(args);
        if (!deltaRes.ok) {
          return jsonRpcError(id, -32602, `Invalid params: ${deltaRes.error}`, { code: deltaRes.code }, corsHeaders, 400);
        }
        resultData = deltaRes.data;
      } else if (toolName === "get_crypto_filing_delta_pack") {
        resultData = getCryptoFilingDeltaPack({ baseUrl });
      } else {
        resultData = await secClient.searchCryptoEtfFilings({
          asset: args.asset,
          forms: args.forms,
          startDate: args.startDate,
          endDate: args.endDate,
          q: args.q,
          limit: args.limit,
        });
      }

      const payload = {
        paymentReceipt: gate.receipt,
        ...resultData,
      };

      const mcpResult = {
        content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
        structuredContent: payload,
        ...(gate.settlementPayload
          ? {
              _meta: {
                "x402/payment-response": gate.settlementPayload,
              },
            }
          : {}),
      };

      return jsonRpcResult(id, mcpResult, { ...corsHeaders, ...gate.responseHeaders });
    } catch (err) {
      return jsonRpcResult(
        id,
        {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error: `Upstream SEC EDGAR query failed: ${err instanceof Error ? err.message : String(err)}`,
                paymentReceipt: gate.receipt,
              }),
            },
          ],
          ...(gate.settlementPayload
            ? {
                _meta: {
                  "x402/payment-response": gate.settlementPayload,
                },
              }
            : {}),
        },
        { ...corsHeaders, ...gate.responseHeaders },
        200
      );
    }
  }

  return jsonRpcError(id, -32601, `Method not found: ${method}`, undefined, corsHeaders, 404);
}
