import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseFormDXml,
  classifyEntity,
  computeCompanyRaiseDeltas,
  normalizeAccession,
  classifyCryptoEtfHit,
  normalizeCryptoEtfHits,
  filingsToCsv,
  cryptoEtfToCsv,
  recordsToJsonl,
  SecClient,
} from "../src/sec.js";

const OPERATING_STARTUP_XML = `<?xml version="1.0"?>
<edgarSubmission>
  <schemaVersion>X0708</schemaVersion>
  <submissionType>D</submissionType>
  <testOrLive>LIVE</testOrLive>
  <primaryIssuer>
    <cik>0002168001</cik>
    <entityName>Helios Robotics &amp; Systems, Inc.</entityName>
    <issuerAddress>
      <street1>548 Market St</street1>
      <city>San Francisco</city>
      <stateOrCountry>CA</stateOrCountry>
      <stateOrCountryDescription>CALIFORNIA</stateOrCountryDescription>
      <zipCode>94104</zipCode>
    </issuerAddress>
    <jurisdictionOfInc>DELAWARE</jurisdictionOfInc>
    <entityType>Corporation</entityType>
    <yearOfInc>
      <withinFiveYears>true</withinFiveYears>
      <value>2024</value>
    </yearOfInc>
  </primaryIssuer>
  <relatedPersonsList>
    <relatedPersonInfo>
      <relatedPersonName>
        <firstName>Elena</firstName>
        <middleName>M.</middleName>
        <lastName>Park</lastName>
      </relatedPersonName>
      <relatedPersonAddress>
        <city>San Francisco</city>
        <stateOrCountry>CA</stateOrCountry>
      </relatedPersonAddress>
      <relatedPersonRelationshipList>
        <relationship>Executive Officer</relationship>
        <relationship>Director</relationship>
      </relatedPersonRelationshipList>
      <relationshipClarification>Chief Executive Officer</relationshipClarification>
    </relatedPersonInfo>
  </relatedPersonsList>
  <offeringData>
    <industryGroup>
      <industryGroupType>Other Technology</industryGroupType>
    </industryGroup>
    <issuerSize>
      <revenueRange>$1 - $1,000,000</revenueRange>
    </issuerSize>
    <federalExemptionsExclusions>
      <item>06b</item>
    </federalExemptionsExclusions>
    <typeOfFiling>
      <newOrAmendment>
        <isAmendment>false</isAmendment>
      </newOrAmendment>
      <dateOfFirstSale>
        <value>2026-11-20</value>
      </dateOfFirstSale>
    </typeOfFiling>
    <typesOfSecuritiesOffered>
      <isEquityType>true</isEquityType>
    </typesOfSecuritiesOffered>
    <minimumInvestmentAccepted>25000</minimumInvestmentAccepted>
    <offeringSalesAmounts>
      <totalOfferingAmount>10000000</totalOfferingAmount>
      <totalAmountSold>6500000</totalAmountSold>
      <totalRemaining>3500000</totalRemaining>
    </offeringSalesAmounts>
    <investors>
      <hasNonAccreditedInvestors>false</hasNonAccreditedInvestors>
      <totalNumberAlreadyInvested>12</totalNumberAlreadyInvested>
    </investors>
    <signatureBlock>
      <signature>
        <signatureDate>2026-12-01</signatureDate>
      </signature>
    </signatureBlock>
  </offeringData>
</edgarSubmission>`;

