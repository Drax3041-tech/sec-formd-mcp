/**
 * SEC Crypto ETF & Crypto Treasury Filing Delta Pack Engine.
 *
 * Serves:
 *  - GET /v1/crypto-filing-deltas/sample  (FREE dated sample <=3 records + schema + loader snippet)
 *  - GET /v1/crypto-filing-deltas         (PAID $0.05 filterable, paginated delta feed)
 *  - GET /v1/crypto-filing-deltas/packs/latest (PAID $5.00 full 20-business-day JSONL pack + SHA-256 manifest)
 *
 * Pure Web Standards (zero Node-only imports) — runs identically on Cloudflare Workers and Node 20+.
 */

import { CRYPTO_FILING_DELTAS_SNAPSHOT } from "./filing_deltas_data.js";
import { encodeBase64Utf8, decodeBase64Utf8 } from "./payments.js";

export const VALID_CATEGORIES = new Set(["spot_crypto_etf", "crypto_treasury_and_infra"]);

export const CRYPTO_FILING_DELTA_DISCLAIMER =
  CRYPTO_FILING_DELTAS_SNAPSHOT.disclaimer ||
  "Public SEC EDGAR filing metadata only. EDGAR publication is NOT SEC approval, registration effectiveness, investment advice, or confirmation of any digital-asset treasury purchase. Amendment parent links that cannot be uniquely proven from SEC submissions JSON are explicitly labeled `unknown_parent`.";

export function buildLoaderSnippets(baseUrl = "https://sec-formd-intel.nguyenthanhnam-pye.workers.dev") {
  const cleanOrigin = String(baseUrl || "https://sec-formd-intel.nguyenthanhnam-pye.workers.dev").replace(/\/+$/, "");
  return {
    python_pandas: [
      "import hashlib, io, json, urllib.request",
      "import pandas as pd",
      "",
      `url = "${cleanOrigin}/v1/crypto-filing-deltas/packs/latest"`,
      'req = urllib.request.Request(url, headers={"X-API-Key": "fdi_live_YOUR_KEY"})',
      "with urllib.request.urlopen(req) as resp:",
      "    pack = json.loads(resp.read().decode('utf-8'))",
      "",
      'jsonl_text = pack["jsonl"]',
      'expected_sha = pack["manifest"]["sha256_jsonl"]',
      'actual_sha = hashlib.sha256(jsonl_text.encode("utf-8")).hexdigest()',
      'assert actual_sha == expected_sha, f"Checksum mismatch: {actual_sha} != {expected_sha}"',
      "",
      "df = pd.read_json(io.StringIO(jsonl_text), lines=True)",
      'print(df[["filing_date", "ticker", "form", "amendment_status", "sec_url"]].head(10))',
    ].join("\n"),
    nodejs: [
      'import crypto from "node:crypto";',
      "",
      `const res = await fetch("${cleanOrigin}/v1/crypto-filing-deltas/packs/latest", {`,
      '  headers: { "X-API-Key": "fdi_live_YOUR_KEY" },',
      "});",
      "const pack = await res.json();",
      'const actualSha = crypto.createHash("sha256").update(pack.jsonl, "utf8").digest("hex");',
      'if (actualSha !== pack.manifest.sha256_jsonl) throw new Error("SHA-256 mismatch");',
      'const records = pack.jsonl.trim().split("\\n").filter(Boolean).map((line) => JSON.parse(line));',
      "console.table(records.slice(0, 5).map(({ filing_date, ticker, form, amendment_status }) => ({ filing_date, ticker, form, amendment_status })));",
    ].join("\n"),
  };
}

/**
 * Strictly validate an ISO calendar date string (YYYY-MM-DD).
 * Rejects malformed strings and impossible dates like 2026-02-31.
 */
export function validateIsoCalendarDate(raw) {
  if (raw === null || raw === undefined || raw === "") {
    return { ok: true, value: null };
  }
  const str = String(raw).trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(str);
  if (!match) {
    return { ok: false, error: `Invalid 'since' date "${str}". Expected strict YYYY-MM-DD format.` };
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));
  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() + 1 !== month ||
    dt.getUTCDate() !== day
  ) {
    return { ok: false, error: `Invalid calendar date "${str}" for 'since'.` };
  }
  return { ok: true, value: str };
}

/**
 * Normalize a CIK filter value to 10-digit zero-padded string.
 */
function normalizeCikFilter(raw) {
  if (raw === null || raw === undefined || raw === "") return { ok: true, value: null };
  const digits = String(raw).trim().replace(/^CIK/i, "").replace(/\D/g, "");
  if (!digits || digits.length > 10) {
    return { ok: false, error: `Invalid 'cik' filter "${raw}". Expected 1-10 numeric digits.` };
  }
  return { ok: true, value: digits.padStart(10, "0") };
}

