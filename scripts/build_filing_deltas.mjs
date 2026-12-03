#!/usr/bin/env node
/**
 * Deterministic SEC EDGAR Crypto ETF & Crypto Treasury Filing Delta Pack Builder.
 *
 * Fetches official `https://data.sec.gov/submissions/CIK{10-digit}.json` records at <= 1 req/sec
 * using an authorized Fair-Access User-Agent, filters to relevant SEC form families within the
 * bounded 20-business-day / 30-calendar-day window, deduplicates by accession number, classifies
 * amendment status (preserving `unknown_parent` when parent accession cannot be verified),
 * computes exact SHA-256 over the deterministic JSONL payload, and emits `src/filing_deltas_data.js`.
 *
 * Usage:
 *   node scripts/build_filing_deltas.mjs [--as-of 2026-12-02] [--window-start 2026-11-03]
 */

import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const OUTPUT_PATH = path.join(PROJECT_ROOT, "src", "filing_deltas_data.js");

const SEC_USER_AGENT = process.env.SEC_USER_AGENT || "Octopus FormDIntel research@octopusintel.com";
const MIN_REQUEST_INTERVAL_MS = 1100; // Strictly <= 1 req/sec polite SEC fair-access pacing

/**
 * Curated, live-verified 10-issuer SEC Crypto ETF & Crypto Treasury watchlist.
 */
export const CURATED_WATCHLIST = [
  {
    cik: "0001050446",
    ticker: "MSTR",
    issuer_label: "Strategy Inc",
    category: "crypto_treasury_and_infra",
    asset_focus: "BTC",
  },
  {
    cik: "0001679788",
    ticker: "COIN",
    issuer_label: "Coinbase Global, Inc.",
    category: "crypto_treasury_and_infra",
    asset_focus: "MULTI_CRYPTO",
  },
  {
    cik: "0001507605",
    ticker: "MARA",
    issuer_label: "MARA Holdings, Inc.",
    category: "crypto_treasury_and_infra",
    asset_focus: "BTC",
  },
  {
    cik: "0001167419",
    ticker: "RIOT",
    issuer_label: "Riot Platforms, Inc.",
    category: "crypto_treasury_and_infra",
    asset_focus: "BTC",
  },
  {
    cik: "0000827876",
    ticker: "CLSK",
    issuer_label: "CleanSpark, Inc.",
    category: "crypto_treasury_and_infra",
    asset_focus: "BTC",
  },
  {
    cik: "0001980994",
    ticker: "IBIT",
    issuer_label: "iShares Bitcoin Trust ETF",
    category: "spot_crypto_etf",
    asset_focus: "BTC",
  },
  {
    cik: "0001588489",
    ticker: "GBTC",
    issuer_label: "Grayscale Bitcoin Trust ETF",
    category: "spot_crypto_etf",
    asset_focus: "BTC",
  },
  {
    cik: "0001852317",
    ticker: "FBTC",
    issuer_label: "Fidelity Wise Origin Bitcoin Fund",
    category: "spot_crypto_etf",
    asset_focus: "BTC",
  },
  {
    cik: "0001763415",
    ticker: "BITB",
    issuer_label: "Bitwise Bitcoin ETF",
    category: "spot_crypto_etf",
    asset_focus: "BTC",
  },
  {
    cik: "0001869699",
    ticker: "ARKB",
    issuer_label: "Ark 21Shares Bitcoin ETF",
    category: "spot_crypto_etf",
    asset_focus: "BTC",
  },
];

const EXACT_TARGET_FORMS = new Set([
  "S-1",
  "S-1/A",
  "S-3",
  "S-3/A",
  "S-3ASR",
  "8-K",
  "8-K/A",
  "10-Q",
  "10-Q/A",
  "10-K",
  "10-K/A",
  "POS AM",
  "497",
  "N-1A",
  "N-1A/A",
  "D",
  "D/A",
]);

