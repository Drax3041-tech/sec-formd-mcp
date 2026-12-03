import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_RECIPIENT_WALLET,
  DEFAULT_USDT_ATA,
  DEFAULT_USDT_MINT,
  DEFAULT_USDC_ATA,
  DEFAULT_USDC_MINT,
  DEFAULT_PAYAI_FEE_PAYER,
  DEFAULT_DEXTER_FEE_PAYER,
  getPaymentConfig,
  checkUsdcAtaInitialized,
  getFacilitatorSupport,
  getSecondaryFacilitatorSupport,
  getSolUsdPrice,
  usdToMinLamports,
  buildPaymentRequiredResponse,
  verifySolanaTxProof,
  verifyX402Payment,
  redeemApiKey,
  verifyAndConsumeApiKey,
  ReplayStore,
  ApiKeyStore,
  decodeBase64Utf8,
  encodeBase64Utf8,
} from "../src/payments.js";

const VALID_SIG_1 = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const VALID_SIG_2 = "4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn";
const VALID_SIG_3 = "3Bxs4h24hYamQz9G1K8eV9zX2f7n8p9qR1sT2uV3wX4y5zA6bC7dE8fG9hJ1kL2mN3pQ4rS5tU6vW7xY8zA9bC";
const VALID_SIG_4 = "2nQ4rS5tU6vW7xY8zA9bC3Bxs4h24hYamQz9G1K8eV9zX2f7n8p9qR1sT2uV3wX4y5zA6bC7dE8fG9hJ1kL2mN";
const PAYER_WALLET = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const OTHER_WALLET = "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin";
const NOW_SEC = 1796160000;

function makeDualMock({ txResult = null, ataValue = null, solUsd = 75 } = {}) {
  return async (url, init) => {
    if (url.includes("coingecko.com")) {
      return new Response(JSON.stringify({ solana: { usd: solUsd } }), { status: 200 });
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
          JSON.stringify({ jsonrpc: "2.0", id: 1, result: { context: { slot: 476274113 }, value: ataValue } }),
          { status: 200 }
        );
      }
      if (rpcReq.method === "getTransaction") {
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: txResult }), { status: 200 });
      }
    }
    return new Response("Not Found", { status: 404 });
  };
}

