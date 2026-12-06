import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWorkerHandler, PreviewRateLimiter } from "../src/index.js";
import { SecClient } from "../src/sec.js";
import {
  ReplayStore,
  ApiKeyStore,
  DEFAULT_RECIPIENT_WALLET,
  DEFAULT_USDT_MINT,
  DEFAULT_USDT_ATA,
  DEFAULT_PAYAI_FEE_PAYER,
  decodeBase64Utf8,
  encodeBase64Utf8,
} from "../src/payments.js";

const SAMPLE_STARTUP_XML = `<?xml version="1.0"?>
<edgarSubmission>
  <schemaVersion>X0708</schemaVersion>
  <submissionType>D</submissionType>
  <primaryIssuer>
    <cik>0002169001</cik>
    <entityName>Vanguard BioCompute, Inc.</entityName>
    <issuerAddress>
      <city>Boston</city>
      <stateOrCountry>MA</stateOrCountry>
      <zipCode>02110</zipCode>
    </issuerAddress>
    <jurisdictionOfInc>DELAWARE</jurisdictionOfInc>
    <entityType>Corporation</entityType>
  </primaryIssuer>
  <offeringData>
    <industryGroup>
      <industryGroupType>Biotechnology</industryGroupType>
    </industryGroup>
    <federalExemptionsExclusions><item>06b</item></federalExemptionsExclusions>
    <typeOfFiling>
      <newOrAmendment><isAmendment>false</isAmendment></newOrAmendment>
    </typeOfFiling>
    <typesOfSecuritiesOffered><isEquityType>true</isEquityType></typesOfSecuritiesOffered>
    <minimumInvestmentAccepted>50000</minimumInvestmentAccepted>
    <offeringSalesAmounts>
      <totalOfferingAmount>15000000</totalOfferingAmount>
      <totalAmountSold>11200000</totalAmountSold>
      <totalRemaining>3800000</totalRemaining>
    </offeringSalesAmounts>
    <investors>
      <hasNonAccreditedInvestors>false</hasNonAccreditedInvestors>
      <totalNumberAlreadyInvested>9</totalNumberAlreadyInvested>
    </investors>
  </offeringData>
</edgarSubmission>`;

const SAMPLE_FUND_XML = `<?xml version="1.0"?>
<edgarSubmission>
  <schemaVersion>X0708</schemaVersion>
  <submissionType>D</submissionType>
  <primaryIssuer>
    <cik>0002169002</cik>
    <entityName>Apex Growth Partners III, L.P.</entityName>
    <issuerAddress><city>New York</city><stateOrCountry>NY</stateOrCountry><zipCode>10017</zipCode></issuerAddress>
    <jurisdictionOfInc>DELAWARE</jurisdictionOfInc>
    <entityType>Limited Partnership</entityType>
  </primaryIssuer>
  <offeringData>
    <industryGroup>
      <industryGroupType>Pooled Investment Fund</industryGroupType>
      <investmentFundInfo><investmentFundType>Venture Capital Fund</investmentFundType></investmentFundInfo>
    </industryGroup>
    <federalExemptionsExclusions><item>06b</item><item>3C.1</item></federalExemptionsExclusions>
    <typeOfFiling><newOrAmendment><isAmendment>false</isAmendment></newOrAmendment></typeOfFiling>
    <offeringSalesAmounts><totalOfferingAmount>50000000</totalOfferingAmount><totalAmountSold>20000000</totalAmountSold><totalRemaining>30000000</totalRemaining></offeringSalesAmounts>
    <investors><totalNumberAlreadyInvested>15</totalNumberAlreadyInvested></investors>
  </offeringData>
</edgarSubmission>`;

const NOW_SEC = 1796160000;
const SIG_A = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const SIG_B = "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn";
const SIG_C = "3Bxs4h24hYamQz9G1K8eV9zX2f7n8p9qR1sT2uV3wX4y5zA6bC7dE8fG9hJ1kL2mN3pQ4rS5tU6vW7xY8zA9bC";
const SIG_PACK = "2nQ4rS5tU6vW7xY8zA9bC3Bxs4h24hYamQz9G1K8eV9zX2f7n8p9qR1sT2uV3wX4y5zA6bC7dE8fG9hJ1kL2mN";
const PAYER_WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";