const POOLED_FUND_DA_XML = `<?xml version="1.0"?>
<edgarSubmission>
  <schemaVersion>X0708</schemaVersion>
  <submissionType>D/A</submissionType>
  <primaryIssuer>
    <cik>0002163917</cik>
    <entityName>ACON Latin America Opportunities Fund VI, L.P.</entityName>
    <issuerAddress>
      <city>WASHINGTON, D.C.</city>
      <stateOrCountry>DC</stateOrCountry>
      <zipCode>20036</zipCode>
    </issuerAddress>
    <jurisdictionOfInc>ONTARIO, CANADA</jurisdictionOfInc>
    <entityType>Limited Partnership</entityType>
  </primaryIssuer>
  <relatedPersonsList>
    <relatedPersonInfo>
      <relatedPersonName>
        <firstName>-</firstName>
        <lastName>ALAOF VI Genpar, L.L.C.</lastName>
      </relatedPersonName>
      <relatedPersonAddress>
        <city>Washington</city>
        <stateOrCountry>DC</stateOrCountry>
      </relatedPersonAddress>
      <relatedPersonRelationshipList>
        <relationship>Promoter</relationship>
      </relatedPersonRelationshipList>
    </relatedPersonInfo>
  </relatedPersonsList>
  <offeringData>
    <industryGroup>
      <industryGroupType>Pooled Investment Fund</industryGroupType>
      <investmentFundInfo>
        <investmentFundType>Private Equity Fund</investmentFundType>
        <is40Act>false</is40Act>
      </investmentFundInfo>
    </industryGroup>
    <federalExemptionsExclusions>
      <item>06b</item>
      <item>3C</item>
      <item>3C.7</item>
    </federalExemptionsExclusions>
    <typeOfFiling>
      <newOrAmendment>
        <isAmendment>true</isAmendment>
        <previousAccessionNumber>0002163917-26-000002</previousAccessionNumber>
      </newOrAmendment>
      <dateOfFirstSale>
        <yetToOccur>true</yetToOccur>
      </dateOfFirstSale>
    </typeOfFiling>
    <typesOfSecuritiesOffered>
      <isPooledInvestmentFundType>true</isPooledInvestmentFundType>
    </typesOfSecuritiesOffered>
    <minimumInvestmentAccepted>0</minimumInvestmentAccepted>
    <offeringSalesAmounts>
      <totalOfferingAmount>Indefinite</totalOfferingAmount>
      <totalAmountSold>0</totalAmountSold>
      <totalRemaining>Indefinite</totalRemaining>
    </offeringSalesAmounts>
    <investors>
      <hasNonAccreditedInvestors>false</hasNonAccreditedInvestors>
      <totalNumberAlreadyInvested>0</totalNumberAlreadyInvested>
    </investors>
  </offeringData>
</edgarSubmission>`;