function encodeCursor(offset) {
  return encodeBase64Utf8(JSON.stringify({ v: 1, o: offset }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function decodeCursor(raw) {
  if (raw === null || raw === undefined || raw === "") return { ok: true, offset: 0 };
  try {
    const parsed = JSON.parse(decodeBase64Utf8(String(raw).trim()));
    if (!parsed || parsed.v !== 1 || !Number.isInteger(parsed.o) || parsed.o < 0) {
      return { ok: false, error: "Invalid pagination cursor." };
    }
    return { ok: true, offset: parsed.o };
  } catch {
    return { ok: false, error: "Malformed pagination cursor." };
  }
}

/**
 * Select up to 3 real verified records for the free sample (diversified across categories when possible).
 */
export function selectSampleRecords(records, maxSample = 3) {
  const deduped = [];
  const seen = new Set();
  for (const r of records) {
    if (!r?.accession_number || seen.has(r.accession_number)) continue;
    seen.add(r.accession_number);
    deduped.push(r);
  }
  if (deduped.length <= maxSample) return deduped;

  const selected = [];
  const used = new Set();
  const pickFirst = (predicate) => {
    const found = deduped.find((r) => !used.has(r.accession_number) && predicate(r));
    if (found) {
      used.add(found.accession_number);
      selected.push(found);
    }
  };

  // Show at least 1 spot_crypto_etf and 1 crypto_treasury_and_infra in the 3-record sample
  pickFirst((r) => r.category === "crypto_treasury_and_infra");
  pickFirst((r) => r.category === "spot_crypto_etf");
  for (const r of deduped) {
    if (selected.length >= maxSample) break;
    if (!used.has(r.accession_number)) {
      used.add(r.accession_number);
      selected.push(r);
    }
  }
  return selected.slice(0, maxSample);
}

/**
 * Build FREE `GET /v1/crypto-filing-deltas/sample` / MCP `crypto_filing_delta_sample` payload.
 * Never leaks the full paid pack or raw JSONL blob.
 */
export function getCryptoFilingDeltaSample({ baseUrl, snapshot = CRYPTO_FILING_DELTAS_SNAPSHOT } = {}) {
  const sampleRecords = selectSampleRecords(snapshot.records || [], 3);
  const cleanOrigin = String(baseUrl || "https://sec-formd-intel.nguyenthanhnam-pye.workers.dev").replace(/\/+$/, "");

  return {
    mode: "sample_free",
    pack_id: snapshot.pack_id,
    pack_version: snapshot.pack_version,
    schema_version: snapshot.schema_version,
    as_of: snapshot.as_of,
    window_start: snapshot.window_start,
    window_end: snapshot.window_end,
    window_business_days: snapshot.window_business_days,
    sample_count: sampleRecords.length,
    total_snapshot_records: snapshot.manifest.record_count,
    truncated_for_free_sample: snapshot.manifest.record_count > sampleRecords.length,
    records: sampleRecords,
    field_definitions: snapshot.field_definitions,
    watchlist: snapshot.watchlist.map(({ cik, ticker, issuer_name, category, asset_focus, filings_in_window }) => ({
      cik,
      ticker,
      issuer_name,
      category,
      asset_focus,
      filings_in_window,
    })),
    coverage_gaps: snapshot.coverage_gaps,
    manifest_preview: {
      record_count: snapshot.manifest.record_count,
      watchlist_count: snapshot.manifest.watchlist_count,
      jsonl_bytes: snapshot.manifest.jsonl_bytes,
      sha256_jsonl: snapshot.manifest.sha256_jsonl,
      form_families: snapshot.manifest.form_families,
      source: snapshot.manifest.source,
    },
    loader_snippets: buildLoaderSnippets(cleanOrigin),
    disclaimer: snapshot.disclaimer || CRYPTO_FILING_DELTA_DISCLAIMER,
    upgrade: {
      filtered_deltas_endpoint: `${cleanOrigin}/v1/crypto-filing-deltas?since=2026-11-15&limit=20`,
      filtered_deltas_price_usd: "0.05",
      full_pack_endpoint: `${cleanOrigin}/v1/crypto-filing-deltas/packs/latest`,
      full_pack_price_usd: "5.00",
      prepaid_tier: "delta_pack_5",
      redeem_endpoint: `${cleanOrigin}/v1/keys/redeem`,
    },
  };
}

/**
 * Validate query arguments for `GET /v1/crypto-filing-deltas` / MCP `list_crypto_filing_deltas`.
 */
export function validateCryptoFilingDeltaParams(raw = {}) {
  const sinceCheck = validateIsoCalendarDate(raw.since);
  if (!sinceCheck.ok) {
    return { ok: false, status: 400, code: "INVALID_SINCE_DATE", error: sinceCheck.error };
  }

  const cikCheck = normalizeCikFilter(raw.cik);
  if (!cikCheck.ok) {
    return { ok: false, status: 400, code: "INVALID_CIK", error: cikCheck.error };
  }

  let limit = 20;
  if (raw.limit !== undefined && raw.limit !== null && raw.limit !== "") {
    const parsedLimit = Number(raw.limit);
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 50) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_LIMIT",
        error: "Invalid 'limit'. Expected an integer between 1 and 50.",
      };
    }
    limit = parsedLimit;
  }

  let category = null;
  if (raw.category !== undefined && raw.category !== null && String(raw.category).trim() !== "") {
    const cat = String(raw.category).trim().toLowerCase();
    if (!VALID_CATEGORIES.has(cat)) {
      return {
        ok: false,
        status: 400,
        code: "INVALID_CATEGORY",
        error: `Invalid 'category' "${raw.category}". Expected one of: ${[...VALID_CATEGORIES].join(", ")}.`,
      };
    }
    category = cat;
  }

  let forms = null;
  if (raw.form !== undefined && raw.form !== null && String(raw.form).trim() !== "") {
    forms = String(raw.form)
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (forms.length === 0) forms = null;
  }

  const cursorCheck = decodeCursor(raw.cursor);
  if (!cursorCheck.ok) {
    return { ok: false, status: 400, code: "INVALID_CURSOR", error: cursorCheck.error };
  }

  return {
    ok: true,
    params: {
      since: sinceCheck.value,
      limit,
      cik: cikCheck.value,
      forms,
      category,
      offset: cursorCheck.offset,
    },
  };
}