export const TARGET_FORM_FAMILIES = [
  "S-1",
  "S-1/A",
  "S-3",
  "S-3/A",
  "S-3ASR",
  "8-K",
  "8-K/A",
  "10-Q",
  "10-Q/A",
  "10-K",
  "10-K/A",
  "424B*",
  "POS AM",
  "497",
  "N-1A",
  "N-1A/A",
  "D",
  "D/A",
];

export const FIELD_DEFINITIONS = {
  accession_number: "Unique SEC EDGAR accession identifier (NNNNNNNNNN-NN-NNNNNN); primary deduplication key.",
  cik: "10-digit zero-padded SEC Central Index Key.",
  issuer_name: "Normalized legal entity name as reported in official SEC EDGAR submissions metadata.",
  ticker: "Primary trading ticker symbol from the curated watchlist / SEC metadata.",
  category: "Issuer bucket: spot_crypto_etf or crypto_treasury_and_infra.",
  asset_focus: "Primary digital-asset exposure focus (BTC or MULTI_CRYPTO).",
  form: "Official SEC form type (S-1, S-1/A, S-3, S-3/A, S-3ASR, 8-K, 8-K/A, 10-Q, 10-Q/A, 10-K, 10-K/A, 424B*, POS AM, 497, N-1A, D, D/A).",
  filing_date: "Official SEC EDGAR filing date (YYYY-MM-DD).",
  report_date: "Period of report date reported by SEC submissions JSON (YYYY-MM-DD or null).",
  acceptance_datetime: "UTC acceptance timestamp reported by SEC EDGAR (ISO-8601 string or null).",
  file_number: "SEC file number associated with the submission (or null).",
  primary_document: "Primary filing document filename inside the SEC EDGAR accession directory.",
  primary_doc_description: "SEC primary document description (or null).",
  items: "Reported SEC form item codes (e.g. 8-K item numbers such as 7.01, 8.01) as string array.",
  is_amendment: "Boolean indicating whether the filing is an amendment (/A or POS AM).",
  amendment_status: "Classification of filing lineage: initial, amendment (verified unique registration parent), or unknown_parent (amendment whose exact parent accession is not uniquely provable from submissions metadata).",
  parent_accession: "Verified parent accession number when amendment_status='amendment', 'unknown_parent' when amendment_status='unknown_parent', or null for initial filings.",
  sec_url: "Canonical https://www.sec.gov/Archives/edgar/data/{cik_no_zeros}/{accession_nodash}/{primaryDocument} link.",
  sec_index_url: "Canonical SEC EDGAR accession index HTML page.",
  source_endpoint: "Official https://data.sec.gov/submissions/CIK{10-digit}.json endpoint used as provenance.",
};

export function isTargetForm(rawForm) {
  const form = String(rawForm || "").trim().toUpperCase();
  if (!form) return false;
  if (EXACT_TARGET_FORMS.has(form)) return true;
  if (/^424B\d*$/.test(form)) return true;
  return false;
}

export function normalizeIssuerName(rawName, fallback) {
  const name = String(rawName || fallback || "").trim();
  if (!name) return fallback || "";
  if (name === name.toUpperCase() && fallback) {
    return fallback;
  }
  return name;
}

