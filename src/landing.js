import { conversionPanel } from "./conversion.js";
/**
 * Clean, zero-external-asset HTML landing page & API documentation for GET /.
 */

import {
  getPaymentConfig,
  CREDIT_PACK_TIERS,
  DEFAULT_FALLBACK_SOL_USD_PRICE,
  USDC_ATA_RENT_DISCLOSURE,
  formatAtomic,
} from "./payments.js";
import { CRYPTO_FILING_DELTAS_SNAPSHOT } from "./filing_deltas_data.js";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildSolanaPayUri({ recipient, amount, splToken = null, label, message }) {
  const qs = new URLSearchParams();
  qs.set("amount", String(amount));
  if (splToken) qs.set("spl-token", splToken);
  qs.set("label", label);
  qs.set("message", message);
  return `solana:${recipient}?${qs.toString()}`;
}

/**
 * Render the HTML documentation landing page.
 */
export function renderLandingPage(baseUrl, env = {}, dynamicState = {}) {
  const cfg = getPaymentConfig(env);
  const serviceName = env.SERVICE_NAME || "Octopus SEC Form D & Crypto-ETF Intelligence";
  const version = env.SERVICE_VERSION || "2.1.0";
  const usdcInit = Boolean(dynamicState?.usdcAtaInitialized);
  const usdcStatusText = usdcInit
    ? "Canonical USDC ATA initialized on-chain (zero extra recipient account-creation rent)."
    : USDC_ATA_RENT_DISCLOSURE;
  const solUsd = dynamicState?.solUsdPrice || DEFAULT_FALLBACK_SOL_USD_PRICE;
  const feePayer = dynamicState?.feePayer || "CjNFTjvBhbJJd2B5ePPMHRLx1ELZpa8dwQgGL727eKww";

  const filingsUsdt = formatAtomic(cfg.pricing.filings.atomic6, 6);
  const cryptoUsdt = formatAtomic(cfg.pricing.crypto_etf.atomic6, 6);
  const deltaUsdt = formatAtomic(cfg.pricing.crypto_filing_deltas.atomic6, 6);
  const deltaPackUsdt = formatAtomic(cfg.pricing.crypto_filing_delta_pack.atomic6, 6);

  const sampleFormD = JSON.stringify(
    {
      accessionNumber: "0002167123-26-000001",
      cik: "0002167123",
      entityName: "Helios Robotics, Inc.",
      filingDate: "2026-12-01",
      isAmendment: false,
      industryGroup: "Other Technology",
      entityType: "Corporation",
      stateOfIncorporation: "DE",
      city: "San Francisco",
      state: "CA",
      totalOfferingAmount: 8500000,
      totalAmountSold: 6250000,
      totalInvestors: 14,
      entityClassification: "operating_company",
      secUrl: "https://www.sec.gov/Archives/edgar/data/2167123/000216712326000001/primary_doc.xml",
    },
    null,
    2
  );

  const sampleCryptoEtf = JSON.stringify(
    {
      accessionNumber: "0002071844-26-001935",
      cik: "0002033807",
      entityName: "Franklin Crypto Trust",
      ticker: "EZPZ",
      form: "424B3",
      filingDate: "2026-11-25",
      assetFocus: "MULTI_CRYPTO",
      category: "prospectus_supplement",
      secUrl: "https://www.sec.gov/Archives/edgar/data/2033807/000207184426001935/draftezpz424b3nov2026.htm",
    },
    null,
    2
  );

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        "sec-formd-intel": {
          type: "streamable-http",
          url: `${baseUrl}/mcp`,
        },
      },
    },
    null,
    2
  );

  const packRows = Object.values(CREDIT_PACK_TIERS)
    .map((tier) => {
      const solAmt = (tier.usd / solUsd).toFixed(4);
      const usdcUri = buildSolanaPayUri({
        recipient: cfg.recipientWallet,
        amount: tier.usdStr,
        splToken: cfg.usdcMint,
        label: "Octopus SEC FormD Intel",
        message: `${tier.id} ($${tier.usdStr} USDC)`,
      });
      const usdtUri = buildSolanaPayUri({
        recipient: cfg.recipientWallet,
        amount: tier.usdStr,
        splToken: cfg.usdtMint,
        label: "Octopus SEC FormD Intel",
        message: `${tier.id} ($${tier.usdStr} USDT)`,
      });
      const solUri = buildSolanaPayUri({
        recipient: cfg.recipientWallet,
        amount: solAmt,
        label: "Octopus SEC FormD Intel",
        message: `${tier.id} (~$${tier.usdStr} SOL)`,
      });

      return `<tr>
        <td><code>${escapeHtml(tier.id)}</code><br><small style="color:var(--muted)">${escapeHtml(tier.name)}</small></td>
        <td><strong>$${escapeHtml(tier.usdStr)}</strong></td>
        <td>${escapeHtml(tier.description)}</td>
        <td>
          <a href="${escapeHtml(usdcUri)}">Pay USDC</a> &middot;
          <a href="${escapeHtml(usdtUri)}">Pay USDT</a> &middot;
          <a href="${escapeHtml(solUri)}">Pay ~${escapeHtml(solAmt)} SOL</a>
        </td>
      </tr>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(serviceName)}</title>
<style>
  :root {
    --bg: #0b1020;
    --card: #121a2f;
    --border: #253252;
    --text: #e6edf7;
    --muted: #98a7c7;
    --accent: #38bdf8;
    --green: #34d399;
    --amber: #fbbf24;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Inter, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.55;
  }
  .wrap { max-width: 1000px; margin: 0 auto; padding: 36px 20px 64px; }
  h1 { font-size: 2rem; margin: 0 0 8px; letter-spacing: -0.02em; }
  h2 { font-size: 1.25rem; margin: 32px 0 12px; color: var(--accent); }
  p { color: var(--muted); margin: 0 0 14px; }
  .badge {
    display: inline-block; padding: 3px 10px; border-radius: 999px;
    font-size: 0.78rem; font-weight: 600; margin-right: 6px; margin-bottom: 6px;
    background: rgba(56, 189, 248, 0.14); color: var(--accent); border: 1px solid rgba(56, 189, 248, 0.35);
  }
  .badge.ok { background: rgba(52, 211, 153, 0.14); color: var(--green); border-color: rgba(52, 211, 153, 0.35); }
  .card {
    background: var(--card); border: 1px solid var(--border);
    border-radius: 10px; padding: 18px 20px; margin-bottom: 16px;
  }
  table { width: 100%; border-collapse: collapse; font-size: 0.9rem; }
  th, td { text-align: left; padding: 10px 8px; border-bottom: 1px solid var(--border); vertical-align: top; }
  th { color: var(--muted); font-weight: 600; }
  code, pre {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 0.85rem;
  }
  code { background: rgba(255,255,255,0.06); padding: 2px 5px; border-radius: 4px; color: #dbeafe; }
  pre {
    background: #070b15; border: 1px solid var(--border);
    border-radius: 8px; padding: 14px; overflow-x: auto; color: #dbeafe; margin: 10px 0 0;
  }
  a { color: var(--accent); text-decoration: none; }
  a:hover { text-decoration: underline; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 14px; }
  .mono { word-break: break-all; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.82rem; color: #cbd5e1; }
  .links { margin-top: 14px; display: flex; flex-wrap: wrap; gap: 14px; font-size: 0.9rem; }
</style>
</head>
<body>
<div class="wrap">
  <div>
    <span class="badge ok">SEC EDGAR Live</span>
    <span class="badge ok">PayAI x402 v2</span>
    <span class="badge">Solana Pay + Tx-Proof</span>
    <span class="badge">Remote MCP Streamable HTTP</span>
    <span class="badge">Crypto-ETF Feed</span>
  </div>
  <h1>${escapeHtml(serviceName)}</h1>
  <p>Production SEC EDGAR Form D &amp; D/A operating-startup intelligence plus Spot/Futures Crypto-ETF &amp; Digital-Asset Treasury SEC filings. Automatically parses <code>primary_doc.xml</code> and filters out Pooled Investment Funds, LPs, and SPVs. Pay permissionlessly via PayAI x402 v2, direct Solana Mainnet transfers (SOL/USDT/USDC), or instant KV-backed API key packs.</p>
  <div class="links">
    <a href="/v1/preview">Free Startup Preview (/v1/preview)</a>
    <a href="/v1/crypto-etf/preview">Free Crypto-ETF Preview (/v1/crypto-etf/preview)</a>
    <a href="/v1/crypto-filing-deltas/sample">Free $5 Filing Delta Sample (/v1/crypto-filing-deltas/sample)</a>
    <a href="/openapi.json">OpenAPI 3.1 Spec</a>
    <a href="/.well-known/mcp/server-card.json">MCP Server Card</a>
    <a href="/.well-known/x402.json">x402 Discovery</a>
    <a href="/health">Health</a>
    <a href="https://github.com/Drax3041-tech/sec-formd-mcp">GitHub</a>
    <a href="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/sec-formd-mcp">Glama MCP Connector</a>
  </div>
  <div style="margin-top:14px">
    <a href="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/sec-formd-mcp"><img src="https://glama.ai/mcp/connectors/io.github.Drax3041-tech/sec-formd-mcp/badges/score.svg" alt="SEC Form D &amp; Crypto-ETF Intelligence MCP connector" height="24" /></a>
  </div>

  <h2>API Endpoints &amp; Pricing</h2>
  <div class="card">
    <table>
      <thead>
        <tr><th>Endpoint</th><th>Method</th><th>Price</th><th>Description</th></tr>
      </thead>
      <tbody>
        <tr>
          <td><code>/v1/preview</code></td>
          <td>GET</td>
          <td><strong style="color:var(--green)">Free</strong> (20/day/IP)</td>
          <td>Up to 5 recent cleaned operating-company Form D filings. Zero auth required.</td>
        </tr>
        <tr>
          <td><code>/v1/crypto-etf/preview</code></td>
          <td>GET</td>
          <td><strong style="color:var(--green)">Free</strong> (20/day/IP)</td>
          <td>Up to 5 recent Crypto-ETF &amp; Digital-Asset Treasury SEC filings. Zero auth required.</td>
        </tr>
        <tr>
          <td><code>/v1/filings</code> &amp; <code>/v1/startups</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.filings.usd)}</strong> (${escapeHtml(filingsUsdt)} USDT${usdcInit ? "/USDC" : ""} or SOL)</td>
          <td>Filterable Form D / D/A search (state, min/max sold, industry, query, JSON/JSONL/CSV).</td>
        </tr>
        <tr>
          <td><code>/v1/filings/:accession</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.filing.usd)}</strong></td>
          <td>Single parsed Form D / D/A filing lookup by SEC accession number.</td>
        </tr>
        <tr>
          <td><code>/v1/company/:cik</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.company.usd)}</strong></td>
          <td>Normalized Form D history + chronological raise deltas for any SEC CIK.</td>
        </tr>
        <tr>
          <td><code>/v1/crypto-etf</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.crypto_etf.usd)}</strong> (${escapeHtml(cryptoUsdt)} USDT${usdcInit ? "/USDC" : ""} or SOL)</td>
          <td>Spot/futures Crypto-ETF &amp; digital-asset treasury SEC filings (S-1, 19b-4, 8-K, 424B3, N-1A).</td>
        </tr>
        <tr>
          <td><code>/v1/packs/operating-startups-90d</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.snapshot_pack.usd)}</strong> (or Snapshot/Pro key)</td>
          <td>90-day cleaned Operating-Startup Form D Snapshot Pack (JSON, JSONL, CSV).</td>
        </tr>
        <tr>
          <td><code>/v1/crypto-filing-deltas/sample</code></td>
          <td>GET</td>
          <td><strong style="color:var(--green)">Free</strong> (zero auth)</td>
          <td>Dated sample (&le;3 verified SEC EDGAR filings), schema, 10-issuer watchlist CIK map, and Python/Node.js loader for the $5 Crypto-ETF Filing Delta Pack.</td>
        </tr>
        <tr>
          <td><code>/v1/crypto-filing-deltas</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.crypto_filing_deltas.usd)}</strong> (${escapeHtml(deltaUsdt)} USDT${usdcInit ? "/USDC" : ""} or SOL)</td>
          <td>Filterable, deduplicated SEC Crypto-ETF &amp; Treasury watchlist filing deltas (<code>since</code>, <code>cik</code>, <code>form</code>, <code>category</code>, <code>limit</code>, <code>cursor</code>).</td>
        </tr>
        <tr>
          <td><code>/v1/crypto-filing-deltas/packs/latest</code></td>
          <td>GET</td>
          <td><strong>$${escapeHtml(cfg.pricing.crypto_filing_delta_pack.usd)}</strong> (${escapeHtml(deltaPackUsdt)} USDT${usdcInit ? "/USDC" : ""} or <code>delta_pack_5</code>+ key)</td>
          <td>Full 20-business-day SEC Crypto-ETF &amp; Treasury Filing Delta Pack (${CRYPTO_FILING_DELTAS_SNAPSHOT.manifest.record_count} verified filings, ${escapeHtml(CRYPTO_FILING_DELTAS_SNAPSHOT.window_start)}..${escapeHtml(CRYPTO_FILING_DELTAS_SNAPSHOT.window_end)}, typed JSONL + SHA-256 manifest + loader).</td>
        </tr>
        <tr>
          <td><code>/v1/keys/redeem</code></td>
          <td>POST</td>
          <td>$2 – $25 packs</td>
          <td>Redeem a Solana tx (SOL/USDT/USDC) for a durable KV-backed <code>X-API-Key</code>.</td>
        </tr>
        <tr>
          <td><code>/mcp</code></td>
          <td>POST</td>
          <td>Free / $0.05 – $5.00</td>
          <td>Remote MCP Streamable HTTP (x402 v2 <code>_meta["x402/payment"]</code>, <code>X-Solana-Tx</code>, <code>X-API-Key</code>).</td>
        </tr>
      </tbody>
    </table>
  </div>

  <h2>Instant Credit Packs via Solana Pay (No KYC)</h2>
  <div class="card">
    <p>Send SOL, USDT, or USDC to the settlement wallet below, then redeem the confirmed tx signature at <code>POST ${escapeHtml(baseUrl)}/v1/keys/redeem</code> to receive your API key immediately. Includes the <strong>$5 Crypto-ETF Filing Delta Pack</strong> (<code>delta_pack_5</code>: full 20-business-day JSONL pack + 100 API/MCP calls).</p>
    <p><strong>USDC status:</strong> ${escapeHtml(usdcStatusText)}</p>
    <table>
      <thead>
        <tr><th>Tier</th><th>Price</th><th>Entitlements</th><th>Solana Pay Links (SOL spot ~$${escapeHtml(solUsd.toFixed(2))})</th></tr>
      </thead>
      <tbody>
        ${packRows}
      </tbody>
    </table>
  </div>

  <h2>Dual-Rail Payment Configuration</h2>
  <div class="grid">
    <div class="card">
      <strong>Rail A: PayAI x402 v2 (Active)</strong>
      <p style="margin-top:6px">Paid routes return HTTP <code>402</code> with base64 <code>PAYMENT-REQUIRED</code> header + PayAI Bazaar discovery metadata. Send proof via <code>PAYMENT-SIGNATURE</code> (v2) or <code>X-PAYMENT</code> (v1).</p>
      <p><strong>Facilitator:</strong> <code>${escapeHtml(cfg.x402FacilitatorUrl)}</code><br>
      <strong>Fee Payer:</strong> <span class="mono">${escapeHtml(feePayer)}</span><br>
      <strong>Active x402 Assets:</strong> <code>${usdcInit ? "USDC, USDT" : "USDT only (USDC ATA uninitialized)"}</code></p>
    </div>
    <div class="card">
      <strong>Rail B: Direct Solana Mainnet Tx-Proof</strong>
      <p style="margin-top:6px">Pay directly in SOL, USDT, or USDC, then pass <code>X-Solana-Tx: &lt;signature&gt;</code> or redeem an API key.</p>
      <p><strong>Recipient Wallet (SOL):</strong><br><span class="mono">${escapeHtml(cfg.recipientWallet)}</span></p>
      <p><strong>USDT ATA (Initialized):</strong><br><span class="mono">${escapeHtml(cfg.usdtAta)}</span></p>
      <p><strong>USDC ATA (${usdcInit ? "Initialized" : "Uninitialized — see rent notice above"}):</strong><br><span class="mono">${escapeHtml(cfg.usdcAta)}</span></p>
    </div>
  </div>

  <h2>Quickstart &amp; Remote MCP Config</h2>
  <div class="card">
    <strong>1. Free live previews (zero auth):</strong>
    <pre>curl -s "${escapeHtml(baseUrl)}/v1/preview" | jq .
curl -s "${escapeHtml(baseUrl)}/v1/crypto-etf/preview" | jq .
curl -s "${escapeHtml(baseUrl)}/v1/crypto-filing-deltas/sample" | jq .</pre>
    <strong style="display:block;margin-top:14px">2. Inspect x402 v2 challenge &amp; redeem a Solana tx for an API key:</strong>
    <pre>curl -i "${escapeHtml(baseUrl)}/v1/crypto-filing-deltas?since=2026-11-15&amp;limit=5"
curl -s -X POST "${escapeHtml(baseUrl)}/v1/keys/redeem" \\
  -H "Content-Type: application/json" \\
  -d '{"signature":"&lt;SOLANA_TX_SIG&gt;","tier":"delta_pack_5"}' | jq .
curl -s -H "X-API-Key: fdi_live_..." "${escapeHtml(baseUrl)}/v1/crypto-filing-deltas/packs/latest" | jq .</pre>
    <strong style="display:block;margin-top:14px">3. Claude Desktop / Cursor / Codex Remote MCP Config:</strong>
    <pre>${escapeHtml(mcpSnippet)}</pre>
  </div>

  ${conversionPanel({wallet:cfg.recipientWallet,usdcMint:cfg.usdcMint,usdtMint:cfg.usdtMint,service:"sec-formd-intel",paid:"/v1/crypto-filing-deltas/packs/latest",usdcAtaInitialized:usdcInit,packs:Object.values(CREDIT_PACK_TIERS).map(t=>({id:t.id,name:t.name||t.id,usd:t.usdStr,calls:t.calls,sol:(Math.ceil(t.usd / solUsd * 1e9)/1e9).toFixed(9)}))})}
  <h2>Live Schema Examples</h2>
  <div class="grid">
    <div class="card">
      <strong>Operating-Startup Form D Record</strong>
      <pre>${escapeHtml(sampleFormD)}</pre>
    </div>
    <div class="card">
      <strong>Crypto-ETF SEC Filing Record</strong>
      <pre>${escapeHtml(sampleCryptoEtf)}</pre>
    </div>
  </div>

  <p style="font-size:0.82rem;margin-top:28px">Version ${escapeHtml(version)} &middot; Origin: <code>${escapeHtml(baseUrl)}</code> &middot; Public SEC EDGAR data. Not investment advice.</p>
</div>
</body>
</html>`;
}
