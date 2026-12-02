/**
 * SEC EDGAR Form D & Crypto-ETF Intelligence Engine.
 * Cloudflare Workers (workerd) and Node 20+ compatible. Zero runtime dependencies.
 */

import {
  parseXml,
  getChild,
  getChildren,
  getNode,
  getText,
  getTexts,
  getBool,
  getNumber,
} from "./xml.js";

export const DEFAULT_SEC_USER_AGENT = "Octopus FormDIntel research@octopusintel.com";
export const EFTS_SEARCH_URL = "https://efts.sec.gov/LATEST/search-index";
export const SEC_ARCHIVES_BASE = "https://www.sec.gov/Archives/edgar/data";
export const SEC_SUBMISSIONS_BASE = "https://data.sec.gov/submissions";

export const XML_CACHE_TTL_SECONDS = 86400; // 24h for immutable accession XMLs
export const FEED_CACHE_TTL_SECONDS = 900; // 15m for EFTS feed queries

/** Form D industry groups that strongly denote operating businesses */
const OPERATING_INDUSTRY_GROUPS = new Set([
  "Agriculture",
  "Airlines and Airports",
  "Biotechnology",
  "Business Services",
  "Coal Mining",
  "Commercial",
  "Computers",
  "Construction",
  "Electric Utilities",
  "Energy Conservation",
  "Environmental Services",
  "Health Care",
  "Hospitals and Physicians",
  "Insurance",
  "Lodging and Conventions",
  "Manufacturing",
  "Oil and Gas",
  "Other Energy",
  "Other Health Care",
  "Other Technology",
  "Other Travel",
  "Pharmaceuticals",
  "Restaurants",
  "Retailing",
  "Telecommunications",
  "Tourism and Travel Services",
  "Travel",
]);

const FUND_INDUSTRY_GROUPS = new Set([
  "Pooled Investment Fund",
  "Investing",
  "REITS and Finance",
]);

const REAL_ESTATE_INDUSTRY_GROUPS = new Set([
  "Residential",
  "Other Real Estate",
  "Real Estate",
]);

const FUND_NAME_PATTERNS = [
  { re: /\b(funds?|master\s+fund|feeder\s+fund|offshore\s+fund|onshore\s+fund)\b/i, reason: "name_matches_fund" },
  { re: /\b(co-?invest(?:ment)?|co-?investors?)\b/i, reason: "name_matches_coinvest" },
  { re: /\b(venture\s+partners|capital\s+partners|investment\s+partners|equity\s+partners|credit\s+partners|growth\s+partners|opportunity\s+partners|real\s+estate\s+partners)\b/i, reason: "name_matches_investment_partners" },
  { re: /\b(private\s+equity|hedge\s+fund|venture\s+capital|opportunity\s+zone\s+fund|qozf)\b/i, reason: "name_matches_fund_strategy" },
  { re: /\b(ventures?|capital|opportunities|partners)\s+(?:[ivx]{1,5}|\d{1,3})(?:\b|,)/i, reason: "name_matches_numbered_fund" },
  { re: /\bfeeder\b/i, reason: "name_matches_feeder" },
  { re: /\breit\b/i, reason: "name_matches_reit" },
  { re: /\b(investment\s+pool|pooled\s+investment|collective\s+investment|hedge)\b/i, reason: "name_matches_pool" },
];

const SPV_HOLDING_NAME_PATTERNS = [
  { re: /\b(spv|special\s+purpose\s+(?:vehicle|entity))\b/i, reason: "name_matches_spv" },
  { re: /\ba\s+series\s+of\b/i, reason: "name_matches_series_of" },
  { re: /,\s*series\s+[a-z0-9._-]+/i, reason: "name_matches_comma_series" },
  { re: /\bseries\s+[a-z0-9._-]+\s+(?:of\b|llc\b|l\.l\.c\.|lp\b|l\.p\.)/i, reason: "name_matches_series_vehicle" },
  { re: /\bseries\s+[a-z0-9._-]+$/i, reason: "name_matches_trailing_series" },
  { re: /\b(holdco|holding\s+co(?:mpany)?)\b/i, reason: "name_matches_holdco" },
  { re: /\bholdings?\s*,?\s*(?:llc|l\.l\.c\.|lp|l\.p\.|ltd\.?)\b/i, reason: "name_matches_holdings_vehicle" },
  { re: /\bholdings\s+(?:[ivx]{1,5}|\d{1,3}|one|two|three)\b/i, reason: "name_matches_numbered_holdings" },
  { re: /\bholdings$/i, reason: "name_matches_trailing_holdings" },
  { re: /\b(statutory\s+trust|business\s+trust|investment\s+trust|real\s+estate\s+trust|unit\s+trust|grantor\s+trust|family\s+trust|dst)\b/i, reason: "name_matches_trust_vehicle" },
  { re: /\btrust(?:\s+[ivx0-9]+)?$/i, reason: "name_matches_trailing_trust" },
  { re: /\b(syndicate|acquisition\s+corp\.?|merger\s+sub|spac|vehicle)\b/i, reason: "name_matches_syndicate_or_spac" },
  { re: /\b(investors?|investments?|capital|partners|ventures|advisors?|advisers?|asset\s+management)\s*,?\s*(?:llc|l\.l\.c\.|lp|l\.p\.|lllp|ltd\.?)\b/i, reason: "name_matches_financial_llc_lp" },
  { re: /\b(properties|realty|apartments|multifamily|self-?storage|minerals?|royalt(?:y|ies)|oil\s+&\s+gas\s+program|drilling\s+program)\s*,?\s*(?:llc|l\.l\.c\.|lp|l\.p\.|ltd\.?)\b/i, reason: "name_matches_asset_vehicle" },
];

const DEFAULT_CRYPTO_ETF_QUERY =
  '"bitcoin etf" OR "ethereum etf" OR "solana etf" OR "xrp etf" OR "crypto etf" OR "digital asset treasury" OR "bitcoin trust" OR "ethereum trust" OR "solana trust"';

/**
 * Normalize a CIK to 10-digit zero-padded string and unpadded integer string.
 * @param {string | number | null | undefined} cik
 */
export function normalizeCik(cik) {
  const digits = String(cik ?? "").replace(/\D/g, "");
  if (!digits) return null;
  const unpadded = digits.replace(/^0+/, "") || "0";
  const padded = unpadded.padStart(10, "0");
  return { padded, unpadded };
}

/**
 * Normalize and validate an SEC accession number (e.g. "0002168001-26-000001").
 * @param {string | null | undefined} raw
 */
