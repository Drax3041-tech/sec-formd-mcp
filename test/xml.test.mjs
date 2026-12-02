import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  parseXml,
  decodeXmlEntities,
  getText,
  getTexts,
  getBool,
  getNumber,
  getChildren,
} from "../src/xml.js";

describe("XML parser (src/xml.js)", () => {
  it("decodes standard named, decimal, and hex XML entities without double-decoding", () => {
    assert.equal(decodeXmlEntities("AT&amp;T &lt;Corp&gt; &quot;Alpha&quot; &apos;1&apos;"), 'AT&T <Corp> "Alpha" \'1\'');
    assert.equal(decodeXmlEntities("Price: &#36;100 &#x20AC;50"), "Price: $100 €50");
    assert.equal(decodeXmlEntities("&amp;lt;script&amp;gt;"), "&lt;script&gt;");
  });

  it("parses XML with BOM, declaration, comments, CDATA, self-closing tags, attributes, and namespaces", () => {
    const sample = `\uFEFF<?xml version="1.0" encoding="UTF-8"?>
<!-- Leading comment -->
<ns:root version="1.0" env='prod'>
  <ns:item id="1">Alpha &amp; Beta</ns:item>
  <ns:item id="2"><![CDATA[Raw <tag> & data]]></ns:item>
  <ns:empty/>
  <ns:flags>
    <ns:active>true</ns:active>
    <ns:amount>1,250,000</ns:amount>
    <ns:indef>Indefinite</ns:indef>
  </ns:flags>
</ns:root>`;

    const root = parseXml(sample);
    assert.equal(root.tag, "root");
    assert.equal(root.attrs.version, "1.0");
    assert.equal(root.attrs.env, "prod");

    const items = getChildren(root, "item");
    assert.equal(items.length, 2);
    assert.equal(items[0].text, "Alpha & Beta");
    assert.equal(items[1].text, "Raw <tag> & data");
    assert.deepEqual(getTexts(root, [], "item"), ["Alpha & Beta", "Raw <tag> & data"]);

    assert.equal(getText(root, ["empty"]), null);
    assert.equal(getBool(root, ["flags", "active"]), true);
    assert.equal(getNumber(root, ["flags", "amount"]), 1250000);
    assert.equal(getNumber(root, ["flags", "indef"]), null);
  });

  it("handles nested identical tags properly via stack", () => {
    const xml = `<box><box><label>inner</label></box><label>outer</label></box>`;
    const root = parseXml(xml);
    assert.equal(getText(root, ["box", "label"]), "inner");
    assert.equal(getText(root, ["label"]), "outer");
  });

  it("fails closed on malformed, mismatched, or truncated XML", () => {
    assert.throws(() => parseXml(""), /empty/i);
    assert.throws(() => parseXml("<a><b></a></b>"), /Mismatched closing tag/);
    assert.throws(() => parseXml("<a><b>unclosed"), /Unclosed XML tag/);
    assert.throws(() => parseXml("<a><!-- unterminated"), /Unterminated XML comment/);
  });
});