export function buildCanonicalSecLinks(cik, accessionNumber, primaryDocument) {
  const cikNoZeros = String(cik).replace(/^0+/, "") || "0";
  const accessionNoDash = String(accessionNumber).replace(/-/g, "");
  const cleanDoc = String(primaryDocument || "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/^xsl[^/]+\//i, "");
  const secUrl = cleanDoc
    ? `https://www.sec.gov/Archives/edgar/data/${cikNoZeros}/${accessionNoDash}/${cleanDoc}`
    : `https://www.sec.gov/Archives/edgar/data/${cikNoZeros}/${accessionNoDash}/${accessionNumber}-index.htm`;
  const secIndexUrl = `https://www.sec.gov/Archives/edgar/data/${cikNoZeros}/${accessionNoDash}/${accessionNumber}-index.htm`;
  return { secUrl, secIndexUrl, cleanDoc: cleanDoc || null };
}

/**
 * Classify amendment lineage conservatively:
 * - Non-amendment forms -> `initial`, `parent_accession: null`
 * - Amendment forms (`/A` or `POS AM`) -> only link `parent_accession` if a Securities Act `333-*`
 *   registration file number matches a UNIQUE earlier base-form filing in the issuer's submissions array.
 *   Otherwise explicitly label `amendment_status: "unknown_parent"` and `parent_accession: "unknown_parent"`.
 */
export function classifyAmendment(form, fileNumber, filingDate, accessionNumber, allRecentRows) {
  const upper = String(form || "").trim().toUpperCase();
  const isAmendment = upper.endsWith("/A") || upper === "POS AM";
  if (!isAmendment) {
    return {
      is_amendment: false,
      amendment_status: "initial",
      parent_accession: null,
    };
  }

  const fn = String(fileNumber || "").trim();
  if (fn.startsWith("333-")) {
    const baseForm = upper === "POS AM" ? null : upper.slice(0, -2);
    const matchingInitials = allRecentRows.filter((row) => {
      if (row.accessionNumber === accessionNumber) return false;
      if (row.fileNumber !== fn) return false;
      const rf = row.form.toUpperCase();
      if (rf.endsWith("/A") || rf === "POS AM") return false;
      if (baseForm && rf !== baseForm && !(baseForm === "S-3" && rf === "S-3ASR")) return false;
      if (row.filingDate && filingDate && row.filingDate > filingDate) return false;
      return true;
    });
    if (matchingInitials.length === 1) {
      return {
        is_amendment: true,
        amendment_status: "amendment",
        parent_accession: matchingInitials[0].accessionNumber,
      };
    }
  }

  return {
    is_amendment: true,
    amendment_status: "unknown_parent",
    parent_accession: "unknown_parent",
  };
}

function parseCliArgs(argv) {
  const opts = {
    asOf: "2026-12-02",
    windowStart: "2026-11-03", // 20 SEC business days / 30 calendar days inclusive up to 2026-12-02
  };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--as-of" && argv[i + 1]) {
      opts.asOf = argv[++i];
    } else if (argv[i] === "--window-start" && argv[i + 1]) {
      opts.windowStart = argv[++i];
    }
  }
  return opts;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function fetchSecSubmissions(cik) {
  const url = `https://data.sec.gov/submissions/CIK${cik}.json`;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, {
        headers: {
          "User-Agent": SEC_USER_AGENT,
          Accept: "application/json",
          "Accept-Encoding": "gzip, deflate",
        },
      });
      if (res.ok) {
        return { url, data: await res.json() };
      }
      if (res.status === 429 || res.status === 503) {
        await sleep(1500 * attempt);
        continue;
      }
      throw new Error(`SEC EDGAR HTTP ${res.status} for ${url}`);
    } catch (err) {
      lastErr = err;
      await sleep(1500 * attempt);
    }
  }
  throw lastErr || new Error(`Failed to fetch ${url}`);
}