export function normalizeAccession(raw) {
  const trimmed = String(raw || "").trim();
  if (/^\d{10}-\d{2}-\d{6}$/.test(trimmed)) return trimmed;
  if (/^\d{18}$/.test(trimmed)) {
    return `${trimmed.slice(0, 10)}-${trimmed.slice(10, 12)}-${trimmed.slice(12)}`;
  }
  return null;
}

/**
 * Build canonical SEC Archives URLs for a filing.
 * @param {string | number} cik
 * @param {string} accessionNumber
 * @param {string} [primaryDoc]
 */
export function buildSecUrls(cik, accessionNumber, primaryDoc = "primary_doc.xml") {
  const norm = normalizeCik(cik);
  const adsh = String(accessionNumber || "").trim();
  const adshNoDashes = adsh.replace(/-/g, "");
  if (!norm || !adshNoDashes) {
    return { secUrl: null, secIndexUrl: null };
  }
  const cleanDoc = String(primaryDoc || "primary_doc.xml").replace(/^\/+/, "");
  const base = `${SEC_ARCHIVES_BASE}/${norm.unpadded}/${adshNoDashes}`;
  return {
    secUrl: `${base}/${cleanDoc}`,
    secIndexUrl: `${base}/${adsh}-index.htm`,
  };
}

function cleanPlaceholder(val) {
  if (val === null || val === undefined) return null;
  const trimmed = String(val).trim();
  if (!trimmed) return null;
  if (/^(none|n\/a|na|-|--|null)$/i.test(trimmed)) return null;
  return trimmed;
}

/**
 * Classify a parsed Form D entity into:
 * `operating_company` | `pooled_investment_fund` | `spv_or_holding`
 * along with transparent `classificationReasons`.
 */
export function classifyEntity(input) {
  const entityName = String(input.entityName || "").trim();
  const industryGroup = String(input.industryGroup || "").trim();
  const investmentFundType = cleanPlaceholder(input.investmentFundType);
  const entityType = String(input.entityType || "").trim();
  const exemptions = Array.isArray(input.federalExemptions) ? input.federalExemptions : [];

  const fundReasons = [];
  const spvReasons = [];

  if (industryGroup === "Pooled Investment Fund") {
    fundReasons.push("industry_group:Pooled Investment Fund");
  } else if (FUND_INDUSTRY_GROUPS.has(industryGroup)) {
    fundReasons.push(`industry_group:${industryGroup}`);
  }

  if (investmentFundType) {
    fundReasons.push(`investment_fund_type:${investmentFundType}`);
  }

  if (input.isPooledInvestmentFundSecurity === true) {
    fundReasons.push("security_type:isPooledInvestmentFundType");
  }

  const has3cExemption = exemptions.some((item) => /^3c(\b|\.)/i.test(String(item).trim()));
  if (has3cExemption) {
    const matched = exemptions.filter((item) => /^3c(\b|\.)/i.test(String(item).trim()));
    fundReasons.push(`federal_exemption:${matched.join(",")}`);
  }

  for (const { re, reason } of FUND_NAME_PATTERNS) {
    if (re.test(entityName)) {
      fundReasons.push(reason);
    }
  }

  for (const { re, reason } of SPV_HOLDING_NAME_PATTERNS) {
    if (re.test(entityName)) {
      spvReasons.push(reason);
    }
  }

  const isLP =
    /^limited\s+partnership$/i.test(entityType) ||
    /,?\s*L\.?P\.?$/i.test(entityName);
  const isOperatingIndustry = OPERATING_INDUSTRY_GROUPS.has(industryGroup);
  const isRealEstateIndustry = REAL_ESTATE_INDUSTRY_GROUPS.has(industryGroup);

  if (isLP) {
    if (!isOperatingIndustry || isRealEstateIndustry) {
      spvReasons.push("entity_type:Limited Partnership_non_operating");
    } else if (/\b(partners|capital|ventures|investments?|holdings?|properties|realty|fund)\b/i.test(entityName)) {
      spvReasons.push("entity_type:Limited Partnership_financial_name");
    }
  }

  if (isRealEstateIndustry && /\b(llc|l\.l\.c\.|lp|l\.p\.|partners|holdings?|properties|realty|ventures|capital|fund|trust|tower|plaza|apartments|villas|estates|suites|hotel|resort|park|commons|village|center|centre)\b/i.test(entityName)) {
    spvReasons.push(`real_estate_vehicle:${industryGroup}`);
  }

  if (!isOperatingIndustry && /\bholdings\b/i.test(entityName)) {
    spvReasons.push("name_matches_holdings_non_operating");
  }

  const hasAuthoritativeFundXml =
    industryGroup === "Pooled Investment Fund" ||
    Boolean(investmentFundType) ||
    input.isPooledInvestmentFundSecurity === true ||
    has3cExemption;

  const hasExplicitSpvName = spvReasons.some(
    (r) =>
      r === "name_matches_spv" ||
      r === "name_matches_series_of" ||
      r === "name_matches_comma_series" ||
      r === "name_matches_series_vehicle" ||
      r === "name_matches_trailing_series" ||
      r === "name_matches_syndicate_or_spac"
  );

  if (hasAuthoritativeFundXml) {
    if (hasExplicitSpvName && !/fund/i.test(entityName)) {
      return {
        entityClassification: "spv_or_holding",
        classificationReasons: [...new Set([...spvReasons, ...fundReasons])],
      };
    }
    return {
      entityClassification: "pooled_investment_fund",
      classificationReasons: [...new Set([...fundReasons, ...spvReasons])],
    };
  }

  if (fundReasons.length > 0) {
    return {
      entityClassification: "pooled_investment_fund",
      classificationReasons: [...new Set([...fundReasons, ...spvReasons])],
    };
  }

  if (spvReasons.length > 0) {
    return {
      entityClassification: "spv_or_holding",
      classificationReasons: [...new Set(spvReasons)],
    };
  }

  const operatingReasons = [];
  if (industryGroup) operatingReasons.push(`industry_group:${industryGroup}`);
  if (entityType) operatingReasons.push(`entity_type:${entityType}`);
  operatingReasons.push("no_fund_or_spv_signals");

  return {
    entityClassification: "operating_company",
    classificationReasons: operatingReasons,
  };
}

/**
 * Parse a SEC EDGAR Form D `primary_doc.xml` string into a normalized structured record.
 */
