import { describe, it } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import jsQR from "jsqr";
import { createWorkerHandler, PreviewRateLimiter } from "../src/index.js";
import { SecClient } from "../src/sec.js";
import { CRYPTO_FILING_DELTAS_SNAPSHOT } from "../src/filing_deltas_data.js";
import {
  queryCryptoFilingDeltas,
  getCryptoFilingDeltaSample,
  validateIsoCalendarDate,
} from "../src/filing_deltas.js";
import {
  ReplayStore,
  ApiKeyStore,
  DEFAULT_RECIPIENT_WALLET,
  DEFAULT_USDT_MINT,
  DEFAULT_USDT_ATA,
  DEFAULT_PAYAI_FEE_PAYER,
  USDC_ATA_RENT_DISCLOSURE,
  decodeBase64Utf8,
  encodeBase64Utf8,
} from "../src/payments.js";
import { classifyAmendment } from "../scripts/build_filing_deltas.mjs";

const NOW_SEC = 1796160000;
const PAYER_WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SIG_DELTA_05 = "5De1taFiveSig111111111111111111111111111111111111111111111111111111111111111111111111111";
const SIG_PACK_5 = "5PackFiveSig1111111111111111111111111111111111111111111111111111111111111111111111111111";
const SIG_STARTER_2 = "2StarterSig11111111111111111111111111111111111111111111111111111111111111111111111111111";
const SIG_X402_SETTLE = "4X42Sett1eSig111111111111111111111111111111111111111111111111111111111111111111111111111";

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

function makeUsdtTx(amountAtomic) {
  return {
    slot: 476580000,
    blockTime: NOW_SEC - 15,
    meta: {
      err: null,
      preBalances: [5_000_000, 2_039_280],
      postBalances: [4_995_000, 2_039_280],
      preTokenBalances: [
        {
          accountIndex: 1,
          mint: DEFAULT_USDT_MINT,
          owner: DEFAULT_RECIPIENT_WALLET,
          uiTokenAmount: { amount: "0", decimals: 6 },
        },
      ],
      postTokenBalances: [
        {
          accountIndex: 1,
          mint: DEFAULT_USDT_MINT,
          owner: DEFAULT_RECIPIENT_WALLET,
          uiTokenAmount: { amount: String(amountAtomic), decimals: 6 },
        },
      ],
    },
    transaction: {
      message: { accountKeys: [PAYER_WALLET, DEFAULT_USDT_ATA], instructions: [] },
    },
  };
}

function createDeltaTestWorker() {
  const replayKv = makeMemoryKv();
  const apiKeysKv = makeMemoryKv();
  const secCacheKv = makeMemoryKv();

  const mockPaymentFetch = async (url, init) => {
    if (url.includes("coingecko.com")) {
      return new Response(JSON.stringify({ solana: { usd: 80 } }), { status: 200 });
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
        JSON.stringify({ success: true, transaction: SIG_X402_SETTLE, payer: PAYER_WALLET }),
        { status: 200 }
      );
    }
    if (init?.body) {
      const rpcReq = JSON.parse(init.body);
      if (rpcReq.method === "getAccountInfo") {
        return new Response(
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 476580000 }, value: null } }),
          { status: 200 }
        );
      }
      if (rpcReq.method === "getTransaction") {
        const sig = rpcReq.params?.[0];
        if (sig === SIG_DELTA_05) {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: makeUsdtTx("50000") }), { status: 200 });
        }
        if (sig === SIG_PACK_5) {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: makeUsdtTx("5000000") }), { status: 200 });
        }
        if (sig === SIG_STARTER_2) {
          return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: makeUsdtTx("2000000") }), { status: 200 });
        }
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: null }), { status: 200 });
      }
    }
    return new Response("Not Found", { status: 404 });
  };

  const env = {
    SERVICE_VERSION: "2.1.0",
    FORMD_PAYMENT_REPLAY_KV: replayKv,
    FORMD_API_KEYS_KV: apiKeysKv,
    FORMD_SEC_CACHE_KV: secCacheKv,
    X402_FACILITATOR_URL: "https://facilitator.payai.network",
    SOLANA_USDC_ATA_INITIALIZED: "auto",
  };

  const worker = createWorkerHandler({
    secClient: new SecClient({ fetchImpl: async () => new Response("unused", { status: 500 }), minIntervalMs: 0 }),
    replayStore: new ReplayStore({ kv: replayKv }),
    apiKeyStore: new ApiKeyStore({ kv: apiKeysKv }),
    paymentFetch: mockPaymentFetch,
    previewLimiter: new PreviewRateLimiter(20, secCacheKv),
    nowSeconds: () => NOW_SEC,
  });

  return { worker, env };
}