async function main() {
  const { asOf, windowStart } = parseCliArgs(process.argv.slice(2));
  const windowEnd = asOf;

  console.log(
    `Building SEC Crypto ETF & Treasury Filing Delta Pack (window: ${windowStart} .. ${windowEnd}, pacing: ${MIN_REQUEST_INTERVAL_MS}ms)`
  );

  const verifiedWatchlist = [];
  const coverageGaps = [];
  const dedupedByAccession = new Map();

  for (let idx = 0; idx < CURATED_WATCHLIST.length; idx++) {
    const item = CURATED_WATCHLIST[idx];
    if (idx > 0) {
      await sleep(MIN_REQUEST_INTERVAL_MS);
    }

    const { url: sourceEndpoint, data: sub } = await fetchSecSubmissions(item.cik);
    const officialName = String(sub?.name || "").trim();
    if (!officialName) {
      throw new Error(`CIK ${item.cik} returned missing entity name from SEC submissions JSON`);
    }

    const normalizedName = normalizeIssuerName(officialName, item.issuer_label);
    const officialTickers = Array.isArray(sub?.tickers) ? sub.tickers.filter(Boolean) : [];
    const primaryTicker = item.ticker || officialTickers[0] || null;

    const recent = sub?.filings?.recent || {};
    const forms = Array.isArray(recent.form) ? recent.form : [];
    const accessions = Array.isArray(recent.accessionNumber) ? recent.accessionNumber : [];
    const filingDates = Array.isArray(recent.filingDate) ? recent.filingDate : [];
    const reportDates = Array.isArray(recent.reportDate) ? recent.reportDate : [];
    const acceptanceDateTimes = Array.isArray(recent.acceptanceDateTime) ? recent.acceptanceDateTime : [];
    const fileNumbers = Array.isArray(recent.fileNumber) ? recent.fileNumber : [];
    const primaryDocs = Array.isArray(recent.primaryDocument) ? recent.primaryDocument : [];
    const primaryDescs = Array.isArray(recent.primaryDocDescription) ? recent.primaryDocDescription : [];
    const itemsArr = Array.isArray(recent.items) ? recent.items : [];

    const allRecentRows = [];
    for (let i = 0; i < forms.length; i++) {
      allRecentRows.push({
        form: String(forms[i] || "").trim(),
        accessionNumber: String(accessions[i] || "").trim(),
        filingDate: String(filingDates[i] || "").trim(),
        reportDate: String(reportDates[i] || "").trim() || null,
        acceptanceDateTime: String(acceptanceDateTimes[i] || "").trim() || null,
        fileNumber: String(fileNumbers[i] || "").trim() || null,
        primaryDocument: String(primaryDocs[i] || "").trim() || null,
        primaryDocDescription: String(primaryDescs[i] || "").trim() || null,
        items: Array.isArray(itemsArr[i]) ? itemsArr[i].map((x) => String(x).trim()).filter(Boolean) : [],
      });
    }

    let matchedForIssuer = 0;
    for (const row of allRecentRows) {
      if (!row.accessionNumber || !row.filingDate) continue;
      if (row.filingDate < windowStart || row.filingDate > windowEnd) continue;
      if (!isTargetForm(row.form)) continue;

      const { secUrl, secIndexUrl, cleanDoc } = buildCanonicalSecLinks(
        item.cik,
        row.accessionNumber,
        row.primaryDocument
      );
      const amendment = classifyAmendment(
        row.form,
        row.fileNumber,
        row.filingDate,
        row.accessionNumber,
        allRecentRows
      );

      const record = {
        accession_number: row.accessionNumber,
        cik: item.cik,
        issuer_name: normalizedName,
        ticker: primaryTicker,
        category: item.category,
        asset_focus: item.asset_focus,
        form: row.form.toUpperCase(),
        filing_date: row.filingDate,
        report_date: row.reportDate,
        acceptance_datetime: row.acceptanceDateTime,
        file_number: row.fileNumber,
        primary_document: cleanDoc,
        primary_doc_description: row.primaryDocDescription,
        items: row.items,
        is_amendment: amendment.is_amendment,
        amendment_status: amendment.amendment_status,
        parent_accession: amendment.parent_accession,
        sec_url: secUrl,
        sec_index_url: secIndexUrl,
        source_endpoint: sourceEndpoint,
      };

      if (!dedupedByAccession.has(record.accession_number)) {
        dedupedByAccession.set(record.accession_number, record);
      }
      matchedForIssuer++;
    }

    verifiedWatchlist.push({
      cik: item.cik,
      ticker: primaryTicker,
      tickers: officialTickers.length > 0 ? officialTickers : [primaryTicker].filter(Boolean),
      issuer_name: normalizedName,
      sec_official_name: officialName,
      category: item.category,
      asset_focus: item.asset_focus,
      sic: sub?.sic || null,
      sic_description: sub?.sicDescription || null,
      state_of_incorporation: sub?.stateOfIncorporation || null,
      filings_in_window: matchedForIssuer,
      source_endpoint: sourceEndpoint,
    });

    if (matchedForIssuer === 0) {
      coverageGaps.push({
        cik: item.cik,
        ticker: primaryTicker,
        issuer_name: normalizedName,
        reason: "no_target_form_filings_in_window",
        window_start: windowStart,
        window_end: windowEnd,
      });
    }

    console.log(
      `  [OK] CIK ${item.cik} (${primaryTicker}) — ${normalizedName}: ${matchedForIssuer} target filings in ${windowStart}..${windowEnd}`
    );
  }

  const records = [...dedupedByAccession.values()].sort((a, b) => {
    if (b.filing_date !== a.filing_date) return b.filing_date.localeCompare(a.filing_date);
    const accA = a.acceptance_datetime || "";
    const accB = b.acceptance_datetime || "";
    if (accB !== accA) return accB.localeCompare(accA);
    return b.accession_number.localeCompare(a.accession_number);
  });

  const jsonl = records.length > 0 ? `${records.map((r) => JSON.stringify(r)).join("\n")}\n` : "";
  const sha256Jsonl = crypto.createHash("sha256").update(jsonl, "utf8").digest("hex");
  const jsonlBytes = Buffer.byteLength(jsonl, "utf8");

  const snapshot = {
    pack_id: `sec-crypto-filing-deltas-${windowEnd}`,
    pack_version: "2.1.0",
    schema_version: "1.0.0",
    as_of: `${asOf}T15:00:00Z`,
    window_start: windowStart,
    window_end: windowEnd,
    window_business_days: 20,
    disclaimer:
      "Public SEC EDGAR filing metadata only. EDGAR publication is NOT SEC approval, registration effectiveness, investment advice, or confirmation of any digital-asset treasury purchase. Amendment parent links that cannot be uniquely proven from SEC submissions JSON are explicitly labeled `unknown_parent`.",
    watchlist: verifiedWatchlist,
    coverage_gaps: coverageGaps,
    manifest: {
      record_count: records.length,
      watchlist_count: verifiedWatchlist.length,
      jsonl_bytes: jsonlBytes,
      sha256_jsonl: sha256Jsonl,
      source: "https://data.sec.gov/submissions/CIK{10-digit}.json",
      generated_at: new Date().toISOString(),
      form_families: TARGET_FORM_FAMILIES,
      deduplication_key: "accession_number",
    },
    field_definitions: FIELD_DEFINITIONS,
    records,
    jsonl,
  };

  const moduleSource = [
    "/**",
    " * AUTO-GENERATED by scripts/build_filing_deltas.mjs from official SEC EDGAR submissions JSON.",
    ` * Pack ID: ${snapshot.pack_id}`,
    ` * Window: ${snapshot.window_start} .. ${snapshot.window_end} (${snapshot.window_business_days} SEC business days)`,
    ` * Records: ${snapshot.manifest.record_count} | SHA-256 (JSONL): ${snapshot.manifest.sha256_jsonl}`,
    " * Do not hand-edit records; re-run `node scripts/build_filing_deltas.mjs` to refresh from SEC EDGAR.",
    " */",
    "",
    `export const CRYPTO_FILING_DELTAS_SNAPSHOT = ${JSON.stringify(snapshot, null, 2)};`,
    "",
  ].join("\n");

  await fs.writeFile(OUTPUT_PATH, moduleSource, "utf8");

  console.log("");
  console.log("Generated:", OUTPUT_PATH);
  console.log("Total verified filings:", records.length);
  console.log("Coverage gaps:", coverageGaps.length);
  console.log("JSONL bytes:", jsonlBytes);
  console.log("SHA-256 (JSONL):", sha256Jsonl);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error("Snapshot generation failed:", err);
    process.exit(1);
  });
}