function makeMemoryKv() {
  const store = new Map();
  return {
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async put(k, v) {
      store.set(k, v);
    },
  };
}

function createTestWorker() {
  const replayKv = makeMemoryKv();
  const apiKeysKv = makeMemoryKv();
  const secCacheKv = makeMemoryKv();

  const mockSecFetch = async (url) => {
    if (url.startsWith("https://efts.sec.gov/") && url.includes("forms=D")) {
      return new Response(
        JSON.stringify({
          hits: {
            total: { value: 2 },
            hits: [
              {
                _id: "0002169002-26-000001:primary_doc.xml",
                _source: { adsh: "0002169002-26-000001", ciks: ["0002169002"], form: "D", file_date: "2026-12-01", biz_states: ["NY"], inc_states: ["DE"] },
              },
              {
                _id: "0002169001-26-000001:primary_doc.xml",
                _source: { adsh: "0002169001-26-000001", ciks: ["0002169001"], form: "D", file_date: "2026-12-01", biz_states: ["MA"], inc_states: ["DE"] },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (url.startsWith("https://efts.sec.gov/")) {
      return new Response(
        JSON.stringify({
          hits: {
            total: { value: 1 },
            hits: [
              {
                _id: "0001213900-26-055555:sol_etf.htm",
                _source: {
                  adsh: "0001213900-26-055555",
                  ciks: ["0002059999"],
                  form: "S-1",
                  file_type: "S-1",
                  file_date: "2026-12-01",
                  display_names: ["Solana Staking Trust  (SOLS)  (CIK 0002059999)"],
                  file_description: "Spot Solana ETF",
                  biz_locations: ["New York, NY"],
                  inc_states: ["DE"],
                },
              },
            ],
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes("CIK0002169001.json")) {
      return new Response(
        JSON.stringify({
          name: "Vanguard BioCompute, Inc.",
          stateOfIncorporation: "DE",
          filings: {
            recent: {
              form: ["D"],
              accessionNumber: ["0002169001-26-000001"],
              filingDate: ["2026-12-01"],
              primaryDocument: ["xslFormDX01/primary_doc.xml"],
            },
          },
        }),
        { status: 200 }
      );
    }
    if (url.includes("000216900126000001")) return new Response(SAMPLE_STARTUP_XML, { status: 200 });
    if (url.includes("000216900226000001")) return new Response(SAMPLE_FUND_XML, { status: 200 });
    return new Response("Not Found", { status: 404 });
  };

  const mockPaymentFetch = async (url, init) => {
    if (url.includes("coingecko.com")) {
      return new Response(JSON.stringify({ solana: { usd: 75 } }), { status: 200 });
    }
    if (url.endsWith("/supported")) {
      return new Response(
        JSON.stringify({
          kinds: [
            {
              x402Version: 2,
              scheme: "exact",
              network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
              extra: { feePayer: DEFAULT_PAYAI_FEE_PAYER },
            },
          ],
        }),
        { status: 200 }
      );
    }
    if (url.endsWith("/verify")) {
      return new Response(JSON.stringify({ isValid: true, payer: PAYER_WALLET }), { status: 200 });
    }
    if (url.endsWith("/settle")) {
      return new Response(
        JSON.stringify({ success: true, transaction: SIG_C, payer: PAYER_WALLET }),
        { status: 200 }
      );
    }
    if (init?.body) {
      const rpcReq = JSON.parse(init.body);
      if (rpcReq.method === "getAccountInfo") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 476274113 }, value: null } }),
          { status: 200 }
        );
      }
      if (rpcReq.method === "getTransaction") {
        const sig = rpcReq.params?.[0];
        if (sig === "1111111111111111111111111111111111111111111111111111111111111111111111111111111111111111") {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
        }
        if (sig === SIG_PACK) {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                slot: 476258360,
                blockTime: NOW_SEC - 10,
                meta: {
                  err: null,
                  preBalances: [5_000_000, 2_039_280],
                  postBalances: [4_995_000, 2_039_280],
                  preTokenBalances: [{ accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "0" } }],
                  postTokenBalances: [{ accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "15000000" } }],
                },
                transaction: { message: { accountKeys: [PAYER_WALLET, DEFAULT_USDT_ATA], instructions: [] } },
              },
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              slot: 476258350,
              blockTime: NOW_SEC - 10,
              meta: {
                err: null,
                preBalances: [5_000_000, 56_000_000],
                postBalances: [4_200_000, 56_800_000], // +800,000 lamports (>= $0.05 @ $75)
                preTokenBalances: [],
                postTokenBalances: [],
              },
              transaction: {
                message: { accountKeys: [PAYER_WALLET, DEFAULT_RECIPIENT_WALLET], instructions: [] },
              },
            },
          }),
          { status: 200 }
        );
      }
    }
    return new Response("Not Found", { status: 404 });
  };

  const env = {
    FORMD_PAYMENT_REPLAY_KV: replayKv,
    FORMD_API_KEYS_KV: apiKeysKv,
    FORMD_SEC_CACHE_KV: secCacheKv,
    X402_FACILITATOR_URL: "https://facilitator.payai.network",
    SOLANA_USDC_ATA_INITIALIZED: "auto",
  };

  const worker = createWorkerHandler({
    secClient: new SecClient({ fetchImpl: mockSecFetch, minIntervalMs: 0, cacheKv: secCacheKv }),
    replayStore: new ReplayStore({ kv: replayKv }),
    apiKeyStore: new ApiKeyStore({ kv: apiKeysKv }),
    paymentFetch: mockPaymentFetch,
    previewLimiter: new PreviewRateLimiter(2, secCacheKv),
    nowSeconds: () => NOW_SEC,
  });

  return { worker, env };
}