describe("SEC Crypto ETF/Treasury Filing Delta Pack v2.1.0", () => {
  it("verifies deterministic snapshot integrity, SHA-256 checksum, accession uniqueness, and unknown_parent classification", () => {
    const snap = CRYPTO_FILING_DELTAS_SNAPSHOT;
    assert.equal(snap.pack_version, "2.1.0");
    assert.equal(snap.watchlist.length, 10);
    assert.ok(snap.records.length > 3, "Snapshot must contain more than 3 real verified SEC filings");

    // Accession uniqueness invariant
    const accessions = snap.records.map((r) => r.accession_number);
    assert.equal(new Set(accessions).size, accessions.length, "All snapshot records must have unique accession numbers");

    // Verify canonical SEC URLs & exact JSONL SHA-256
    for (const r of snap.records) {
      assert.match(r.cik, /^\d{10}$/);
      assert.match(r.accession_number, /^\d{10}-\d{2}-\d{6}$/);
      assert.ok(r.sec_url.startsWith("https://www.sec.gov/Archives/edgar/data/"));
      assert.ok(["spot_crypto_etf", "crypto_treasury_and_infra"].includes(r.category));
      assert.ok(["initial", "amendment", "unknown_parent"].includes(r.amendment_status));
    }

    const actualSha = crypto.createHash("sha256").update(snap.jsonl, "utf8").digest("hex");
    assert.equal(actualSha, snap.manifest.sha256_jsonl);
    assert.equal(snap.jsonl.trim().split("\n").length, snap.records.length);

    // Conservative amendment classification: ambiguous or non-333 amendments stay unknown_parent
    const unk = classifyAmendment("8-K/A", "001-39999", "2026-11-20", "0001050446-26-000099", []);
    assert.equal(unk.is_amendment, true);
    assert.equal(unk.amendment_status, "unknown_parent");
    assert.equal(unk.parent_accession, "unknown_parent");

    // Deduplication invariant on query helper even if duplicate accession injected
    const dupSnap = {
      ...snap,
      records: [snap.records[0], snap.records[0], snap.records[1]],
    };
    const q = queryCryptoFilingDeltas({ limit: 50 }, { snapshot: dupSnap });
    assert.equal(q.ok, true);
    assert.equal(q.data.count, 2);

    // Calendar date validation rejects invalid dates fail-closed
    assert.equal(validateIsoCalendarDate("2026-02-31").ok, false);
    assert.equal(validateIsoCalendarDate("not-a-date").ok, false);
    assert.equal(validateIsoCalendarDate("2026-11-15").ok, true);
  });

  it("serves FREE GET /v1/crypto-filing-deltas/sample with <=3 verified records and zero leaked full pack", async () => {
    const { worker, env } = createDeltaTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    const res = await worker.fetch(new Request(`${origin}/v1/crypto-filing-deltas/sample`), env);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.mode, "sample_free");
    assert.ok(body.records.length >= 1 && body.records.length <= 3);
    assert.equal(body.jsonl, undefined, "Free sample must never leak paid JSONL blob");
    assert.ok(body.total_snapshot_records > body.records.length);
    assert.equal(body.truncated_for_free_sample, true);
    assert.ok(body.field_definitions.accession_number);
    assert.equal(body.watchlist.length, 10);
    assert.ok(body.loader_snippets.python_pandas.includes("pd.read_json"));
    assert.ok(body.loader_snippets.nodejs.includes("createHash"));
    assert.match(body.disclaimer, /NOT SEC approval/i);
  });

  it("gates GET /v1/crypto-filing-deltas (402 unpaid USDT-only, 400 bad since, 200 paid with filters & empty window)", async () => {
    const { worker, env } = createDeltaTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    // Malformed since fails closed with 400 before payment
    const badDate = await worker.fetch(new Request(`${origin}/v1/crypto-filing-deltas?since=2026-13-45`), env);
    assert.equal(badDate.status, 400);
    const badJson = await badDate.json();
    assert.equal(badJson.code, "INVALID_SINCE_DATE");

    // Unpaid -> 402 with USDT-only accepts[] ($0.05 = 50000 atomic)
    const unpaid = await worker.fetch(new Request(`${origin}/v1/crypto-filing-deltas?since=2026-11-15&limit=5`), env);
    assert.equal(unpaid.status, 402);
    const payReq = JSON.parse(decodeBase64Utf8(unpaid.headers.get("PAYMENT-REQUIRED")));
    assert.equal(payReq.x402Version, 2);
    assert.equal(payReq.accepts.length, 1);
    assert.equal(payReq.accepts[0].asset, DEFAULT_USDT_MINT);
    assert.equal(payReq.accepts[0].amount, "50000");
    assert.ok(payReq.extensions?.bazaar?.info);

    // Paid via X-Solana-Tx ($0.05 USDT) with cik & form filters
    const paid = await worker.fetch(
      new Request(`${origin}/v1/crypto-filing-deltas?since=2026-11-03&cik=1050446&form=8-K&limit=5`, {
        headers: { "X-Solana-Tx": SIG_DELTA_05 },
      }),
      env
    );
    assert.equal(paid.status, 200);
    const paidJson = await paid.json();
    assert.equal(paidJson.paymentReceipt.asset, "USDT");
    assert.ok(paidJson.count >= 1);
    for (const r of paidJson.records) {
      assert.equal(r.cik, "0001050446");
      assert.equal(r.form, "8-K");
    }

    // Empty window handling (future since date) returns 0 records and explicit coverage_gaps
    const emptyRes = queryCryptoFilingDeltas({ since: "2026-12-31", limit: 20 });
    assert.equal(emptyRes.ok, true);
    assert.equal(emptyRes.data.count, 0);
    assert.equal(emptyRes.data.records.length, 0);
    assert.equal(emptyRes.data.coverage_gaps.length, 10);
  });

  it("fails closed on unpaid GET /v1/crypto-filing-deltas/packs/latest (zero leaked JSONL) and unlocks via $5 delta_pack_5 API key", async () => {
    const { worker, env } = createDeltaTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    // Unpaid pack request -> 402, amount 5000000 USDT atomic, ZERO JSONL leaked
    const unpaid = await worker.fetch(new Request(`${origin}/v1/crypto-filing-deltas/packs/latest`), env);
    assert.equal(unpaid.status, 402);
    const unpaidText = await unpaid.text();
    assert.equal(unpaidText.includes(CRYPTO_FILING_DELTAS_SNAPSHOT.records[0].accession_number), false);
    const payReq = JSON.parse(decodeBase64Utf8(unpaid.headers.get("PAYMENT-REQUIRED")));
    assert.equal(payReq.accepts.length, 1);
    assert.equal(payReq.accepts[0].asset, DEFAULT_USDT_MINT);
    assert.equal(payReq.accepts[0].amount, "5000000");

    // Redeem $2 starter key -> must NOT unlock $5 pack (fail closed)
    const starterRedeem = await worker.fetch(
      new Request(`${origin}/v1/keys/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature: SIG_STARTER_2, tier: "starter" }),
      }),
      env
    );
    assert.equal(starterRedeem.status, 200);
    const starterKey = (await starterRedeem.json()).apiKey;
    const starterDenied = await worker.fetch(
      new Request(`${origin}/v1/crypto-filing-deltas/packs/latest`, {
        headers: { "X-API-Key": starterKey },
      }),
      env
    );
    assert.equal(starterDenied.status, 402);
    const starterDeniedJson = await starterDenied.json();
    assert.equal(starterDeniedJson.code, "API_KEY_TIER_INSUFFICIENT");

    // Redeem $5 delta_pack_5 key -> unlocks pack + 100 calls
    const packRedeem = await worker.fetch(
      new Request(`${origin}/v1/keys/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature: SIG_PACK_5, tier: "delta_pack_5" }),
      }),
      env
    );
    assert.equal(packRedeem.status, 200);
    const packKeyJson = await packRedeem.json();
    assert.equal(packKeyJson.tier, "delta_pack_5");
    assert.equal(packKeyJson.remainingCalls, 100);
    assert.equal(packKeyJson.filingDeltaPack, true);

    const paidPack = await worker.fetch(
      new Request(`${origin}/v1/crypto-filing-deltas/packs/latest`, {
        headers: { "X-API-Key": packKeyJson.apiKey },
      }),
      env
    );
    assert.equal(paidPack.status, 200);
    assert.equal(paidPack.headers.get("x-api-key-remaining"), "99");
    const packBody = await paidPack.json();
    assert.equal(packBody.records.length, CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.record_count);
    const verifySha = crypto.createHash("sha256").update(packBody.jsonl, "utf8").digest("hex");
    assert.equal(verifySha, packBody.manifest.sha256_jsonl);
    assert.ok(packBody.loader_snippets.python_pandas.includes("sha256"));
  });

  it("renders $5 pack, 1-click sample preview button, honest 0.00149 SOL USDC disclosure, and decodable QR SVG on /", async () => {
    const { worker, env } = createDeltaTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    const res = await worker.fetch(new Request(`${origin}/`), env);
    assert.equal(res.status, 200);
    const html = await res.text();

    assert.ok(html.includes("glama.ai/mcp/connectors/"));
    assert.ok(html.includes("Preview $5 Crypto-ETF Filing Delta Sample"));
    assert.ok(html.includes('id="wave6-delta-sample-btn"'));
    assert.ok(html.includes(USDC_ATA_RENT_DISCLOSURE));
    assert.ok(html.includes("0.00149 SOL"));
    assert.equal(/auto-inits|automatically initialize/i.test(html), false, "Must not claim wallets auto-initialize USDC ATA");

    // Decode the embedded SVG QR for delta_pack_5-USDT using jsQR
    const tplMatch = /<template id="wave6-qr-delta_pack_5-USDT">([\s\S]*?)<\/template>/.exec(html);
    assert.ok(tplMatch, "Expected wave6-qr-delta_pack_5-USDT SVG template");
    const svg = tplMatch[1];
    const dim = Number(/viewBox="0 0 (\d+) \d+"/.exec(svg)[1]);
    const image = new Uint8ClampedArray(dim * dim * 4).fill(255);
    const cells = [...svg.matchAll(/M(\d+),(\d+)l4,0 0,4 -4,0 0,-4z/g)];
    for (const [, x, y] of cells) {
      for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
          const p = (dim * (Number(y) + i) + Number(x) + j) * 4;
          image[p] = image[p + 1] = image[p + 2] = 0;
        }
      }
    }
    const decoded = jsQR(image, dim, dim, { inversionAttempts: "dontInvert" });
    assert.equal(
      decoded?.data,
      `solana:${DEFAULT_RECIPIENT_WALLET}?amount=5.00&spl-token=${DEFAULT_USDT_MINT}`
    );
  });

  it("exposes all 3 new MCP tools in tools/list and executes free sample, paid delta list, and paid $5 pack via /mcp", async () => {
    const { worker, env } = createDeltaTestWorker();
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

    // Free MCP tool: crypto_filing_delta_sample
    const sampleRes = await mcpCall({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "crypto_filing_delta_sample", arguments: {} },
    });
    assert.equal(sampleRes.status, 200);
    const sampleJson = await sampleRes.json();
    assert.equal(sampleJson.result.isError, undefined);
    assert.equal(sampleJson.result.structuredContent.mode, "sample_free");
    assert.ok(sampleJson.result.structuredContent.records.length <= 3);
    assert.equal(sampleJson.result.structuredContent.jsonl, undefined);

    // Unpaid MCP tool: get_crypto_filing_delta_pack -> isError: true + 5000000 USDT atomic PaymentRequired
    const unpaidPack = await mcpCall({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "get_crypto_filing_delta_pack", arguments: {} },
    });
    assert.equal(unpaidPack.status, 200);
    const unpaidPackJson = await unpaidPack.json();
    assert.equal(unpaidPackJson.result.isError, true);
    assert.equal(unpaidPackJson.result.structuredContent.accepts[0].amount, "5000000");
    assert.equal(unpaidPackJson.result.structuredContent.accepts[0].asset, DEFAULT_USDT_MINT);

    // Paid MCP tool: list_crypto_filing_deltas via x402 _meta["x402/payment"]
    const x402PaymentObj = {
      x402Version: 2,
      accepted: { asset: DEFAULT_USDT_MINT },
      payload: { transaction: "base64tx_deltas..." },
    };
    const paidList = await mcpCall({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "list_crypto_filing_deltas",
        arguments: { since: "2026-11-15", limit: 5 },
        _meta: { "x402/payment": encodeBase64Utf8(JSON.stringify(x402PaymentObj)) },
      },
    });
    assert.equal(paidList.status, 200);
    const paidListJson = await paidList.json();
    assert.equal(paidListJson.result.isError, undefined);
    assert.equal(paidListJson.result.structuredContent.paymentReceipt.rail, "x402");
    assert.ok(paidListJson.result.structuredContent.count >= 1);

    // Paid MCP tool: get_crypto_filing_delta_pack via delta_pack_5 X-API-Key
    const redeemRes = await worker.fetch(
      new Request(`${origin}/v1/keys/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ signature: SIG_PACK_5, tier: "delta_pack_5" }),
      }),
      env
    );
    const apiKey = (await redeemRes.json()).apiKey;

    const paidPack = await mcpCall(
      {
        jsonrpc: "2.0",
        id: 13,
        method: "tools/call",
        params: { name: "get_crypto_filing_delta_pack", arguments: {} },
      },
      { "X-API-Key": apiKey }
    );
    assert.equal(paidPack.status, 200);
    const paidPackJson = await paidPack.json();
    assert.equal(paidPackJson.result.isError, undefined);
    assert.equal(
      paidPackJson.result.structuredContent.manifest.sha256_jsonl,
      CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.sha256_jsonl
    );
    assert.ok(typeof paidPackJson.result.structuredContent.jsonl === "string");
  });

  it("publishes version 2.1.0 across /health, /openapi.json, /.well-known/x402.json, server-card.json, and /llms.txt", async () => {
    const { worker, env } = createDeltaTestWorker();
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    const health = await (await worker.fetch(new Request(`${origin}/health`), env)).json();
    assert.equal(health.version, "2.1.0");
    assert.equal(health.payments.pricing.cryptoFilingDeltaPackUsd, "5.00");

    const openApi = await (await worker.fetch(new Request(`${origin}/openapi.json`), env)).json();
    assert.equal(openApi.info.version, "2.1.0");
    assert.ok(typeof openApi.info["x-guidance"] === "string" && openApi.info["x-guidance"].includes("PayAI or Dexter"));
    assert.ok(openApi.paths["/v1/crypto-filing-deltas/sample"]);
    assert.ok(openApi.paths["/v1/crypto-filing-deltas"].get["x-payment-info"]);
    assert.ok(openApi.paths["/v1/crypto-filing-deltas/packs/latest"].get["x-payment-info"]);

    const x402 = await (await worker.fetch(new Request(`${origin}/.well-known/x402.json`), env)).json();
    assert.equal(x402.service.version, "2.1.0");
    assert.ok(x402.extensions?.bazaar?.info);
    assert.deepEqual(x402.payment.activeX402Assets, [DEFAULT_USDT_MINT]);

    const card = await (await worker.fetch(new Request(`${origin}/.well-known/mcp/server-card.json`), env)).json();
    assert.equal(card.serverInfo.version, "2.1.0");
    assert.ok(card.authentication.freeTools.includes("crypto_filing_delta_sample"));
    assert.ok(card.tools.some((t) => t.name === "get_crypto_filing_delta_pack"));

    const llms = await (await worker.fetch(new Request(`${origin}/llms.txt`), env)).text();
    assert.ok(llms.includes("v2.1.0"));
    assert.ok(llms.includes("/v1/crypto-filing-deltas/packs/latest"));
    assert.ok(llms.includes("0.00149 SOL"));
  });

  it("puts USDC first and omits uninitialized ~0.00149 SOL rent disclosure when USDC ATA is initialized", async () => {
    const replayKv = makeMemoryKv();
    const apiKeysKv = makeMemoryKv();
    const secCacheKv = makeMemoryKv();
    const mockFetchInit = async (url, init) => {
      if (url.includes("coingecko.com")) {
        return new Response(JSON.stringify({ solana: { usd: 80 } }), { status: 200 });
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
      if (init?.body) {
        const rpcReq = JSON.parse(init.body);
        if (rpcReq.method === "getAccountInfo") {
          return new Response(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 1,
              result: {
                context: { slot: 476580000 },
                value: { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: { parsed: { type: "account" } } },
              },
            }),
            { status: 200 }
          );
        }
      }
      return new Response("Not Found", { status: 404 });
    };
    const env = {
      SERVICE_VERSION: "2.1.0",
      FORMD_PAYMENT_REPLAY_KV: replayKv,
      FORMD_API_KEYS_KV: apiKeysKv,
      FORMD_SEC_CACHE_KV: secCacheKv,
      X402_FACILITATOR_URL: "https://facilitator.payai.network",
      SOLANA_USDC_ATA_INITIALIZED: "auto",
    };
    const worker = createWorkerHandler({
      secClient: new SecClient({ fetchImpl: async () => new Response("unused", { status: 500 }), minIntervalMs: 0 }),
      replayStore: new ReplayStore({ kv: replayKv }),
      apiKeyStore: new ApiKeyStore({ kv: apiKeysKv }),
      paymentFetch: mockFetchInit,
      previewLimiter: new PreviewRateLimiter(20, secCacheKv),
      nowSeconds: () => NOW_SEC + 1000,
    });
    const origin = "https://sec-formd-intel.test-sub.workers.dev";

    const html = await (await worker.fetch(new Request(`${origin}/`), env)).text();
    assert.ok(html.includes('<select id="wave6-asset"><option>USDC</option><option>USDT</option><option>SOL</option></select>'));
    assert.ok(html.includes("Canonical USDC ATA initialized on-chain (zero extra recipient account-creation rent)."));
    assert.ok(!html.includes("0.00149 SOL"));
    assert.ok(!html.includes("USDT only"));

    const llms = await (await worker.fetch(new Request(`${origin}/llms.txt`), env)).text();
    assert.ok(llms.includes("active x402 assets: USDC, USDT"));
    assert.ok(llms.includes("Canonical USDC ATA initialized on-chain"));
    assert.ok(!llms.includes("0.00149 SOL"));
  });
});