describe("Dual-Rail Payment Gate & Credit Packs (src/payments.js)", () => {
  it("dynamically checks USDC ATA and omits uninitialized USDC from x402 accepts[], then adds USDC first once initialized", async () => {
    // Uninitialized ATA (null) -> accepts ONLY USDT
    const ataUninitCfg = getPaymentConfig({ SOLANA_USDC_ATA: "AtaUninitTest11111111111111111111111111111111" });
    const ataStateNull = await checkUsdcAtaInitialized({
      config: ataUninitCfg,
      fetchImpl: makeDualMock({ ataValue: null }),
      nowMs: NOW_SEC * 1000,
    });
    assert.equal(ataStateNull.initialized, false);

    const resUninit = buildPaymentRequiredResponse({
      config: ataUninitCfg,
      priceTier: "filings",
      resourceUrl: "https://sec-formd-intel.example.workers.dev/v1/filings",
      description: "Test filings query",
      usdcAtaInitialized: ataStateNull.initialized,
      feePayer: DEFAULT_PAYAI_FEE_PAYER,
      solUsdPrice: 75,
    });

    assert.equal(resUninit.status, 402);
    const decodedUninit = JSON.parse(decodeBase64Utf8(resUninit.headers.get("PAYMENT-REQUIRED")));
    assert.equal(decodedUninit.x402Version, 2);
    assert.equal(decodedUninit.accepts.length, 1);
    assert.equal(decodedUninit.accepts[0].asset, DEFAULT_USDT_MINT);
    assert.equal(decodedUninit.accepts[0].extra.feePayer, DEFAULT_PAYAI_FEE_PAYER);
    assert.ok(decodedUninit.extensions?.bazaar?.info?.input);

    // Initialized ATA (non-null) -> accepts USDC first, then USDT
    const ataInitCfg = getPaymentConfig({ SOLANA_USDC_ATA: "AtaInitTest1111111111111111111111111111111111" });
    const ataStateReady = await checkUsdcAtaInitialized({
      config: ataInitCfg,
      fetchImpl: makeDualMock({ ataValue: { lamports: 2039280 } }),
      nowMs: NOW_SEC * 1000,
    });
    assert.equal(ataStateReady.initialized, true);

    const resInit = buildPaymentRequiredResponse({
      config: ataInitCfg,
      priceTier: "filings",
      resourceUrl: "https://sec-formd-intel.example.workers.dev/v1/filings",
      description: "Test filings query",
      usdcAtaInitialized: ataStateReady.initialized,
      feePayer: DEFAULT_PAYAI_FEE_PAYER,
      solUsdPrice: 75,
    });
    const decodedInit = JSON.parse(decodeBase64Utf8(resInit.headers.get("PAYMENT-REQUIRED")));
    assert.equal(decodedInit.accepts.length, 2);
    assert.equal(decodedInit.accepts[0].asset, DEFAULT_USDC_MINT);
    assert.equal(decodedInit.accepts[1].asset, DEFAULT_USDT_MINT);
  });

  it("fetches dynamic feePayer from PayAI /supported with Dexter fallback and computes 5%-tolerant SOL lamports", async () => {
    const facCfg = getPaymentConfig({ X402_FACILITATOR_URL: "https://mock-primary-fac.test" });
    const facRes = await getFacilitatorSupport({
      config: facCfg,
      fetchImpl: async (url) => {
        if (url.startsWith("https://mock-primary-fac.test")) {
          return new Response("down", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            kinds: [
              {
                x402Version: 2,
                scheme: "exact",
                network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
                extra: { feePayer: "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8" },
              },
            ],
          }),
          { status: 200 }
        );
      },
      nowMs: NOW_SEC * 1000,
    });
    assert.equal(facRes.source, "fallback_supported");
    assert.equal(facRes.feePayer, "DeXterR2kQm8AvRHnNPatWkE46TfAcMeBDjb6FySoAb8");

    const price = await getSolUsdPrice({
      config: facCfg,
      fetchImpl: makeDualMock({ solUsd: 100 }),
      nowMs: (NOW_SEC + 1000) * 1000,
    });
    assert.equal(price.usd, 100);
    // $0.05 at $100/SOL with 5% tolerance = 0.0475 / 100 = 0.000475 SOL = 475,000 lamports
    assert.equal(usdToMinLamports(0.05, 100), 475_000n);
  });

  it("accepts a valid native SOL transfer (with live price tolerance) and rejects replay on second attempt", async () => {
    const config = getPaymentConfig({});
    const replayStore = new ReplayStore();
    const tx = {
      slot: 476258300,
      blockTime: NOW_SEC - 30,
      meta: {
        err: null,
        preBalances: [5_000_000, 56_025_790],
        postBalances: [4_345_000, 56_675_790], // +650,000 lamports >= ~633,333 lamports ($0.05 @ $75 with 5% tol)
        preTokenBalances: [],
        postTokenBalances: [],
      },
      transaction: {
        message: {
          accountKeys: [{ pubkey: PAYER_WALLET }, { pubkey: DEFAULT_RECIPIENT_WALLET }],
          instructions: [],
        },
      },
    };

    const first = await verifySolanaTxProof({
      signature: VALID_SIG_1,
      config,
      priceTier: "filings",
      replayStore,
      fetchImpl: makeDualMock({ txResult: tx, solUsd: 75 }),
      nowSeconds: NOW_SEC + 2000,
    });

    assert.equal(first.ok, true);
    assert.equal(first.receipt.asset, "SOL");
    assert.equal(first.receipt.amountAtomic, "650000");
    assert.equal(first.receipt.recipient, DEFAULT_RECIPIENT_WALLET);

    const second = await verifySolanaTxProof({
      signature: VALID_SIG_1,
      config,
      priceTier: "filings",
      replayStore,
      fetchImpl: makeDualMock({ txResult: tx, solUsd: 75 }),
      nowSeconds: NOW_SEC + 2000,
    });
    assert.equal(second.ok, false);
    assert.equal(second.code, "PAYMENT_REPLAY_DETECTED");
  });

  it("accepts a valid SPL USDT transfer with memo verification and durable KV replay protection", async () => {
    const config = getPaymentConfig({});
    const kvBacking = new Map();
    const mockKv = {
      async get(k) {
        return kvBacking.has(k) ? kvBacking.get(k) : null;
      },
      async put(k, v) {
        kvBacking.set(k, v);
      },
    };
    const replayStore = new ReplayStore({ kv: mockKv });

    const tx = {
      slot: 476258310,
      blockTime: NOW_SEC - 15,
      meta: {
        err: null,
        preBalances: [5_000_000, 2_039_280],
        postBalances: [4_995_000, 2_039_280],
        preTokenBalances: [
          { accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "1985630", decimals: 6 } },
        ],
        postTokenBalances: [
          { accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "2035630", decimals: 6 } },
        ],
      },
      transaction: {
        message: {
          accountKeys: [PAYER_WALLET, DEFAULT_USDT_ATA],
          instructions: [
            { program: "spl-memo", programId: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr", parsed: "formd:req-42" },
          ],
        },
      },
    };

    const wrongMemo = await verifySolanaTxProof({
      signature: VALID_SIG_2,
      config,
      priceTier: "filings",
      replayStore,
      expectedMemo: "formd:other-req",
      fetchImpl: makeDualMock({ txResult: tx }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(wrongMemo.ok, false);
    assert.equal(wrongMemo.code, "PAYMENT_MEMO_MISMATCH");
    assert.equal(kvBacking.size, 0);

    const ok = await verifySolanaTxProof({
      signature: VALID_SIG_2,
      config,
      priceTier: "filings",
      replayStore,
      expectedMemo: "formd:req-42",
      fetchImpl: makeDualMock({ txResult: tx }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.receipt.asset, "USDT");
    assert.equal(ok.receipt.amountAtomic, "50000");
    assert.equal(kvBacking.size, 1);

    const freshStore = new ReplayStore({ kv: mockKv });
    const replayed = await verifySolanaTxProof({
      signature: VALID_SIG_2,
      config,
      priceTier: "filings",
      replayStore: freshStore,
      fetchImpl: makeDualMock({ txResult: tx }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(replayed.ok, false);
    assert.equal(replayed.code, "PAYMENT_REPLAY_DETECTED");
  });

  it("accepts a newly created canonical USDC ATA transfer (missing preTokenBalances entry)", async () => {
    const config = getPaymentConfig({});
    const replayStore = new ReplayStore();
    const tx = {
      slot: 476258320,
      blockTime: NOW_SEC - 10,
      meta: {
        err: null,
        preBalances: [5_000_000, 0],
        postBalances: [2_955_000, 2_039_280],
        preTokenBalances: [],
        postTokenBalances: [
          { accountIndex: 1, mint: DEFAULT_USDC_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "50000", decimals: 6 } },
        ],
      },
      transaction: {
        message: { accountKeys: [PAYER_WALLET, DEFAULT_USDC_ATA], instructions: [] },
      },
    };

    const res = await verifySolanaTxProof({
      signature: VALID_SIG_3,
      config,
      priceTier: "company",
      replayStore,
      fetchImpl: makeDualMock({ txResult: tx }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(res.ok, true);
    assert.equal(res.receipt.asset, "USDC");
    assert.equal(res.receipt.amountAtomic, "50000");
  });

  it("rejects underpayment, wrong recipient, failed tx, and expired tx", async () => {
    const config = getPaymentConfig({});
    const replayStore = new ReplayStore();

    const underpaid = await verifySolanaTxProof({
      signature: VALID_SIG_1,
      config,
      priceTier: "filings",
      replayStore,
      nowSeconds: NOW_SEC,
      fetchImpl: makeDualMock({
        txResult: {
          slot: 1,
          blockTime: NOW_SEC - 5,
          meta: {
            err: null,
            preBalances: [100, 100],
            postBalances: [95, 100],
            preTokenBalances: [{ accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "1000" } }],
            postTokenBalances: [{ accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "50999" } }],
          },
          transaction: { message: { accountKeys: [PAYER_WALLET, DEFAULT_USDT_ATA], instructions: [] } },
        },
      }),
    });
    assert.equal(underpaid.ok, false);
    assert.equal(underpaid.code, "PAYMENT_UNDERPAID");

    const wrongRecipient = await verifySolanaTxProof({
      signature: VALID_SIG_1,
      config,
      priceTier: "filings",
      replayStore,
      nowSeconds: NOW_SEC,
      fetchImpl: makeDualMock({
        txResult: {
          slot: 1,
          blockTime: NOW_SEC - 5,
          meta: { err: null, preBalances: [5_000_000, 1_000_000], postBalances: [4_000_000, 2_000_000], preTokenBalances: [], postTokenBalances: [] },
          transaction: { message: { accountKeys: [PAYER_WALLET, OTHER_WALLET], instructions: [] } },
        },
      }),
    });
    assert.equal(wrongRecipient.ok, false);
    assert.equal(wrongRecipient.code, "PAYMENT_WRONG_RECIPIENT");

    const failedTx = await verifySolanaTxProof({
      signature: VALID_SIG_1,
      config,
      priceTier: "filings",
      replayStore,
      nowSeconds: NOW_SEC,
      fetchImpl: makeDualMock({
        txResult: { slot: 1, blockTime: NOW_SEC - 5, meta: { err: { InstructionError: [0, "Custom"] } }, transaction: { message: { accountKeys: [] } } },
      }),
    });
    assert.equal(failedTx.ok, false);
    assert.equal(failedTx.code, "PAYMENT_TX_FAILED");

    const expiredTx = await verifySolanaTxProof({
      signature: VALID_SIG_1,
      config,
      priceTier: "filings",
      replayStore,
      nowSeconds: NOW_SEC,
      fetchImpl: makeDualMock({
        txResult: {
          slot: 1,
          blockTime: NOW_SEC - 7200,
          meta: { err: null, preBalances: [5_000_000, 0], postBalances: [4_000_000, 1_000_000] },
          transaction: { message: { accountKeys: [PAYER_WALLET, DEFAULT_RECIPIENT_WALLET] } },
        },
      }),
    });
    assert.equal(expiredTx.ok, false);
    assert.equal(expiredTx.code, "PAYMENT_TX_EXPIRED");
  });

  it("verifies PayAI x402 v2 payment, rejects uninitialized USDC x402, falls back to Dexter on 5xx, and enforces replay", async () => {
    const usdtPayload = encodeBase64Utf8(
      JSON.stringify({ x402Version: 2, accepted: { asset: DEFAULT_USDT_MINT }, payload: { transaction: "base64tx..." } })
    );
    const usdcPayload = encodeBase64Utf8(
      JSON.stringify({ x402Version: 2, accepted: { asset: DEFAULT_USDC_MINT }, payload: { transaction: "base64tx..." } })
    );

    // Unconfigured facilitator -> fails closed
    const unconfigured = await verifyX402Payment({
      headerValue: usdtPayload,
      headerName: "PAYMENT-SIGNATURE",
      config: getPaymentConfig({ X402_FACILITATOR_URL: "" }),
      priceTier: "filings",
      resourceUrl: "https://example.workers.dev/v1/filings",
      description: "Test",
      replayStore: new ReplayStore(),
    });
    assert.equal(unconfigured.ok, false);
    assert.equal(unconfigured.code, "X402_FACILITATOR_NOT_CONFIGURED");

    // Uninitialized USDC ATA -> rejects USDC x402 payload before touching facilitator
    const usdcRejected = await verifyX402Payment({
      headerValue: usdcPayload,
      headerName: "PAYMENT-SIGNATURE",
      config: getPaymentConfig({ X402_FACILITATOR_URL: "https://facilitator.payai.network" }),
      priceTier: "filings",
      resourceUrl: "https://example.workers.dev/v1/filings",
      description: "Test",
      replayStore: new ReplayStore(),
      usdcAtaInitialized: false,
      feePayer: DEFAULT_PAYAI_FEE_PAYER,
    });
    assert.equal(usdcRejected.ok, false);
    assert.equal(usdcRejected.code, "USDC_ATA_UNINITIALIZED");

    // Primary returns 503 on /verify -> automatically fails over to fallback facilitator!
    const replayStore = new ReplayStore();
    const calls = [];
    const mockFacilitators = async (url) => {
      calls.push(url);
      if (url.startsWith("https://primary.fac.test")) {
        return new Response("upstream error", { status: 503 });
      }
      if (url === "https://fallback.fac.test/verify") {
        return new Response(JSON.stringify({ isValid: true, payer: PAYER_WALLET }), { status: 200 });
      }
      if (url === "https://fallback.fac.test/settle") {
        return new Response(JSON.stringify({ success: true, transaction: VALID_SIG_4, payer: PAYER_WALLET }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    };

    const config = getPaymentConfig({
      X402_FACILITATOR_URL: "https://primary.fac.test",
      X402_FALLBACK_FACILITATOR_URL: "https://fallback.fac.test",
    });
    const ok = await verifyX402Payment({
      headerValue: usdtPayload,
      headerName: "PAYMENT-SIGNATURE",
      config,
      priceTier: "filings",
      resourceUrl: "https://example.workers.dev/v1/filings",
      description: "Test",
      replayStore,
      usdcAtaInitialized: false,
      feePayer: DEFAULT_PAYAI_FEE_PAYER,
      fetchImpl: mockFacilitators,
    });
    assert.equal(ok.ok, true);
    assert.deepEqual(calls, [
      "https://primary.fac.test/verify",
      "https://fallback.fac.test/verify",
      "https://fallback.fac.test/settle",
    ]);
    assert.equal(ok.receipt.rail, "x402");
    assert.equal(ok.receipt.facilitator, "https://fallback.fac.test");
    assert.equal(ok.receipt.transaction, VALID_SIG_4);
    assert.ok(ok.paymentResponseHeader);

    const replay = await verifyX402Payment({
      headerValue: usdtPayload,
      headerName: "PAYMENT-SIGNATURE",
      config,
      priceTier: "filings",
      resourceUrl: "https://example.workers.dev/v1/filings",
      description: "Test",
      replayStore,
      usdcAtaInitialized: false,
      feePayer: DEFAULT_PAYAI_FEE_PAYER,
      fetchImpl: mockFacilitators,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "PAYMENT_REPLAY_DETECTED");
  });

  it("advertises both PayAI and Dexter USDC feePayers when USDC ATA is initialized and routes Dexter feePayer payloads to x402.dexter.cash", async () => {
    const config = getPaymentConfig({});
    const replayStore = new ReplayStore();
    const calls = [];
    const multiFacFetch = async (url) => {
      calls.push(url);
      if (url === "https://facilitator.payai.network/supported") {
        return new Response(
          JSON.stringify({
            kinds: [{ x402Version: 2, scheme: "exact", network: config.x402Network, extra: { feePayer: DEFAULT_PAYAI_FEE_PAYER } }],
          }),
          { status: 200 }
        );
      }
      if (url === "https://x402.dexter.cash/supported") {
        return new Response(
          JSON.stringify({
            kinds: [{ x402Version: 2, scheme: "exact", network: config.x402Network, extra: { feePayer: DEFAULT_DEXTER_FEE_PAYER } }],
          }),
          { status: 200 }
        );
      }
      if (url === "https://x402.dexter.cash/verify") {
        return new Response(JSON.stringify({ isValid: true, payer: PAYER_WALLET }), { status: 200 });
      }
      if (url === "https://x402.dexter.cash/settle") {
        return new Response(JSON.stringify({ success: true, transaction: VALID_SIG_3, payer: PAYER_WALLET }), { status: 200 });
      }
      return new Response("Unexpected call", { status: 500 });
    };

    const primary = await getFacilitatorSupport({ config, fetchImpl: multiFacFetch, nowMs: NOW_SEC * 1000 });
    const secondary = await getSecondaryFacilitatorSupport({ config, fetchImpl: multiFacFetch, nowMs: NOW_SEC * 1000 });
    assert.equal(primary.feePayer, DEFAULT_PAYAI_FEE_PAYER);
    assert.equal(secondary.feePayer, DEFAULT_DEXTER_FEE_PAYER);

    const challenge = buildPaymentRequiredResponse({
      config,
      priceTier: "filings",
      resourceUrl: "https://example.workers.dev/v1/filings",
      description: "Test filings",
      usdcAtaInitialized: true,
      feePayer: primary.feePayer,
      secondaryFeePayer: secondary.feePayer,
    });
    const decoded = JSON.parse(decodeBase64Utf8(challenge.headers.get("PAYMENT-REQUIRED")));
    assert.equal(decoded.accepts.length, 3);
    assert.equal(decoded.accepts[0].asset, DEFAULT_USDC_MINT);
    assert.equal(decoded.accepts[0].extra.feePayer, DEFAULT_PAYAI_FEE_PAYER);
    assert.equal(decoded.accepts[1].asset, DEFAULT_USDC_MINT);
    assert.equal(decoded.accepts[1].extra.feePayer, DEFAULT_DEXTER_FEE_PAYER);
    assert.equal(decoded.accepts[2].asset, DEFAULT_USDT_MINT);

    const dexterPayload = encodeBase64Utf8(
      JSON.stringify({
        x402Version: 2,
        accepted: { asset: DEFAULT_USDC_MINT, extra: { feePayer: DEFAULT_DEXTER_FEE_PAYER } },
        payload: { transaction: "dexter_signed_tx" },
      })
    );
    const verified = await verifyX402Payment({
      headerValue: dexterPayload,
      headerName: "PAYMENT-SIGNATURE",
      config,
      priceTier: "filings",
      resourceUrl: "https://example.workers.dev/v1/filings",
      description: "Test filings",
      replayStore,
      usdcAtaInitialized: true,
      feePayer: primary.feePayer,
      secondaryFeePayer: secondary.feePayer,
      fetchImpl: multiFacFetch,
    });
    assert.equal(verified.ok, true);
    assert.equal(verified.receipt.facilitator, "https://x402.dexter.cash");
    assert.equal(verified.receipt.asset, "USDC");
    assert.ok(calls.includes("https://x402.dexter.cash/verify"));
    assert.ok(calls.includes("https://x402.dexter.cash/settle"));
    assert.equal(calls.includes("https://facilitator.payai.network/verify"), false);
  });

  it("redeems credit-pack API keys for SOL/USDT/USDC, prevents tx replay, and enforces tier quotas & feature gates", async () => {
    const config = getPaymentConfig({});
    const replayStore = new ReplayStore();
    const apiKeyStore = new ApiKeyStore();

    // $15.00 USDC transfer -> redeems snapshot_90d tier (100 calls + exports + snapshotPack)
    const tx15Usdc = {
      slot: 476260000,
      blockTime: NOW_SEC - 20,
      meta: {
        err: null,
        preBalances: [5_000_000, 0],
        postBalances: [2_955_000, 2_039_280],
        preTokenBalances: [],
        postTokenBalances: [
          { accountIndex: 1, mint: DEFAULT_USDC_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "15000000", decimals: 6 } },
        ],
      },
      transaction: { message: { accountKeys: [PAYER_WALLET, DEFAULT_USDC_ATA], instructions: [] } },
    };

    // Requesting pro_30d ($25) with only $15 must fail underpaid without burning replay slot
    const underTier = await redeemApiKey({
      signature: VALID_SIG_1,
      requestedTier: "pro_30d",
      config,
      replayStore,
      apiKeyStore,
      fetchImpl: makeDualMock({ txResult: tx15Usdc }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(underTier.ok, false);
    assert.equal(underTier.code, "PAYMENT_UNDERPAID");

    // Auto-detect or explicit snapshot_90d succeeds
    const redeemed = await redeemApiKey({
      signature: VALID_SIG_1,
      config,
      replayStore,
      apiKeyStore,
      fetchImpl: makeDualMock({ txResult: tx15Usdc }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(redeemed.ok, true);
    assert.ok(redeemed.apiKey.startsWith("fdi_live_"));
    assert.equal(redeemed.record.tier, "snapshot_90d");
    assert.equal(redeemed.record.remainingCalls, 100);
    assert.equal(redeemed.record.exports, true);
    assert.equal(redeemed.record.snapshotPack, true);

    // Reusing same tx must fail 409 PAYMENT_REPLAY_DETECTED
    const replay = await redeemApiKey({
      signature: VALID_SIG_1,
      config,
      replayStore,
      apiKeyStore,
      fetchImpl: makeDualMock({ txResult: tx15Usdc }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(replay.ok, false);
    assert.equal(replay.code, "PAYMENT_REPLAY_DETECTED");

    // Consume 1 call for snapshot pack
    const use1 = await verifyAndConsumeApiKey({
      apiKey: redeemed.apiKey,
      apiKeyStore,
      requiresExports: true,
      requiresSnapshotPack: true,
      nowSeconds: NOW_SEC + 5,
    });
    assert.equal(use1.ok, true);
    assert.equal(use1.receipt.remainingCalls, 99);

    // Starter tier ($2 USDT) cannot access CSV exports or snapshot pack
    const tx2Usdt = {
      slot: 476260010,
      blockTime: NOW_SEC - 10,
      meta: {
        err: null,
        preBalances: [5_000_000, 2_039_280],
        postBalances: [4_995_000, 2_039_280],
        preTokenBalances: [{ accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "0" } }],
        postTokenBalances: [{ accountIndex: 1, mint: DEFAULT_USDT_MINT, owner: DEFAULT_RECIPIENT_WALLET, uiTokenAmount: { amount: "2000000" } }],
      },
      transaction: { message: { accountKeys: [PAYER_WALLET, DEFAULT_USDT_ATA], instructions: [] } },
    };
    const starter = await redeemApiKey({
      signature: VALID_SIG_2,
      requestedTier: "starter",
      config,
      replayStore,
      apiKeyStore,
      fetchImpl: makeDualMock({ txResult: tx2Usdt }),
      nowSeconds: NOW_SEC,
    });
    assert.equal(starter.ok, true);
    assert.equal(starter.record.remainingCalls, 50);

    const exportDenied = await verifyAndConsumeApiKey({
      apiKey: starter.apiKey,
      apiKeyStore,
      requiresExports: true,
      nowSeconds: NOW_SEC + 10,
    });
    assert.equal(exportDenied.ok, false);
    assert.equal(exportDenied.code, "API_KEY_TIER_INSUFFICIENT");
  });

  it("aborts hanging facilitator and SOL price fetches via AbortController timeout and falls back cleanly", async () => {
    const config = getPaymentConfig({
      X402_FACILITATOR_URL: "https://hanging-primary.test",
      X402_FALLBACK_FACILITATOR_URL: "https://x402.dexter.cash",
      FALLBACK_SOL_USD_PRICE: "88",
    });
    const hangingFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        assert.ok(init?.signal instanceof AbortSignal);
        if (init.signal.aborted) {
          reject(init.signal.reason || new Error("aborted"));
          return;
        }
        init.signal.addEventListener("abort", () => reject(init.signal.reason || new Error("aborted")), { once: true });
      });

    const [fac, secFac, price] = await Promise.all([
      getFacilitatorSupport({ config, fetchImpl: hangingFetch, nowMs: (NOW_SEC + 5000) * 1000, timeoutMs: 20 }),
      getSecondaryFacilitatorSupport({ config, fetchImpl: hangingFetch, nowMs: (NOW_SEC + 5000) * 1000, timeoutMs: 20 }),
      getSolUsdPrice({ config, fetchImpl: hangingFetch, nowMs: (NOW_SEC + 5000) * 1000, timeoutMs: 20 }),
    ]);

    assert.equal(fac.source, "static_fallback");
    assert.equal(fac.feePayer, DEFAULT_PAYAI_FEE_PAYER);
    assert.equal(secFac.source, "static_fallback");
    assert.equal(secFac.feePayer, DEFAULT_DEXTER_FEE_PAYER);
    assert.equal(price.source, "fallback_static");
    assert.equal(price.usd, 88);
  });

  it("does not poison KV cache with fallback facilitator when primary /supported temporarily fails", async () => {
    const kvStore = new Map();
    const cacheKv = {
      async get(k) {
        return kvStore.has(k) ? kvStore.get(k) : null;
      },
      async put(k, v) {
        kvStore.set(k, v);
      },
    };
    const config = getPaymentConfig({
      X402_FACILITATOR_URL: "https://mock-primary-recover.test",
      X402_FALLBACK_FACILITATOR_URL: "https://mock-fallback-recover.test",
    });

    let primaryDown = true;
    const fetchImpl = async (url) => {
      if (url.startsWith("https://mock-primary-recover.test")) {
        if (primaryDown) return new Response("err", { status: 503 });
        return new Response(
          JSON.stringify({
            kinds: [{ x402Version: 2, scheme: "exact", network: config.x402Network, extra: { feePayer: DEFAULT_PAYAI_FEE_PAYER } }],
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          kinds: [{ x402Version: 2, scheme: "exact", network: config.x402Network, extra: { feePayer: DEFAULT_DEXTER_FEE_PAYER } }],
        }),
        { status: 200 }
      );
    };

    const first = await getFacilitatorSupport({ config, cacheKv, fetchImpl, nowMs: (NOW_SEC + 8000) * 1000 });
    assert.equal(first.source, "fallback_supported");
    assert.equal(first.feePayer, DEFAULT_DEXTER_FEE_PAYER);
    assert.equal(kvStore.size, 0);

    primaryDown = false;
    const second = await getFacilitatorSupport({ config, cacheKv, fetchImpl, nowMs: (NOW_SEC + 8010) * 1000 });
    assert.equal(second.source, "primary_supported");
    assert.equal(second.feePayer, DEFAULT_PAYAI_FEE_PAYER);
    assert.equal(kvStore.size, 1);
  });
});