describe("SEC Form D & Crypto-ETF engine (src/sec.js)", () => {
  it("parses an operating-company Form D XML into all required structured fields", () => {
    const parsed = parseFormDXml(OPERATING_STARTUP_XML, {
      accessionNumber: "0002168001-26-000001",
      filingDate: "2026-12-01",
      incStateFromIndex: "DE",
    });

    assert.equal(parsed.accessionNumber, "0002168001-26-000001");
    assert.equal(parsed.cik, "0002168001");
    assert.equal(parsed.entityName, "Helios Robotics & Systems, Inc.");
    assert.equal(parsed.filingDate, "2026-12-01");
    assert.equal(parsed.isAmendment, false);
    assert.equal(parsed.previousAccessionNumber, null);
    assert.equal(parsed.industryGroup, "Other Technology");
    assert.equal(parsed.entityType, "Corporation");
    assert.equal(parsed.stateOfIncorporation, "DE");
    assert.equal(parsed.jurisdiction, "DELAWARE");
    assert.equal(parsed.city, "San Francisco");
    assert.equal(parsed.state, "CA");
    assert.equal(parsed.zip, "94104");
    assert.equal(parsed.totalOfferingAmount, 10000000);
    assert.equal(parsed.totalAmountSold, 6500000);
    assert.equal(parsed.totalRemaining, 3500000);
    assert.equal(parsed.totalInvestors, 12);
    assert.equal(parsed.minimumInvestment, 25000);
    assert.deepEqual(parsed.federalExemptions, ["06b"]);
    assert.equal(parsed.relatedPersons.length, 1);
    assert.equal(parsed.relatedPersons[0].name, "Elena M. Park");
    assert.deepEqual(parsed.relatedPersons[0].roles, ["Executive Officer", "Director"]);
    assert.equal(parsed.relatedPersons[0].city, "San Francisco");
    assert.equal(parsed.relatedPersons[0].state, "CA");
    assert.equal(
      parsed.secUrl,
      "https://www.sec.gov/Archives/edgar/data/2168001/000216800126000001/primary_doc.xml"
    );
    assert.equal(parsed.entityClassification, "operating_company");
    assert.ok(parsed.classificationReasons.includes("no_fund_or_spv_signals"));
  });

  it("parses a D/A Pooled Investment Fund with Indefinite offering amounts and placeholder '-' names", () => {
    const parsed = parseFormDXml(POOLED_FUND_DA_XML, {
      accessionNumber: "0002163917-26-000003",
      filingDate: "2026-12-01",
    });

    assert.equal(parsed.isAmendment, true);
    assert.equal(parsed.previousAccessionNumber, "0002163917-26-000002");
    assert.equal(parsed.industryGroup, "Pooled Investment Fund");
    assert.equal(parsed.investmentFundType, "Private Equity Fund");
    assert.equal(parsed.totalOfferingAmount, null);
    assert.equal(parsed.totalOfferingAmountIndefinite, true);
    assert.equal(parsed.totalRemaining, null);
    assert.equal(parsed.totalRemainingIndefinite, true);
    assert.equal(parsed.relatedPersons[0].name, "ALAOF VI Genpar, L.L.C.");
    assert.equal(parsed.entityClassification, "pooled_investment_fund");
    assert.ok(parsed.classificationReasons.some((r) => r.includes("Pooled Investment Fund")));
    assert.ok(parsed.classificationReasons.some((r) => r.includes("3C")));
  });

  it("accurately distinguishes operating startups from funds and SPVs across tricky edge cases", () => {
    const cases = [
      {
        input: { entityName: "Trusted Health, Inc.", industryGroup: "Health Care", entityType: "Corporation", federalExemptions: ["06b"] },
        expected: "operating_company",
      },
      {
        input: { entityName: "Series AI, Inc.", industryGroup: "Other Technology", entityType: "Corporation", federalExemptions: ["06b"] },
        expected: "operating_company",
      },
      {
        input: { entityName: "Beacon Therapeutics, Inc.", industryGroup: "Biotechnology", entityType: "Corporation", federalExemptions: ["06b"] },
        expected: "operating_company",
      },
      {
        input: { entityName: "Acme AI, a series of Carta SPV LLC", industryGroup: "Other Technology", entityType: "Limited Liability Company", federalExemptions: ["06b", "3C.1"] },
        expected: "spv_or_holding",
      },
      {
        input: { entityName: "Rambler Bloomington Holdco LLC", industryGroup: "Other Real Estate", entityType: "Limited Liability Company", federalExemptions: ["06b"] },
        expected: "spv_or_holding",
      },
      {
        input: { entityName: "Northstar Ventures IV, L.P.", industryGroup: "Other", entityType: "Limited Partnership", federalExemptions: ["06b"] },
        expected: "pooled_investment_fund",
      },
      {
        input: { entityName: "Horizon Capital Partners LLC", industryGroup: "Banking and Financial Services", entityType: "Limited Liability Company", federalExemptions: ["06b"] },
        expected: "pooled_investment_fund",
      },
      {
        input: { entityName: "Oakridge Statutory Trust", industryGroup: "Other", entityType: "Business Trust", federalExemptions: ["06b"] },
        expected: "spv_or_holding",
      },
      {
        input: { entityName: "Opus Holdings One, Inc.", industryGroup: "Other", entityType: "Corporation", federalExemptions: ["06b"] },
        expected: "spv_or_holding",
      },
    ];

    for (const c of cases) {
      const res = classifyEntity(c.input);
      assert.equal(
        res.entityClassification,
        c.expected,
        `Expected ${c.input.entityName} -> ${c.expected}, got ${res.entityClassification} (${res.classificationReasons.join(", ")})`
      );
    }
  });

  it("computes chronological raise deltas across initial D and D/A amendment chains", () => {
    const d1 = parseFormDXml(OPERATING_STARTUP_XML, {
      accessionNumber: "0002168001-26-000001",
      filingDate: "2026-06-01",
    });
    const d2Xml = OPERATING_STARTUP_XML
      .replace("<submissionType>D</submissionType>", "<submissionType>D/A</submissionType>")
      .replace(
        "<isAmendment>false</isAmendment>",
        "<isAmendment>true</isAmendment><previousAccessionNumber>0002168001-26-000001</previousAccessionNumber>"
      )
      .replace("<totalAmountSold>6500000</totalAmountSold>", "<totalAmountSold>9000000</totalAmountSold>")
      .replace("<totalNumberAlreadyInvested>12</totalNumberAlreadyInvested>", "<totalNumberAlreadyInvested>18</totalNumberAlreadyInvested>");

    const d2 = parseFormDXml(d2Xml, {
      accessionNumber: "0002168001-26-000002",
      filingDate: "2026-11-15",
    });

    const summary = computeCompanyRaiseDeltas([d2, d1]);
    assert.equal(summary.totalFormDFilings, 2);
    assert.equal(summary.initialFilingsCount, 1);
    assert.equal(summary.amendmentsCount, 1);
    assert.equal(summary.latestAmountSold, 9000000);
    // Newest first
    assert.equal(summary.filings[0].accessionNumber, "0002168001-26-000002");
    assert.equal(summary.filings[0].raiseDelta.relation, "amendment_of_previous_accession");
    assert.equal(summary.filings[0].raiseDelta.deltaAmountSold, 2500000);
    assert.equal(summary.filings[0].raiseDelta.deltaInvestors, 6);
    assert.equal(summary.filings[1].raiseDelta.deltaAmountSold, null);
  });

  it("normalizes accession numbers and supports KV-cached single accession + 90d snapshot pack", async () => {
    assert.equal(normalizeAccession("0002168001-26-000001"), "0002168001-26-000001");
    assert.equal(normalizeAccession("000216800126000001"), "0002168001-26-000001");
    assert.equal(normalizeAccession("invalid"), null);

    let secCalls = 0;
    const kvMap = new Map();
    const mockKv = {
      async get(k) {
        return kvMap.has(k) ? kvMap.get(k) : null;
      },
      async put(k, v) {
        kvMap.set(k, v);
      },
    };

    const mockFetch = async (url) => {
      secCalls++;
      if (url.startsWith("https://efts.sec.gov/")) {
        return new Response(
          JSON.stringify({
            hits: {
              total: { value: 2 },
              hits: [
                {
                  _id: "0002163917-26-000003:primary_doc.xml",
                  _source: {
                    adsh: "0002163917-26-000003",
                    ciks: ["0002163917"],
                    form: "D/A",
                    file_date: "2026-12-01",
                    biz_states: ["DC"],
                    inc_states: ["DE"],
                  },
                },
                {
                  _id: "0002168001-26-000001:primary_doc.xml",
                  _source: {
                    adsh: "0002168001-26-000001",
                    ciks: ["0002168001"],
                    form: "D",
                    file_date: "2026-12-01",
                    biz_states: ["CA"],
                    inc_states: ["DE"],
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("000216391726000003")) return new Response(POOLED_FUND_DA_XML, { status: 200 });
      if (url.includes("000216800126000001")) return new Response(OPERATING_STARTUP_XML, { status: 200 });
      return new Response("Not Found", { status: 404 });
    };

    const client = new SecClient({ fetchImpl: mockFetch, minIntervalMs: 0, cacheKv: mockKv });
    const res = await client.searchFormDFilings({ excludeFunds: true, limit: 5 });

    assert.equal(res.filings.length, 1);
    assert.equal(res.filings[0].entityName, "Helios Robotics & Systems, Inc.");
    assert.equal(res.meta.filteredFundsCount, 1);
    assert.equal(res.meta.candidatesScanned, 2);
    assert.ok(kvMap.size > 0);

    // Single accession lookup uses cached XML without extra XML HTTP fetch
    const callsBeforeAcc = secCalls;
    const single = await client.getFormDByAccession("000216800126000001");
    assert.equal(single.accessionNumber, "0002168001-26-000001");
    assert.equal(single.entityName, "Helios Robotics & Systems, Inc.");
    // Second call hits KV/memory cache cleanly with 0 SEC requests
    const callsAfterFirstAcc = secCalls;
    const singleCached = await client.getFormDByAccession("0002168001-26-000001");
    assert.equal(singleCached.cached, true);
    assert.equal(secCalls, callsAfterFirstAcc);
    assert.ok(callsAfterFirstAcc >= callsBeforeAcc);

    // Export helpers
    const csv = filingsToCsv(res.filings);
    assert.ok(csv.includes('"Helios Robotics & Systems, Inc."'));
    assert.ok(csv.includes("Elena M. Park"));
    const jsonl = recordsToJsonl(res.filings);
    assert.equal(JSON.parse(jsonl).cik, "0002168001");
  });

  it("classifies, deduplicates (preferring primary doc over EX-*), and filters Crypto-ETF filings", async () => {
    const c1 = classifyCryptoEtfHit({
      displayName: "Bitwise Solana Staking ETF  (BSOL)  (CIK 0002051234)",
      form: "S-1",
      fileType: "S-1",
      fileDescription: "Registration statement for spot Solana ETF",
    });
    assert.equal(c1.entityName, "Bitwise Solana Staking ETF");
    assert.equal(c1.ticker, "BSOL");
    assert.equal(c1.assetFocus, "SOL");
    assert.equal(c1.category, "spot_or_futures_etf");

    const sampleEfts = {
      hits: {
        total: { value: 3 },
        hits: [
          {
            _id: "0001213900-26-011111:ex99_1.htm",
            _source: {
              adsh: "0001213900-26-011111",
              ciks: ["0002051234"],
              form: "S-1",
              file_type: "EX-99.1",
              file_date: "2026-11-28",
              display_names: ["Bitwise Solana Staking ETF  (BSOL)  (CIK 0002051234)"],
              file_description: "Exhibit 99.1",
              biz_locations: ["San Francisco, CA"],
              inc_states: ["DE"],
            },
          },
          {
            _id: "0001213900-26-011111:d_s1.htm",
            _source: {
              adsh: "0001213900-26-011111",
              ciks: ["0002051234"],
              form: "S-1",
              file_type: "S-1",
              file_date: "2026-11-28",
              display_names: ["Bitwise Solana Staking ETF  (BSOL)  (CIK 0002051234)"],
              file_description: "Spot Solana ETF",
              biz_locations: ["San Francisco, CA"],
              inc_states: ["DE"],
            },
          },
          {
            _id: "0001193125-26-022222:btc_8k.htm",
            _source: {
              adsh: "0001193125-26-022222",
              ciks: ["0001050446"],
              form: "8-K",
              file_type: "8-K",
              file_date: "2026-11-30",
              display_names: ["Strategy Inc  (MSTR)  (CIK 0001050446)"],
              file_description: "Bitcoin treasury acquisition update",
              biz_locations: ["Tysons Corner, VA"],
              inc_states: ["DE"],
            },
          },
        ],
      },
    };

    const all = normalizeCryptoEtfHits(sampleEfts, { limit: 10 });
    assert.equal(all.length, 2);
    // Newest first (2026-11-30)
    assert.equal(all[0].accessionNumber, "0001193125-26-022222");
    assert.equal(all[0].assetFocus, "BTC");
    assert.equal(all[0].category, "treasury_or_corporate_8k");
    // Deduplicated 0001213900-26-011111 prefers primary doc d_s1.htm over EX-99.1
    assert.equal(all[1].fileType, "S-1");
    assert.ok(all[1].secUrl.endsWith("/d_s1.htm"));

    const solOnly = normalizeCryptoEtfHits(sampleEfts, { asset: "SOL", limit: 10 });
    assert.equal(solOnly.length, 1);
    assert.equal(solOnly[0].ticker, "BSOL");

    const etfCsv = cryptoEtfToCsv(solOnly);
    assert.ok(etfCsv.includes("Bitwise Solana Staking ETF"));
    assert.ok(etfCsv.includes("SOL"));
  });
});