/**
 * Query filtered, deduplicated filing deltas for `GET /v1/crypto-filing-deltas` and MCP `list_crypto_filing_deltas`.
 */
export function queryCryptoFilingDeltas(rawParams = {}, { snapshot = CRYPTO_FILING_DELTAS_SNAPSHOT } = {}) {
  const validated = validateCryptoFilingDeltaParams(rawParams);
  if (!validated.ok) return validated;

  const { since, limit, cik, forms, category, offset } = validated.params;

  // Enforce deduplication invariant by accession_number
  const deduped = [];
  const seenAccessions = new Set();
  for (const r of snapshot.records || []) {
    if (!r?.accession_number || seenAccessions.has(r.accession_number)) continue;
    seenAccessions.add(r.accession_number);
    deduped.push(r);
  }

  const filtered = deduped.filter((r) => {
    if (since && r.filing_date < since) return false;
    if (cik && r.cik !== cik) return false;
    if (category && r.category !== category) return false;
    if (forms && !forms.includes(String(r.form || "").toUpperCase())) return false;
    return true;
  });

  const page = filtered.slice(offset, offset + limit);
  const nextOffset = offset + page.length;
  const hasMore = nextOffset < filtered.length;
  const nextCursor = hasMore ? encodeCursor(nextOffset) : null;

  // Compute active coverage gaps for watchlist issuers in scope
  const matchedCiks = new Set(filtered.map((r) => r.cik));
  const activeWatchlist = (snapshot.watchlist || []).filter((w) => {
    if (cik && w.cik !== cik) return false;
    if (category && w.category !== category) return false;
    return true;
  });
  const coverageGaps = activeWatchlist
    .filter((w) => !matchedCiks.has(w.cik))
    .map((w) => ({
      cik: w.cik,
      ticker: w.ticker,
      issuer_name: w.issuer_name,
      reason: since ? "no_matching_filings_since_date" : "no_matching_filings_for_filters",
      window_start: since || snapshot.window_start,
      window_end: snapshot.window_end,
    }));

  return {
    ok: true,
    data: {
      pack_id: snapshot.pack_id,
      pack_version: snapshot.pack_version,
      as_of: snapshot.as_of,
      window_start: snapshot.window_start,
      window_end: snapshot.window_end,
      filters: {
        since: since || null,
        limit,
        cik: cik || null,
        form: forms ? forms.join(",") : null,
        category: category || null,
        cursor: rawParams.cursor || null,
      },
      count: page.length,
      total_matched: filtered.length,
      has_more: hasMore,
      next_cursor: nextCursor,
      coverage_gaps: coverageGaps,
      disclaimer: snapshot.disclaimer || CRYPTO_FILING_DELTA_DISCLAIMER,
      records: page,
    },
  };
}

/**
 * Build PAID `$5.00` `GET /v1/crypto-filing-deltas/packs/latest` / MCP `get_crypto_filing_delta_pack` payload.
 * Must ONLY be called after verified payment / entitled API key!
 */
export function getCryptoFilingDeltaPack({ baseUrl, snapshot = CRYPTO_FILING_DELTAS_SNAPSHOT } = {}) {
  const cleanOrigin = String(baseUrl || "https://sec-formd-intel.nguyenthanhnam-pye.workers.dev").replace(/\/+$/, "");

  return {
    pack_id: snapshot.pack_id,
    pack_version: snapshot.pack_version,
    schema_version: snapshot.schema_version,
    as_of: snapshot.as_of,
    window_start: snapshot.window_start,
    window_end: snapshot.window_end,
    window_business_days: snapshot.window_business_days,
    manifest: { ...snapshot.manifest },
    watchlist: snapshot.watchlist,
    coverage_gaps: snapshot.coverage_gaps,
    field_definitions: snapshot.field_definitions,
    loader_snippets: buildLoaderSnippets(cleanOrigin),
    disclaimer: snapshot.disclaimer || CRYPTO_FILING_DELTA_DISCLAIMER,
    records: snapshot.records,
    jsonl: snapshot.jsonl,
  };
}