export function parseFormDXml(xmlText, meta = {}) {
  const root = parseXml(xmlText);
  if (root.tag !== "edgarSubmission") {
    throw new Error(`Unexpected root element <${root.tag}>, expected <edgarSubmission>`);
  }

  const submissionType = getText(root, ["submissionType"]) || "D";
  const schemaVersion = getText(root, ["schemaVersion"]);

  const primaryIssuer = getChild(root, "primaryIssuer");
  if (!primaryIssuer) {
    throw new Error("Missing <primaryIssuer> element in Form D XML");
  }

  const rawCik = getText(primaryIssuer, ["cik"]);
  const normCik = normalizeCik(rawCik);
  const entityName = getText(primaryIssuer, ["entityName"]);
  if (!entityName) {
    throw new Error("Missing <entityName> in <primaryIssuer>");
  }

  const issuerAddress = getChild(primaryIssuer, "issuerAddress");
  const city = getText(issuerAddress, ["city"]);
  const state = getText(issuerAddress, ["stateOrCountry"]);
  const stateDescription = getText(issuerAddress, ["stateOrCountryDescription"]);
  const zip = getText(issuerAddress, ["zipCode"]);

  const jurisdiction = getText(primaryIssuer, ["jurisdictionOfInc"]);
  const stateOfIncorporation = cleanPlaceholder(meta.incStateFromIndex) || jurisdiction;

  const rawEntityType = getText(primaryIssuer, ["entityType"]);
  const entityTypeOtherDesc = getText(primaryIssuer, ["entityTypeOtherDesc"]);
  const entityType =
    rawEntityType === "Other" && entityTypeOtherDesc
      ? `Other (${entityTypeOtherDesc})`
      : rawEntityType;

  const yearOfIncorporation = getNumber(primaryIssuer, ["yearOfInc", "value"]);

  const issuerList = getChild(root, "issuerList");
  const relatedIssuersCount = issuerList ? getChildren(issuerList, "issuer").length : 0;

  const relatedPersonsList = getChild(root, "relatedPersonsList");
  const relatedPersons = relatedPersonsList
    ? getChildren(relatedPersonsList, "relatedPersonInfo").map((personNode) => {
        const nameNode = getChild(personNode, "relatedPersonName");
        const firstName = cleanPlaceholder(getText(nameNode, ["firstName"]));
        const middleName = cleanPlaceholder(getText(nameNode, ["middleName"]));
        const lastName = cleanPlaceholder(getText(nameNode, ["lastName"]));
        const name = [firstName, middleName, lastName].filter(Boolean).join(" ") || null;

        const addrNode = getChild(personNode, "relatedPersonAddress");
        const pCity = getText(addrNode, ["city"]);
        const pState = getText(addrNode, ["stateOrCountry"]);

        const roles = getTexts(personNode, ["relatedPersonRelationshipList"], "relationship");
        const clarification = cleanPlaceholder(getText(personNode, ["relationshipClarification"]));

        return {
          name,
          roles,
          city: pCity,
          state: pState,
          ...(clarification ? { clarification } : {}),
        };
      })
    : [];

  const offeringData = getChild(root, "offeringData");
  const industryGroupNode = getChild(offeringData, "industryGroup");
  const industryGroup = getText(industryGroupNode, ["industryGroupType"]);
  const investmentFundType = getText(industryGroupNode, ["investmentFundInfo", "investmentFundType"]);
  const is40Act = getBool(industryGroupNode, ["investmentFundInfo", "is40Act"]);

  const revenueRange =
    getText(offeringData, ["issuerSize", "revenueRange"]) ||
    getText(offeringData, ["issuerSize", "aggregateNetAssetValueRange"]);

  const federalExemptions = getTexts(offeringData, ["federalExemptionsExclusions"], "item");

  const newOrAmendment = getNode(offeringData, ["typeOfFiling", "newOrAmendment"]);
  const isAmendmentXml = getBool(newOrAmendment, ["isAmendment"]);
  const isAmendment =
    isAmendmentXml !== null ? isAmendmentXml : submissionType.toUpperCase() === "D/A";
  const previousAccessionNumber = cleanPlaceholder(
    getText(newOrAmendment, ["previousAccessionNumber"])
  );

  const dateOfFirstSaleNode = getNode(offeringData, ["typeOfFiling", "dateOfFirstSale"]);
  const dateOfFirstSale = getText(dateOfFirstSaleNode, ["value"]);
  const saleYetToOccur = getBool(dateOfFirstSaleNode, ["yetToOccur"]) === true;

  const secTypesNode = getChild(offeringData, "typesOfSecuritiesOffered");
  const securitiesOffered = [];
  const secFlagMap = [
    ["isEquityType", "equity"],
    ["isDebtType", "debt"],
    ["isOptionToAcquireType", "option_or_warrant"],
    ["isSecurityToBeAcquiredType", "security_to_be_acquired"],
    ["isPooledInvestmentFundType", "pooled_investment_fund"],
    ["isTenantInCommonType", "tenant_in_common"],
    ["isMineralPropertyType", "mineral_property"],
    ["isOtherType", "other"],
  ];
  let isPooledInvestmentFundSecurity = false;
  for (const [tag, label] of secFlagMap) {
    if (getBool(secTypesNode, [tag]) === true) {
      securitiesOffered.push(label);
      if (tag === "isPooledInvestmentFundType") {
        isPooledInvestmentFundSecurity = true;
      }
    }
  }

  const salesNode = getChild(offeringData, "offeringSalesAmounts");
  const rawTotalOffering = getText(salesNode, ["totalOfferingAmount"]);
  const totalOfferingAmountIndefinite = Boolean(
    rawTotalOffering && /^indefinite$/i.test(rawTotalOffering)
  );
  const totalOfferingAmount = getNumber(salesNode, ["totalOfferingAmount"]);

  const totalAmountSold = getNumber(salesNode, ["totalAmountSold"]);

  const rawTotalRemaining = getText(salesNode, ["totalRemaining"]);
  const totalRemainingIndefinite = Boolean(
    rawTotalRemaining && /^indefinite$/i.test(rawTotalRemaining)
  );
  const totalRemaining = getNumber(salesNode, ["totalRemaining"]);

  const investorsNode = getChild(offeringData, "investors");
  const totalInvestors = getNumber(investorsNode, ["totalNumberAlreadyInvested"]);
  const hasNonAccreditedInvestors = getBool(investorsNode, ["hasNonAccreditedInvestors"]);
  const minimumInvestment = getNumber(offeringData, ["minimumInvestmentAccepted"]);

  const sigDate = getText(offeringData, ["signatureBlock", "signature", "signatureDate"]);
  const filingDate = cleanPlaceholder(meta.filingDate) || sigDate;

  const accessionNumber = cleanPlaceholder(meta.accessionNumber);
  const derivedUrls =
    normCik && accessionNumber ? buildSecUrls(normCik.padded, accessionNumber) : { secUrl: null, secIndexUrl: null };
  const secUrl = meta.secUrl || derivedUrls.secUrl;
  const secIndexUrl = meta.secIndexUrl || derivedUrls.secIndexUrl;

  const { entityClassification, classificationReasons } = classifyEntity({
    entityName,
    industryGroup,
    investmentFundType,
    isPooledInvestmentFundSecurity,
    federalExemptions,
    entityType,
    is40Act,
  });

  return {
    accessionNumber,
    cik: normCik ? normCik.padded : rawCik,
    entityName,
    filingDate,
    formType: submissionType,
    schemaVersion,
    isAmendment,
    previousAccessionNumber,
    industryGroup,
    investmentFundType,
    entityType,
    yearOfIncorporation,
    stateOfIncorporation,
    jurisdiction,
    city,
    state,
    stateDescription,
    zip,
    revenueRange,
    totalOfferingAmount,
    totalOfferingAmountIndefinite,
    totalAmountSold,
    totalRemaining,
    totalRemainingIndefinite,
    totalInvestors,
    hasNonAccreditedInvestors,
    minimumInvestment,
    dateOfFirstSale,
    saleYetToOccur,
    federalExemptions,
    securitiesOffered,
    relatedPersons,
    relatedIssuersCount,
    secUrl,
    secIndexUrl,
    entityClassification,
    classificationReasons,
  };
}