describe("Worker HTTP & MCP v2 Integration (src/index.js + src/mcp.js)", () => {
  it("serves dynamic-origin /, /health, OpenAPI 3.1 (x-payment-info), server-card.json, and x402.json", async () => {
    const { worker, env } = createTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    const homeRes = await worker.fetch(new Request(`${origin}/`), env);
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.headers.get("content-type"), /text\/html/);
    const html = await homeRes.text();
    assert.ok(html.includes(origin));
    assert.ok(html.includes(DEFAULT_RECIPIENT_WALLET));
    assert.ok(html.includes("solana:"));
    assert.ok(html.includes("/v1/crypto-etf/preview"));

    const healthRes = await worker.fetch(new Request(`${origin}/health`), env);
    assert.equal(healthRes.status, 200);
    const health = await healthRes.json();
    assert.equal(health.status, "ok");
    assert.equal(health.origin, origin);
    assert.equal(health.usdc_ata_initialized, false);
    assert.deepEqual(health.active_x402_assets, ["USDT"]);
    assert.equal(health.kv.FORMD_PAYMENT_REPLAY_KV, true);
    assert.equal(health.kv.FORMD_API_KEYS_KV, true);
    assert.equal(health.kv.FORMD_SEC_CACHE_KV, true);

    const openApiRes = await worker.fetch(new Request(`${origin}/openapi.json`), env);
    const openApi = await openApiRes.json();
    assert.equal(openApi.openapi, "3.1.0");
    assert.equal(openApi.servers[0].url, origin);
    assert.ok(openApi.paths["/llms.txt"]);
    assert.ok(openApi.paths["/.well-known/x402"]);
    assert.ok(openApi.paths["/v1/filings"].get["x-payment-info"]);
    assert.deepEqual(openApi.paths["/v1/filings"].get["x-payment-info"].protocols, [{ x402: {} }]);
    assert.deepEqual(openApi.paths["/v1/filings"].get["x-payment-info"].price, {
      mode: "fixed",
      amount: "0.010000",
      currency: "USD",
    });
    assert.ok(openApi.paths["/v1/crypto-etf"].get["x-payment-info"]);
    assert.ok(openApi.paths["/v1/keys/redeem"]);
    const expectedPrices = {
      "/v1/filings": "10000",
      "/v1/filings/{accession}": "10000",
      "/v1/startups": "10000",
      "/v1/company/{cik}": "10000",
      "/v1/crypto-etf": "20000",
      "/v1/packs/operating-startups-90d": "20000",
      "/v1/crypto-filing-deltas": "10000",
      "/v1/crypto-filing-deltas/packs/latest": "5000000",
    };
    for (const [path, methods] of Object.entries(openApi.paths)) {
      for (const op of Object.values(methods)) {
        if (!Object.hasOwn(expectedPrices, path)) {
          assert.deepEqual(op.security, [], path);
          continue;
        }
        const info = op["x-payment-info"];
        assert.deepEqual(info.protocols, [{ x402: {} }], path);
        assert.equal(info.amountAtomic, expectedPrices[path], path);
        assert.deepEqual(info.price, { mode: "fixed", currency: "USD", amount: (Number(expectedPrices[path]) / 1e6).toFixed(6) });
        assert.equal(op.responses["200"].content["application/json"].schema.type, "object");
      }
    }

    const wellKnownX402Res = await worker.fetch(new Request(`${origin}/.well-known/x402`), env);
    assert.equal(wellKnownX402Res.status, 200);
    const wellKnownX402 = await wellKnownX402Res.json();
    assert.equal(wellKnownX402.version, 1);
    assert.ok(Array.isArray(wellKnownX402.resources) && wellKnownX402.resources.length >= 6);
    assert.ok(wellKnownX402.resources.includes(`${origin}/v1/filings?limit=5`));

    const llmsRes = await worker.fetch(new Request(`${origin}/llms.txt`), env);
    assert.equal(llmsRes.status, 200);
    assert.match(llmsRes.headers.get("content-type") || "", /text\/plain/i);
    const llmsTxt = await llmsRes.text();
    assert.match(llmsTxt, /\/mcp/);
    assert.match(llmsTxt, /\/openapi\.json/);
    assert.match(llmsTxt, /\/v1\/preview/);
    assert.match(llmsTxt, /\/v1\/keys\/redeem/);

    const cardRes = await worker.fetch(new Request(`${origin}/.well-known/mcp/server-card.json`), env);
    assert.equal(cardRes.status, 200);
    const card = await cardRes.json();
    assert.equal(card.serverInfo.name, "sec-formd-intel");
    assert.equal(card.transport.url, `${origin}/mcp`);
    assert.ok(card.tools.some((t) => t.name === "get_crypto_etf_filings"));

    const x402Res = await worker.fetch(new Request(`${origin}/.well-known/x402.json`), env);
    const x402 = await x402Res.json();
    assert.equal(x402.x402Version, 2);
    assert.deepEqual(x402.payment.activeX402Assets, [DEFAULT_USDT_MINT]);
    assert.deepEqual(x402.payment.rails[0].activeAssets, ["USDT"]);
  });

  it("serves free /v1/preview & /v1/crypto-etf/preview and enforces daily IP rate limit", async () => {
    const { worker, env } = createTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    const r1 = await worker.fetch(
      new Request(`${origin}/v1/preview`, { headers: { "cf-connecting-ip": "203.0.113.10" } }),
      env
    );
    assert.equal(r1.status, 200);
    const body1 = await r1.json();
    assert.equal(body1.mode, "preview_free");
    assert.equal(body1.filings.length, 1);
    assert.equal(body1.filings[0].entityName, "Vanguard BioCompute, Inc.");

    const r2 = await worker.fetch(
      new Request(`${origin}/v1/crypto-etf/preview`, { headers: { "cf-connecting-ip": "203.0.113.10" } }),
      env
    );
    assert.equal(r2.status, 200);
    const body2 = await r2.json();
    assert.equal(body2.filings.length, 1);
    assert.equal(body2.filings[0].assetFocus, "SOL");

    // 3rd call hits limit=2
    const r3 = await worker.fetch(
      new Request(`${origin}/v1/preview`, { headers: { "cf-connecting-ip": "203.0.113.10" } }),
      env
    );
    assert.equal(r3.status, 429);
  });

  it("gates paid endpoints with PayAI x402 v2 (USDT only while USDC uninit) and unlocks via X-Solana-Tx & API key redemption", async () => {
    const { worker, env } = createTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    // Unpaid /v1/filings -> 402 with PayAI feePayer & USDT-only accepts[]
    const unpaid = await worker.fetch(new Request(`${origin}/v1/filings`), env);
    assert.equal(unpaid.status, 402);
    const paymentReq = JSON.parse(decodeBase64Utf8(unpaid.headers.get("PAYMENT-REQUIRED")));
    assert.equal(paymentReq.x402Version, 2);
    assert.equal(paymentReq.accepts.length, 1);
    assert.equal(paymentReq.accepts[0].asset, DEFAULT_USDT_MINT);
    assert.equal(paymentReq.accepts[0].extra.feePayer, DEFAULT_PAYAI_FEE_PAYER);
    assert.ok(paymentReq.extensions?.bazaar?.info);

    // Unpaid dynamic routes expose Bazaar routeTemplate & pathParams
    const unpaidAcc = await worker.fetch(new Request(`${origin}/v1/filings/0002169001-26-000001`), env);
    assert.equal(unpaidAcc.status, 402);
    const accReq = JSON.parse(decodeBase64Utf8(unpaidAcc.headers.get("PAYMENT-REQUIRED")));
    assert.equal(accReq.extensions.bazaar.routeTemplate, "/v1/filings/:accession");
    assert.equal(accReq.extensions.bazaar.info.input.pathParams.accession, "0002169001-26-000001");

    const unpaidCik = await worker.fetch(new Request(`${origin}/v1/company/0002163917`), env);
    assert.equal(unpaidCik.status, 402);
    const cikReq = JSON.parse(decodeBase64Utf8(unpaidCik.headers.get("PAYMENT-REQUIRED")));
    assert.equal(cikReq.extensions.bazaar.routeTemplate, "/v1/company/:cik");
    assert.equal(cikReq.extensions.bazaar.info.input.pathParams.cik, "0002163917");

    // Paid /v1/filings via X-Solana-Tx -> 200
    const paid = await worker.fetch(
      new Request(`${origin}/v1/filings`, { headers: { "X-Solana-Tx": SIG_A } }),
      env
    );
    assert.equal(paid.status, 200);
    const paidJson = await paid.json();
    assert.equal(paidJson.paymentReceipt.asset, "SOL");
    assert.equal(paidJson.filings.length, 1);

    // Paid /v1/filings/:accession via X-Solana-Tx -> 200
    const accRes = await worker.fetch(
      new Request(`${origin}/v1/filings/0002169001-26-000001`, { headers: { "X-Solana-Tx": SIG_B } }),
      env
    );
    assert.equal(accRes.status, 200);
    const accJson = await accRes.json();
    assert.equal(accJson.filing.entityName, "Vanguard BioCompute, Inc.");

    // Bogus /v1/keys/redeem tx -> 400/402 fail-closed, never issues key
    const bogusRedeem = await worker.fetch(
      new Request(`${origin}/v1/keys/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature: "1111111111111111111111111111111111111111111111111111111111111111111111111111111111111111" }),
      }),
      env
    );
    assert.equal(bogusRedeem.status, 402);
    const bogusJson = await bogusRedeem.json();
    assert.equal(bogusJson.code, "PAYMENT_TX_NOT_FOUND");
    assert.equal(bogusJson.apiKey, undefined);

    // Valid $15 USDT /v1/keys/redeem -> issues snapshot_90d API key -> downloads CSV snapshot pack
    const validRedeem = await worker.fetch(
      new Request(`${origin}/v1/keys/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature: SIG_PACK, tier: "snapshot_90d" }),
      }),
      env
    );
    assert.equal(validRedeem.status, 200);
    const keyJson = await validRedeem.json();
    assert.ok(keyJson.apiKey.startsWith("fdi_live_"));
    assert.equal(keyJson.tier, "snapshot_90d");

    const packCsv = await worker.fetch(
      new Request(`${origin}/v1/packs/operating-startups-90d?format=csv`, {
        headers: { "X-API-Key": keyJson.apiKey },
      }),
      env
    );
    assert.equal(packCsv.status, 200);
    assert.match(packCsv.headers.get("content-type"), /text\/csv/);
    assert.equal(packCsv.headers.get("x-api-key-remaining"), "99");
    const csvText = await packCsv.text();
    assert.ok(csvText.includes("Vanguard BioCompute, Inc."));
  });

  it("handles MCP Streamable HTTP initialize, tools/list, free tool, and x402 v2 isError:true + _meta['x402/payment'] flow", async () => {
    const { worker, env } = createTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";
    const mcpCall = (payload, headers = {}) =>
      worker.fetch(
        new Request(`${origin}/mcp`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...headers },
          body: JSON.stringify(payload),
        }),
        env
      );

    const initRes = await mcpCall({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    assert.equal(initRes.status, 200);
    const initJson = await initRes.json();
    assert.equal(initJson.result.serverInfo.name, "sec-formd-intel");

    const listRes = await mcpCall({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
    const listJson = await listRes.json();
    const toolNames = listJson.result.tools.map((t) => t.name);
    assert.deepEqual(toolNames, [
      "preview_operating_startups",
      "search_formd_filings",
      "get_formd_filing",
      "get_company_formd_history",
      "get_crypto_etf_filings",
      "crypto_filing_delta_sample",
      "list_crypto_filing_deltas",
      "get_crypto_filing_delta_pack",
    ]);
    const getFilingTool = listJson.result.tools.find((t) => t.name === "get_formd_filing");
    const getCompanyTool = listJson.result.tools.find((t) => t.name === "get_company_formd_history");
    assert.ok(Array.isArray(getFilingTool.inputSchema.properties.accession.examples));
    assert.ok(Array.isArray(getCompanyTool.inputSchema.properties.cik.examples));

    // Free tool preview_operating_startups
    const prevRes = await mcpCall({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "preview_operating_startups", arguments: { limit: 2 } },
    });
    assert.equal(prevRes.status, 200);
    const prevJson = await prevRes.json();
    assert.equal(prevJson.result.structuredContent.filings.length, 1);

    // Unpaid paid tool -> MCP x402 v2 compliant result.isError: true + identical PaymentRequired
    const unpaidTool = await mcpCall({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "search_formd_filings", arguments: { limit: 5 } },
    });
    assert.equal(unpaidTool.status, 200);
    assert.ok(unpaidTool.headers.get("PAYMENT-REQUIRED"));
    const unpaidJson = await unpaidTool.json();
    assert.equal(unpaidJson.result.isError, true);
    assert.equal(unpaidJson.result.structuredContent.x402Version, 2);
    assert.equal(unpaidJson.result.structuredContent.accepts.length, 1);
    assert.equal(unpaidJson.result.structuredContent.accepts[0].asset, DEFAULT_USDT_MINT);
    assert.deepEqual(JSON.parse(unpaidJson.result.content[0].text), unpaidJson.result.structuredContent);
    assert.equal(unpaidJson.result.structuredContent.resource.url, `${origin}/mcp`);
    assert.equal(unpaidJson.result.structuredContent.extensions.bazaar.info.input.type, "mcp");
    assert.equal(unpaidJson.result.structuredContent.extensions.bazaar.info.input.toolName, "search_formd_filings");

    // Paid via _meta["x402/payment"] -> returns _meta["x402/payment-response"]
    const x402PaymentObj = {
      x402Version: 2,
      accepted: { asset: DEFAULT_USDT_MINT },
      payload: { transaction: "base64tx..." },
    };
    const paidMcp = await mcpCall({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: {
        name: "get_crypto_etf_filings",
        arguments: { asset: "SOL", limit: 5 },
        _meta: {
          "x402/payment": encodeBase64Utf8(JSON.stringify(x402PaymentObj)),
        },
      },
    });
    assert.equal(paidMcp.status, 200);
    const paidMcpJson = await paidMcp.json();
    assert.equal(paidMcpJson.result.isError, undefined);
    assert.equal(paidMcpJson.result.structuredContent.paymentReceipt.rail, "x402");
    assert.equal(paidMcpJson.result.structuredContent.filings[0].assetFocus, "SOL");
    assert.equal(paidMcpJson.result._meta["x402/payment-response"].success, true);
    assert.equal(paidMcpJson.result._meta["x402/payment-response"].transaction, SIG_C);
  });
});
