#!/usr/bin/env node
/**
 * Live SEC EDGAR Form D Benchmark Script (50 consecutive filings).
 * Respects SEC fair-access guidelines (<= 4 req/sec, clean User-Agent).
 */

import { writeFile } from "node:fs/promises";
import { SecClient, parseFormDXml, DEFAULT_SEC_USER_AGENT } from "../src/sec.js";

const TARGET_COUNT = Number(process.env.BENCHMARK_COUNT || 50);
const MIN_INTERVAL_MS = Number(process.env.SEC_MIN_INTERVAL_MS || 280); // ~3.57 req/sec ceiling
const USER_AGENT = process.env.SEC_USER_AGENT || DEFAULT_SEC_USER_AGENT;
const JSON_OUT = process.env.BENCHMARK_JSON_OUT || "";

async function main() {
  const startWall = Date.now();
  const client = new SecClient({
    userAgent: USER_AGENT,
    minIntervalMs: MIN_INTERVAL_MS,
  });

  // Query recent Form D & D/A filings (past 7 days window)
  const endDate = new Date().toISOString().slice(0, 10);
  const startDate = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  console.log(`[benchmark] Querying SEC EFTS (${startDate}..${endDate}) with User-Agent="${USER_AGENT}", minIntervalMs=${MIN_INTERVAL_MS}`);
  const indexRes = await client.searchIndex({ startDate, endDate, formType: "all" });
  const slice = indexRes.hits.slice(0, TARGET_COUNT);
  console.log(`[benchmark] EFTS returned ${indexRes.hits.length} hits (total=${indexRes.total}). Benchmarking ${slice.length} consecutive filings...`);

  const parsed = [];
  const failures = [];
  const fetchLatenciesMs = [];

  for (let i = 0; i < slice.length; i++) {
    const hit = slice[i];
    const t0 = Date.now();
    try {
      const xml = await client.fetchFormDXml(hit.secUrl, `bench:${hit.accessionNumber}`);
      const record = parseFormDXml(xml, {
        accessionNumber: hit.accessionNumber,
        filingDate: hit.filingDate,
        secUrl: hit.secUrl,
        secIndexUrl: hit.secIndexUrl,
        incStateFromIndex: hit.incStates[0] || null,
      });
      fetchLatenciesMs.push(Date.now() - t0);
      parsed.push(record);
    } catch (err) {
      fetchLatenciesMs.push(Date.now() - t0);
      failures.push({
        accessionNumber: hit.accessionNumber,
        secUrl: hit.secUrl,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    if ((i + 1) % 10 === 0 || i + 1 === slice.length) {
      const elapsedSec = ((Date.now() - startWall) / 1000).toFixed(1);
      console.log(`[benchmark] Progress: ${i + 1}/${slice.length} (${elapsedSec}s elapsed, ${failures.length} errors)`);
    }
  }

  // Bonus live check: test getCompanyFormDHistory on one amendment or first operating company
  const historyCandidate =
    parsed.find((p) => p.isAmendment && p.entityClassification === "operating_company") ||
    parsed.find((p) => p.entityClassification === "operating_company") ||
    parsed[0];
  let companyHistorySample = null;
  if (historyCandidate) {
    try {
      const hist = await client.getCompanyFormDHistory(historyCandidate.cik, { limit: 5 });
      companyHistorySample = {
        cik: hist.cik,
        companyName: hist.companyName,
        totalFormDFilings: hist.totalFormDFilings,
        initialFilingsCount: hist.initialFilingsCount,
        amendmentsCount: hist.amendmentsCount,
        latestAmountSold: hist.latestAmountSold,
        latestRaiseDelta: hist.filings[0]?.raiseDelta || null,
      };
    } catch (err) {
      companyHistorySample = {
        cik: historyCandidate.cik,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  const totalRuntimeMs = Date.now() - startWall;
  const totalRequests = 1 + slice.length + (companyHistorySample ? 1 : 0);
  const effectiveReqPerSec = Number((totalRequests / (totalRuntimeMs / 1000)).toFixed(2));
  const parseSuccessRate = Number(((parsed.length / slice.length) * 100).toFixed(2));

  const byClass = {
    operating_company: parsed.filter((r) => r.entityClassification === "operating_company"),
    pooled_investment_fund: parsed.filter((r) => r.entityClassification === "pooled_investment_fund"),
    spv_or_holding: parsed.filter((r) => r.entityClassification === "spv_or_holding"),
  };

  const industryCounts = {};
  for (const r of byClass.operating_company) {
    const key = r.industryGroup || "Unknown";
    industryCounts[key] = (industryCounts[key] || 0) + 1;
  }

  const avgLatencyMs =
    fetchLatenciesMs.length > 0
      ? Math.round(fetchLatenciesMs.reduce((a, b) => a + b, 0) / fetchLatenciesMs.length)
      : 0;

  const summary = {
    timestamp: new Date().toISOString(),
    window: { startDate, endDate },
    config: { userAgent: USER_AGENT, minIntervalMs: MIN_INTERVAL_MS, targetCount: slice.length },
    metrics: {
      attempted: slice.length,
      parsedOk: parsed.length,
      failed: failures.length,
      parseSuccessRatePct: parseSuccessRate,
      totalRuntimeMs,
      totalRuntimeSec: Number((totalRuntimeMs / 1000).toFixed(2)),
      avgPerFilingMs: avgLatencyMs,
      effectiveReqPerSec,
    },
    classificationSplit: {
      operating_company: byClass.operating_company.length,
      pooled_investment_fund: byClass.pooled_investment_fund.length,
      spv_or_holding: byClass.spv_or_holding.length,
    },
    operatingIndustryCounts: industryCounts,
    operatingCompanies: byClass.operating_company.map((r) => ({
      accessionNumber: r.accessionNumber,
      cik: r.cik,
      entityName: r.entityName,
      filingDate: r.filingDate,
      formType: r.formType,
      industryGroup: r.industryGroup,
      entityType: r.entityType,
      city: r.city,
      state: r.state,
      totalOfferingAmount: r.totalOfferingAmount,
      totalOfferingAmountIndefinite: r.totalOfferingAmountIndefinite,
      totalAmountSold: r.totalAmountSold,
      totalInvestors: r.totalInvestors,
      federalExemptions: r.federalExemptions,
      relatedPersonsCount: r.relatedPersons.length,
      leadPerson: r.relatedPersons[0] || null,
      classificationReasons: r.classificationReasons,
      secUrl: r.secUrl,
    })),
    spvOrHolding: byClass.spv_or_holding.map((r) => ({
      entityName: r.entityName,
      industryGroup: r.industryGroup,
      entityType: r.entityType,
      totalAmountSold: r.totalAmountSold,
      classificationReasons: r.classificationReasons,
    })),
    pooledFundsSample: byClass.pooled_investment_fund.slice(0, 10).map((r) => ({
      entityName: r.entityName,
      industryGroup: r.industryGroup,
      investmentFundType: r.investmentFundType,
      totalAmountSold: r.totalAmountSold,
      classificationReasons: r.classificationReasons,
    })),
    companyHistorySample,
    failures,
  };

  if (JSON_OUT) {
    await writeFile(JSON_OUT, JSON.stringify(summary, null, 2), "utf8");
  }

  console.log("\n=== BENCHMARK SUMMARY ===");
  console.log(JSON.stringify({
    metrics: summary.metrics,
    classificationSplit: summary.classificationSplit,
    operatingIndustryCounts: summary.operatingIndustryCounts,
    companyHistorySample: summary.companyHistorySample,
    failures: summary.failures,
  }, null, 2));

  console.log("\n=== OPERATING COMPANIES DETECTED ===");
  for (const op of summary.operatingCompanies) {
    console.log(
      `- ${op.entityName} | ${op.industryGroup} | ${op.entityType} | ${op.city || "?"}, ${op.state || "?"} | Sold: $${op.totalAmountSold ?? "?"} / Offer: ${op.totalOfferingAmountIndefinite ? "Indefinite" : "$" + (op.totalOfferingAmount ?? "?")} | Investors: ${op.totalInvestors ?? "?"}`
    );
  }

  console.log("\n=== SPV / HOLDING ENTITIES DETECTED ===");
  for (const spv of summary.spvOrHolding) {
    console.log(`- ${spv.entityName} | ${spv.industryGroup} | ${spv.entityType} | reasons=[${spv.classificationReasons.join(", ")}]`);
  }

  if (parseSuccessRate < 98) {
    console.error(`[benchmark] FAIL: Parse success rate ${parseSuccessRate}% < 98%`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("[benchmark] FATAL:", err);
  process.exit(1);
});