/**
 * Compute raise deltas across a company's Form D / D/A history.
 */
export function computeCompanyRaiseDeltas(filings) {
  const chronological = [...filings].sort((a, b) => {
    const dateA = a.filingDate || "";
    const dateB = b.filingDate || "";
    if (dateA !== dateB) return dateA.localeCompare(dateB);
    return (a.accessionNumber || "").localeCompare(b.accessionNumber || "");
  });

  const byAccession = new Map();
  let previousOverall = null;

  const enriched = chronological.map((filing) => {
    let baseline = null;
    let baselineRelation = "initial_filing";

    if (filing.previousAccessionNumber && byAccession.has(filing.previousAccessionNumber)) {
      baseline = byAccession.get(filing.previousAccessionNumber);
      baselineRelation = "amendment_of_previous_accession";
    } else if (filing.isAmendment && previousOverall) {
      baseline = previousOverall;
      baselineRelation = "amendment_of_prior_filing";
    } else if (previousOverall) {
      baseline = previousOverall;
      baselineRelation = "subsequent_offering";
    }

    const deltaAmountSold =
      baseline && filing.totalAmountSold !== null && baseline.totalAmountSold !== null
        ? filing.totalAmountSold - baseline.totalAmountSold
        : null;

    const deltaTotalOfferingAmount =
      baseline && filing.totalOfferingAmount !== null && baseline.totalOfferingAmount !== null
        ? filing.totalOfferingAmount - baseline.totalOfferingAmount
        : null;

    const deltaInvestors =
      baseline && filing.totalInvestors !== null && baseline.totalInvestors !== null
        ? filing.totalInvestors - baseline.totalInvestors
        : null;

    const record = {
      ...filing,
      raiseDelta: {
        comparedToAccession: baseline ? baseline.accessionNumber : null,
        relation: baselineRelation,
        deltaAmountSold,
        deltaTotalOfferingAmount,
        deltaInvestors,
      },
    };

    if (filing.accessionNumber) {
      byAccession.set(filing.accessionNumber, filing);
    }
    previousOverall = filing;
    return record;
  });

  const newestFirst = [...enriched].reverse();
  const latest = newestFirst[0] || null;
  const amountsSold = chronological
    .map((f) => f.totalAmountSold)
    .filter((v) => typeof v === "number" && Number.isFinite(v));

  return {
    latestEntityName: latest ? latest.entityName : null,
    latestClassification: latest ? latest.entityClassification : null,
    latestIndustryGroup: latest ? latest.industryGroup : null,
    totalFormDFilings: enriched.length,
    initialFilingsCount: enriched.filter((f) => !f.isAmendment).length,
    amendmentsCount: enriched.filter((f) => f.isAmendment).length,
    latestAmountSold: latest ? latest.totalAmountSold : null,
    maxAmountSoldReported: amountsSold.length > 0 ? Math.max(...amountsSold) : null,
    filings: newestFirst,
  };
}

/**
 * Classify a crypto ETF / digital-asset treasury EFTS hit into normalized asset focus & category.
 * @param {{ displayName: string | null, form: string, fileType: string | null, fileDescription: string | null }} info
 */
export function classifyCryptoEtfHit(info) {
  const name = String(info.displayName || "");
  const form = String(info.form || "").toUpperCase();
  const fileType = String(info.fileType || "").toUpperCase();
  const desc = String(info.fileDescription || "");
  const combined = `${name} ${desc}`.toLowerCase();

  let assetFocus = "DIGITAL_ASSET";
  const matchedAssets = [];
  if (/\b(bitcoin|btc)\b/i.test(combined)) matchedAssets.push("BTC");
  if (/\b(ethereum|ether|eth)\b/i.test(combined)) matchedAssets.push("ETH");
  if (/\b(solana|sol)\b/i.test(combined)) matchedAssets.push("SOL");
  if (/\b(xrp|ripple)\b/i.test(combined)) matchedAssets.push("XRP");
  if (/\b(dogecoin|doge|avalanche|avax|litecoin|ltc|cardano|ada|sui|near|zcash|zec|hedera|hbar|chainlink|link|polkadot|dot)\b/i.test(combined)) {
    matchedAssets.push("ALTCOIN");
  }

  if (matchedAssets.length > 1 || /\b(crypto\s+index|multi-?coin|market\s+cap\s+etf|crypto\s+etf|digital\s+asset\s+fund)\b/i.test(combined)) {
    assetFocus = "MULTI_CRYPTO";
  } else if (matchedAssets.length === 1) {
    assetFocus = matchedAssets[0];
  } else if (/\b(treasury|reserve|microstrategy|strategy|metaplanet|semicon|holdings)\b/i.test(combined) || form === "8-K") {
    assetFocus = "DIGITAL_ASSET_TREASURY";
  }

  let category = "other";
  if (form.startsWith("19B-4")) {
    category = "exchange_rule_19b4";
  } else if (form === "S-1/A" || form === "N-1A/A" || fileType.includes("/A")) {
    category = "etf_amendment";
  } else if (form === "S-1" || form === "N-1A") {
    category = "spot_or_futures_etf";
  } else if (form.startsWith("424B")) {
    category = "prospectus_supplement";
  } else if (form === "8-K" || form === "8-K/A") {
    category = "treasury_or_corporate_8k";
  }

  // Extract ticker like "(EZPZ)" or "(IBIT)" from display_names like "Franklin Crypto Trust  (EZPZ)  (CIK 0002033807)"
  const cleanedName = name.replace(/\s*\(CIK\s*\d+\)\s*/gi, "").trim();
  const tickerMatch = /\(([A-Z]{2,6}(?:,\s*[A-Z]{2,6})*)\)\s*$/.exec(cleanedName);
  const ticker = tickerMatch ? tickerMatch[1] : null;
  const entityName = tickerMatch
    ? cleanedName.slice(0, tickerMatch.index).trim()
    : cleanedName || null;

  return {
    entityName,
    ticker,
    assetFocus,
    category,
  };
}

/**
 * Parse and deduplicate SEC EFTS crypto ETF & digital asset treasury hits.
 * Prefers primary prospectus/filing documents over exhibit files (`EX-*`) for the same accession number.
 * @param {any} eftsJson
 * @param {{ asset?: string | null, limit?: number }} [options]
 */
export function normalizeCryptoEtfHits(eftsJson, options = {}) {
  const hits = Array.isArray(eftsJson?.hits?.hits) ? eftsJson.hits.hits : [];
  const byAccession = new Map();

  for (const hit of hits) {
    const src = hit?._source || {};
    const adsh = src.adsh || (typeof hit._id === "string" ? hit._id.split(":")[0] : null);
    const primaryDoc =
      typeof hit._id === "string" && hit._id.includes(":")
        ? hit._id.split(":")[1]
        : "primary_doc.htm";
    const cik = Array.isArray(src.ciks) && src.ciks.length > 0 ? src.ciks[0] : null;
    if (!adsh || !cik) continue;

    const fileType = src.file_type || src.form || null;
    const isExhibit = /^EX-/i.test(String(fileType || ""));
    const existing = byAccession.get(adsh);

    // Replace existing if new one is primary doc and existing was an exhibit
    if (existing && (!existing._isExhibit || isExhibit)) {
      continue;
    }

    const normCik = normalizeCik(cik);
    const urls = buildSecUrls(cik, adsh, primaryDoc);
    const displayName = Array.isArray(src.display_names) ? src.display_names[0] || null : null;
    const classified = classifyCryptoEtfHit({
      displayName,
      form: src.form || "",
      fileType,
      fileDescription: src.file_description || null,
    });

    const record = {
      accessionNumber: adsh,
      cik: normCik ? normCik.padded : cik,
      entityName: classified.entityName || displayName,
      ticker: classified.ticker,
      form: src.form || null,
      filingDate: src.file_date || null,
      fileType,
      fileDescription: src.file_description || null,
      assetFocus: classified.assetFocus,
      category: classified.category,
      bizLocation: Array.isArray(src.biz_locations) ? src.biz_locations[0] || null : null,
      stateOfIncorporation: Array.isArray(src.inc_states) ? src.inc_states[0] || null : null,
      secUrl: urls.secUrl,
      secIndexUrl: urls.secIndexUrl,
      _isExhibit: isExhibit,
    };

    byAccession.set(adsh, record);
  }

  let items = [...byAccession.values()].map(({ _isExhibit, ...rest }) => rest);

  if (options.asset) {
    const targetAsset = String(options.asset).trim().toUpperCase();
    items = items.filter((item) => item.assetFocus === targetAsset);
  }

  items.sort((a, b) => {
    const da = a.filingDate || "";
    const db = b.filingDate || "";
    if (db !== da) return db.localeCompare(da);
    return (b.accessionNumber || "").localeCompare(a.accessionNumber || "");
  });

  const limit = Math.max(1, Math.min(Number(options.limit) || 15, 50));
  return items.slice(0, limit);
}

/**
 * Format CSV cell per RFC 4180.
 * @param {any} value
 */
function csvEscape(value) {
  if (value === null || value === undefined) return "";
  const str = typeof value === "string" ? value : Array.isArray(value) ? value.join("; ") : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Convert Form D filing records to CSV.
 * @param {Array<Record<string, any>>} filings
 */
export function filingsToCsv(filings) {
  const columns = [
    "accessionNumber",
    "cik",
    "entityName",
    "filingDate",
    "formType",
    "isAmendment",
    "entityClassification",
    "industryGroup",
    "entityType",
    "stateOfIncorporation",
    "city",
    "state",
    "totalOfferingAmount",
    "totalAmountSold",
    "totalRemaining",
    "totalInvestors",
    "minimumInvestment",
    "revenueRange",
    "federalExemptions",
    "leadRelatedPerson",
    "secUrl",
  ];
  const header = columns.join(",");
  const rows = filings.map((f) => {
    const leadPerson = Array.isArray(f.relatedPersons) && f.relatedPersons[0]?.name ? f.relatedPersons[0].name : "";
    const vals = {
      ...f,
      leadRelatedPerson: leadPerson,
    };
    return columns.map((col) => csvEscape(vals[col])).join(",");
  });
  return [header, ...rows].join("\n");
}

/**
 * Convert records to JSONL (one JSON object per line).
 * @param {Array<Record<string, any>>} records
 */
export function recordsToJsonl(records) {
  return records.map((r) => JSON.stringify(r)).join("\n");
}

/**
 * Convert crypto ETF records to CSV.
 * @param {Array<Record<string, any>>} filings
 */
export function cryptoEtfToCsv(filings) {
  const columns = [
    "accessionNumber",
    "cik",
    "entityName",
    "ticker",
    "form",
    "filingDate",
    "assetFocus",
    "category",
    "fileType",
    "fileDescription",
    "bizLocation",
    "stateOfIncorporation",
    "secUrl",
  ];
  const header = columns.join(",");
  const rows = filings.map((f) => columns.map((col) => csvEscape(f[col])).join(","));
  return [header, ...rows].join("\n");
}

/**
 * Polite, rate-paced SEC EDGAR client with retry + KV/in-memory caching.
 */
export class SecClient {
  /**
   * @param {{\n   *   userAgent?: string,
   *   minIntervalMs?: number,
   *   fetchImpl?: typeof fetch,
   *   cacheKv?: { get: (k: string) => Promise<string | null>, put: (k: string, v: string, opts?: any) => Promise<void> } | null,
   *   maxRetries?: number,
   * }} [options]
   */
  constructor(options = {}) {
    this.userAgent = options.userAgent || DEFAULT_SEC_USER_AGENT;
    this.minIntervalMs =
      Number.isFinite(Number(options.minIntervalMs)) && Number(options.minIntervalMs) >= 0
        ? Number(options.minIntervalMs)
        : 260;
    this.fetchImpl = options.fetchImpl || globalThis.fetch.bind(globalThis);
    this.cacheKv = options.cacheKv || null;
    this.maxRetries = options.maxRetries ?? 2;
    this._memoryCache = new Map();
    this._nextSlotTs = 0;
  }

  async _pace() {
    if (this.minIntervalMs <= 0) return;
    const now = Date.now();
    const waitMs = Math.max(0, this._nextSlotTs - now);
    this._nextSlotTs = Math.max(now, this._nextSlotTs) + this.minIntervalMs;
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  async _getCachedJson(key) {
    const mem = this._memoryCache.get(key);
    if (mem && typeof mem === "object" && mem._expiresAt > Date.now()) {
      return mem.value;
    }
    if (this.cacheKv) {
      try {
        const raw = await this.cacheKv.get(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          this._setMemoryCache(key, { value: parsed, _expiresAt: Date.now() + 60_000 });
          return parsed;
        }
      } catch {
        // Non-fatal
      }
    }
    return null;
  }

  async _putCachedJson(key, value, ttlSeconds = FEED_CACHE_TTL_SECONDS) {
    this._setMemoryCache(key, { value, _expiresAt: Date.now() + ttlSeconds * 1000 });
    if (this.cacheKv) {
      try {
        await this.cacheKv.put(key, JSON.stringify(value), { expirationTtl: ttlSeconds });
      } catch {
        // Non-fatal
      }
    }
  }

  _setMemoryCache(key, val) {
    if (this._memoryCache.size > 250) {
      const firstKey = this._memoryCache.keys().next().value;
      this._memoryCache.delete(firstKey);
    }
    this._memoryCache.set(key, val);
  }

  async _fetchSec(url, accept = "application/json") {
    let attempt = 0;
    while (true) {
      await this._pace();
      const res = await this.fetchImpl(url, {
        headers: {
          "User-Agent": this.userAgent,
          Accept: accept,
          "Accept-Encoding": "gzip, deflate",
        },
      });

      if (res.ok) {
        return res;
      }

      if ((res.status === 429 || res.status === 503) && attempt < this.maxRetries) {
        attempt++;
        const retryAfter = Number(res.headers.get("retry-after"));
        const backoffMs =
          Number.isFinite(retryAfter) && retryAfter > 0
            ? Math.min(retryAfter * 1000, 3000)
            : 400 * attempt;
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
        continue;
      }

      const bodyPreview = (await res.text().catch(() => "")).slice(0, 240);
      const err = new Error(`SEC EDGAR HTTP ${res.status} for ${url}: ${bodyPreview}`);
      err.status = res.status;
      err.url = url;
      throw err;
    }
  }

  async fetchFormDXml(url, cacheKey) {
    if (cacheKey && this._memoryCache.has(cacheKey)) {
      const cached = this._memoryCache.get(cacheKey);
      if (typeof cached === "string") return cached;
    }
    if (cacheKey && this.cacheKv) {
      try {
        const cached = await this.cacheKv.get(cacheKey);
        if (cached) {
          this._setMemoryCache(cacheKey, cached);
          return cached;
        }
      } catch {
        // Non-fatal
      }
    }

    const res = await this._fetchSec(url, "application/xml, text/xml, */*");
    const xmlText = await res.text();

    if (cacheKey) {
      this._setMemoryCache(cacheKey, xmlText);
      if (this.cacheKv) {
        try {
          await this.cacheKv.put(cacheKey, xmlText, { expirationTtl: XML_CACHE_TTL_SECONDS });
        } catch {
          // Non-fatal
        }
      }
    }
    return xmlText;
  }

  /**
   * Query SEC EDGAR EFTS search-index for Form D / D/A filings.
   * Note: EFTS `forms=D` returns both initial `D` and amendment `D/A` filings.
   */
  async searchIndex(params = {}) {
    const qs = new URLSearchParams();
    qs.set("forms", params.formType === "D/A" ? "D/A" : "D");

    if (params.startDate || params.endDate) {
      qs.set("dateRange", "custom");
      if (params.startDate) qs.set("startdt", params.startDate);
      if (params.endDate) qs.set("enddt", params.endDate);
    }

    if (params.q && String(params.q).trim()) {
      qs.set("q", String(params.q).trim());
    }

    if (Number.isInteger(params.from) && params.from > 0) {
      qs.set("from", String(params.from));
    }

    const url = `${EFTS_SEARCH_URL}?${qs.toString()}`;
    const cacheKey = `sec:efts:d:${qs.toString()}`;
    const cached = await this._getCachedJson(cacheKey);
    if (cached) return cached;

    const res = await this._fetchSec(url, "application/json");
    const data = await res.json();

    const hits = Array.isArray(data?.hits?.hits) ? data.hits.hits : [];
    const total = data?.hits?.total?.value ?? hits.length;

    const normalizedHits = hits
      .map((hit) => {
        const src = hit?._source || {};
        const adsh = src.adsh || (typeof hit._id === "string" ? hit._id.split(":")[0] : null);
        const primaryDoc =
          typeof hit._id === "string" && hit._id.includes(":")
            ? hit._id.split(":")[1]
            : "primary_doc.xml";
        const cik = Array.isArray(src.ciks) && src.ciks.length > 0 ? src.ciks[0] : null;
        const form = src.form || src.file_type || "D";
        const urls = cik && adsh ? buildSecUrls(cik, adsh, primaryDoc) : { secUrl: null, secIndexUrl: null };
        return {
          accessionNumber: adsh,
          cik: normalizeCik(cik)?.padded || cik,
          form,
          filingDate: src.file_date || null,
          displayName: Array.isArray(src.display_names) ? src.display_names[0] || null : null,
          bizStates: Array.isArray(src.biz_states) ? src.biz_states : [],
          incStates: Array.isArray(src.inc_states) ? src.inc_states : [],
          items: Array.isArray(src.items) ? src.items : [],
          primaryDoc,
          secUrl: urls.secUrl,
          secIndexUrl: urls.secIndexUrl,
        };
      })
      .filter((h) => h.accessionNumber && h.cik && h.secUrl);

    const out = { total, url, hits: normalizedHits };
    await this._putCachedJson(cacheKey, out, FEED_CACHE_TTL_SECONDS);
    return out;
  }

  /**
   * Search, fetch, parse, classify, and filter live Form D filings.
   */
  async searchFormDFilings(options = {}) {
    const excludeFunds = options.excludeFunds !== false;
    const includeSpvs = options.includeSpvs === true;
    const limit = Math.max(1, Math.min(Number(options.limit) || 10, 25));
    const maxCandidates = Math.max(
      limit,
      Math.min(Number(options.maxCandidates) || Math.min(limit * 3 + 6, 30), 60)
    );
    const stateFilter = options.state ? String(options.state).trim().toUpperCase() : null;
    const industryFilter = options.industry ? String(options.industry).trim().toLowerCase() : null;
    const minAmountSold =
      options.minAmountSold !== undefined && options.minAmountSold !== null && options.minAmountSold !== ""
        ? Number(options.minAmountSold)
        : null;
    const maxAmountSold =
      options.maxAmountSold !== undefined && options.maxAmountSold !== null && options.maxAmountSold !== ""
        ? Number(options.maxAmountSold)
        : null;
    const formType = options.formType === "D" || options.formType === "D/A" ? options.formType : "all";

    const feedCacheKey = `sec:feed:formd:${JSON.stringify({
      s: options.startDate || null,
      e: options.endDate || null,
      q: options.q || null,
      st: stateFilter,
      ind: industryFilter,
      min: minAmountSold,
      max: maxAmountSold,
      exF: excludeFunds,
      inS: includeSpvs,
      ft: formType,
      l: limit,
      mc: maxCandidates,
    })}`;
    const cachedFeed = await this._getCachedJson(feedCacheKey);
    if (cachedFeed) {
      return {
        ...cachedFeed,
        meta: { ...cachedFeed.meta, cached: true },
      };
    }

    const indexResult = await this.searchIndex({
      startDate: options.startDate,
      endDate: options.endDate,
      q: options.q,
      formType,
    });

    let candidates = indexResult.hits;
    if (formType === "D") {
      candidates = candidates.filter((h) => h.form === "D");
    } else if (formType === "D/A") {
      candidates = candidates.filter((h) => h.form === "D/A");
    }
    if (stateFilter) {
      candidates = candidates.filter(
        (h) =>
          h.bizStates.some((s) => String(s).toUpperCase() === stateFilter) ||
          h.incStates.some((s) => String(s).toUpperCase() === stateFilter)
      );
    }

    const results = [];
    const errors = [];
    let candidatesScanned = 0;
    let filteredFundsCount = 0;
    let filteredSpvsCount = 0;
    let filteredOtherCriteriaCount = 0;

    for (const hit of candidates) {
      if (results.length >= limit || candidatesScanned >= maxCandidates) {
        break;
      }
      candidatesScanned++;

      try {
        const xmlText = await this.fetchFormDXml(hit.secUrl, `formd:xml:${hit.accessionNumber}`);
        const parsed = parseFormDXml(xmlText, {
          accessionNumber: hit.accessionNumber,
          filingDate: hit.filingDate,
          secUrl: hit.secUrl,
          secIndexUrl: hit.secIndexUrl,
          incStateFromIndex: hit.incStates[0] || null,
        });

        if (excludeFunds) {
          if (parsed.entityClassification === "pooled_investment_fund") {
            filteredFundsCount++;
            continue;
          }
          if (!includeSpvs && parsed.entityClassification === "spv_or_holding") {
            filteredSpvsCount++;
            continue;
          }
        }

        if (stateFilter) {
          const st = (parsed.state || "").toUpperCase();
          const inc = (parsed.stateOfIncorporation || "").toUpperCase();
          if (st !== stateFilter && inc !== stateFilter) {
            filteredOtherCriteriaCount++;
            continue;
          }
        }

        if (industryFilter) {
          const ig = (parsed.industryGroup || "").toLowerCase();
          if (!ig.includes(industryFilter)) {
            filteredOtherCriteriaCount++;
            continue;
          }
        }

        if (minAmountSold !== null && Number.isFinite(minAmountSold)) {
          if (parsed.totalAmountSold === null || parsed.totalAmountSold < minAmountSold) {
            filteredOtherCriteriaCount++;
            continue;
          }
        }

        if (maxAmountSold !== null && Number.isFinite(maxAmountSold)) {
          if (parsed.totalAmountSold === null || parsed.totalAmountSold > maxAmountSold) {
            filteredOtherCriteriaCount++;
            continue;
          }
        }

        results.push(parsed);
      } catch (err) {
        errors.push({
          accessionNumber: hit.accessionNumber,
          secUrl: hit.secUrl,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const out = {
      filings: results,
      meta: {
        returnedCount: results.length,
        limit,
        indexTotalHits: indexResult.total,
        candidatesScanned,
        filteredFundsCount,
        filteredSpvsCount,
        filteredOtherCriteriaCount,
        parseErrorCount: errors.length,
        excludeFunds,
        includeSpvs,
        cached: false,
      },
      ...(errors.length > 0 ? { parseErrors: errors.slice(0, 5) } : {}),
    };
    await this._putCachedJson(feedCacheKey, out, FEED_CACHE_TTL_SECONDS);
    return out;
  }

  /**
   * Fetch and parse a single Form D / D/A filing by accession number.
   * @param {string} rawAccession
   */
  async getFormDByAccession(rawAccession) {
    const accession = normalizeAccession(rawAccession);
    if (!accession) {
      const err = new Error("Invalid accession number. Expected format NNNNNNNNNN-NN-NNNNNN.");
      err.status = 400;
      throw err;
    }

    const cacheKey = `sec:accession:${accession}`;
    const cached = await this._getCachedJson(cacheKey);
    if (cached) return { ...cached, cached: true };

    const indexRes = await this.searchIndex({ q: `"${accession}"`, formType: "all" });
    const match = indexRes.hits.find((h) => h.accessionNumber === accession) || indexRes.hits[0];

    // Fallback: SEC accession prefix is the filer's CIK if EFTS didn't match (rare)
    const fallbackCik = accession.split("-")[0];
    const targetUrl = match?.secUrl || buildSecUrls(fallbackCik, accession, "primary_doc.xml").secUrl;
    const secIndexUrl = match?.secIndexUrl || buildSecUrls(fallbackCik, accession, "primary_doc.xml").secIndexUrl;

    if (!targetUrl) {
      const err = new Error(`Form D filing ${accession} not found on SEC EDGAR.`);
      err.status = 404;
      throw err;
    }

    const xmlText = await this.fetchFormDXml(targetUrl, `formd:xml:${accession}`);
    const parsed = parseFormDXml(xmlText, {
      accessionNumber: accession,
      filingDate: match?.filingDate || null,
      secUrl: targetUrl,
      secIndexUrl,
      incStateFromIndex: match?.incStates?.[0] || null,
    });

    await this._putCachedJson(cacheKey, parsed, XML_CACHE_TTL_SECONDS);
    return { ...parsed, cached: false };
  }

  /**
   * Fetch and normalize all recent Form D / D/A filings for a specific CIK.
   */
  async getCompanyFormDHistory(rawCik, options = {}) {
    const norm = normalizeCik(rawCik);
    if (!norm) {
      const err = new Error("Invalid CIK: must contain digits");
      err.status = 400;
      throw err;
    }

    const limit = Math.max(1, Math.min(Number(options.limit) || 15, 30));
    const url = `${SEC_SUBMISSIONS_BASE}/CIK${norm.padded}.json`;
    const res = await this._fetchSec(url, "application/json");
    const sub = await res.json();

    const recent = sub?.filings?.recent || {};
    const forms = Array.isArray(recent.form) ? recent.form : [];
    const accessions = Array.isArray(recent.accessionNumber) ? recent.accessionNumber : [];
    const filingDates = Array.isArray(recent.filingDate) ? recent.filingDate : [];
    const primaryDocs = Array.isArray(recent.primaryDocument) ? recent.primaryDocument : [];

    const formDRows = [];
    for (let i = 0; i < forms.length; i++) {
      const form = String(forms[i] || "").toUpperCase();
      if (form === "D" || form === "D/A") {
        const accessionNumber = accessions[i];
        const filingDate = filingDates[i] || null;
        const rawDoc = String(primaryDocs[i] || "primary_doc.xml");
        const primaryDoc = rawDoc.includes("/") ? rawDoc.split("/").pop() : rawDoc;
        const urls = buildSecUrls(norm.padded, accessionNumber, primaryDoc || "primary_doc.xml");
        formDRows.push({
          accessionNumber,
          filingDate,
          form,
          secUrl: urls.secUrl,
          secIndexUrl: urls.secIndexUrl,
        });
        if (formDRows.length >= limit) break;
      }
    }

    const parsedFilings = [];
    const parseErrors = [];
    for (const row of formDRows) {
      try {
        const xmlText = await this.fetchFormDXml(row.secUrl, `formd:xml:${row.accessionNumber}`);
        const parsed = parseFormDXml(xmlText, {
          accessionNumber: row.accessionNumber,
          filingDate: row.filingDate,
          secUrl: row.secUrl,
          secIndexUrl: row.secIndexUrl,
          incStateFromIndex: sub.stateOfIncorporation || null,
        });
        parsedFilings.push(parsed);
      } catch (err) {
        parseErrors.push({
          accessionNumber: row.accessionNumber,
          secUrl: row.secUrl,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const summary = computeCompanyRaiseDeltas(parsedFilings);

    return {
      cik: norm.padded,
      companyName: sub.name || summary.latestEntityName,
      sic: sub.sic || null,
      sicDescription: sub.sicDescription || null,
      stateOfIncorporation: sub.stateOfIncorporation || null,
      ...summary,
      ...(parseErrors.length > 0 ? { parseErrors } : {}),
    };
  }

  /**
   * Search recent Spot/Futures Crypto ETF & Digital-Asset Treasury SEC Filings
   * (S-1, 19b-4, 8-K, 424B3, N-1A) via SEC EDGAR EFTS.
   */
  async searchCryptoEtfFilings(options = {}) {
    const limit = Math.max(1, Math.min(Number(options.limit) || 15, 50));
    const asset = options.asset ? String(options.asset).trim().toUpperCase() : null;
    const forms = options.forms ? String(options.forms).trim() : "S-1,19b-4,8-K,424B3,N-1A";
    const endDate = options.endDate || new Date().toISOString().slice(0, 10);
    const startDate =
      options.startDate ||
      new Date(Date.now() - 45 * 86400 * 1000).toISOString().slice(0, 10);
    const q = options.q && String(options.q).trim() ? String(options.q).trim() : DEFAULT_CRYPTO_ETF_QUERY;

    const cacheKey = `sec:feed:crypto_etf:${JSON.stringify({ s: startDate, e: endDate, forms, q, asset, l: limit })}`;
    const cached = await this._getCachedJson(cacheKey);
    if (cached) {
      return {
        ...cached,
        meta: { ...cached.meta, cached: true },
      };
    }

    const qs = new URLSearchParams();
    qs.set("q", q);
    qs.set("forms", forms);
    qs.set("dateRange", "custom");
    qs.set("startdt", startDate);
    qs.set("enddt", endDate);

    const url = `${EFTS_SEARCH_URL}?${qs.toString()}`;
    const res = await this._fetchSec(url, "application/json");
    const data = await res.json();

    const filings = normalizeCryptoEtfHits(data, { asset, limit });
    const out = {
      filings,
      meta: {
        returnedCount: filings.length,
        limit,
        indexTotalHits: data?.hits?.total?.value ?? filings.length,
        startDate,
        endDate,
        forms: forms.split(","),
        assetFilter: asset,
        cached: false,
      },
    };
    await this._putCachedJson(cacheKey, out, FEED_CACHE_TTL_SECONDS);
    return out;
  }

  /**
   * Build a 90-day cleaned Operating-Startup Form D Snapshot Pack (cached 15 min in KV).
   */
  async getOperatingStartups90dPack(options = {}) {
    const endDate = options.endDate || new Date().toISOString().slice(0, 10);
    const startDate =
      options.startDate ||
      new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);
    const limit = Math.max(1, Math.min(Number(options.limit) || 25, 25));

    const cacheKey = `sec:pack:90d:${startDate}:${endDate}:${limit}`;
    const cached = await this._getCachedJson(cacheKey);
    if (cached) {
      return {
        ...cached,
        meta: { ...cached.meta, cached: true },
      };
    }

    const data = await this.searchFormDFilings({
      startDate,
      endDate,
      excludeFunds: true,
      includeSpvs: false,
      limit,
      maxCandidates: 30,
    });

    const out = {
      pack: "operating-startups-90d",
      window: { startDate, endDate },
      generatedAt: new Date().toISOString(),
      ...data,
    };
    await this._putCachedJson(cacheKey, out, FEED_CACHE_TTL_SECONDS);
    return out;
  }
}
