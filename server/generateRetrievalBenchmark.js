import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import readline from 'readline';
import { config } from './config.js';
import { normalizeBrand, normalizeIdentifier } from './preprocess.js';

function cleanText(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/\s+/g, ' ').trim();
}

function shortTitle(title) {
  const t = cleanText(title);
  return t.length > 75 ? `${t.slice(0, 72).trim()}...` : t;
}

function parseNumericAndUnit(valStr) {
  const s = cleanText(valStr);
  const m = s.match(/(\d+(?:\.\d+)?)\s*(watts?|w|volts?|v|mah|wh|gb|tb|mb|ghz|mhz|hz|amps?|a|inches?|inch|in|feet|ft|meters?|m|lbs?|pounds?|ounces?|oz|months?|years?|days?)\b/i);
  if (!m) return { numeric: null, unit: null };
  return { numeric: m[1], unit: m[2].toLowerCase() };
}

function extractRawCompatibility(rec) {
  const positive = [];
  const negative = [];
  const details = rec.details || {};
  const features = Array.isArray(rec.features) ? rec.features.map(cleanText).filter(Boolean) : [];
  const desc = Array.isArray(rec.description) ? rec.description.map(cleanText).filter(Boolean) : [];
  const title = cleanText(rec.title || '');

  const compatDevices = cleanText(details['Compatible Devices'] || '');
  if (compatDevices && compatDevices.length >= 4 && !/^(none|no|n\/a)$/i.test(compatDevices)) {
    for (const part of compatDevices.split(/[,;/]+/).map(cleanText).filter(s => s.length >= 4)) {
      if (part.length <= 50) {
        positive.push({ target: part, sourceField: 'details.Compatible Devices', evidence: `Compatible Devices: ${compatDevices.slice(0, 200)}` });
      }
    }
  }

  const allSentences = [title, ...features, ...desc]
    .join('. ')
    .split(/(?<=[.!?])\s+|\n+/)
    .map(cleanText)
    .filter(s => s.length >= 12);

  const modelRx = /\b(?:iPhone\s*\d+(?:\s*Pro|\s*Max|\s*Plus)?|iPad(?:\s*(?:Pro|Air|Mini|\d+(?:th|st|nd|rd)\s*Gen(?:eration)?))?|MacBook(?:\s*(?:Pro|Air))?(?:\s*\d{2}-inch)?|Galaxy\s+[A-Z0-9]+(?:\s*\d+)?|Dell\s+Latitude\s+[A-Z0-9]+|Dell\s+XPS\s*\d+|Garmin\s+[A-Za-z]+\s*\d+|Vivoactive\s+\d+|Vivofit\s+\d+|A\d{4}|[A-Z]{2,5}[-]?\d{3,}[A-Z0-9-]*)\b/gi;

  for (const s of allSentences) {
    const isNeg = /\b(?:not compatible|incompatible|does not fit|doesn't fit|won't fit|will not fit|not for use with|not work with|doesn't work with|except)\b/i.test(s);
    const isPos = !isNeg && /\b(?:compatible with|compatible for|fits|works with|designed for|replacement for|made for)\b/i.test(s);
    if (!isNeg && !isPos) continue;

    const matches = s.match(modelRx) || [];
    for (const m of matches) {
      const target = cleanText(m);
      if (target.length < 4 || target.length > 45) continue;
      if (isNeg) {
        negative.push({ target, sourceField: 'features', evidence: s.slice(0, 220) });
      } else {
        positive.push({ target, sourceField: 'features', evidence: s.slice(0, 220) });
      }
    }
  }

  return { positive, negative };
}

function extractRawWarranty(rec) {
  const details = rec.details || {};
  const explicit = cleanText(details['Warranty Description'] || details.Warranty || '');
  if (explicit && explicit.length >= 4 && !/^no\b/i.test(explicit)) {
    return {
      text: explicit.slice(0, 180),
      sourceField: 'details.Warranty Description',
      evidence: `Warranty Description: ${explicit.slice(0, 200)}`,
    };
  }
  const features = Array.isArray(rec.features) ? rec.features.map(cleanText).filter(Boolean) : [];
  for (const f of features) {
    if (/\b(?:warranty|guarantee)\b/i.test(f) && /\b(?:\d+[-\s]?(?:year|month|day)|one[-\s]year|two[-\s]year|lifetime|limited)\b/i.test(f)) {
      return {
        text: f.slice(0, 180),
        sourceField: 'features',
        evidence: f.slice(0, 220),
      };
    }
  }
  return null;
}

export async function generateRetrievalBenchmark({ targetTotal = 1000 } = {}) {
  const productsPath = path.join(config.processedDir, 'products.json');
  if (!fs.existsSync(productsPath)) {
    throw new Error('Processed products.json not found. Run `npm run preprocess` first.');
  }

  // Only target ASINs present in the active 2,000-product catalog,
  // while deriving ground-truth facts independently from raw meta_Electronics.jsonl & Electronics.jsonl.
  const activeProducts = JSON.parse(fs.readFileSync(productsPath, 'utf8'));
  const activeAsins = new Set(activeProducts.map(p => p.parent_asin));

  const rawRecords = [];
  const rlMeta = readline.createInterface({
    input: fs.createReadStream(config.datasetPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });
  for await (const line of rlMeta) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec.parent_asin && activeAsins.has(rec.parent_asin)) {
        rawRecords.push(rec);
      }
    } catch {
      // skip malformed
    }
  }

  // Stream raw reviews for troubleshooting questions
  const reviewsByAsin = new Map();
  if (config.reviewsPath && fs.existsSync(config.reviewsPath)) {
    const rlRev = readline.createInterface({
      input: fs.createReadStream(config.reviewsPath, { encoding: 'utf8' }),
      crlfDelay: Infinity,
    });
    for await (const line of rlRev) {
      if (!line.trim()) continue;
      try {
        const rev = JSON.parse(line);
        if (!rev.parent_asin || !activeAsins.has(rev.parent_asin)) continue;
        const text = cleanText(`${rev.title || ''}. ${rev.text || ''}`);
        if (text.length < 40) continue;
        const list = reviewsByAsin.get(rev.parent_asin) || [];
        if (list.length < 10) {
          const revId = `REV_${rev.parent_asin}_${crypto.createHash('md5').update(`${rev.user_id || ''}:${rev.timestamp || ''}:${cleanText(rev.text || '').slice(0, 60)}`).digest('hex').slice(0, 10)}`;
          list.push({ ...rev, review_id: revId, fullText: text });
          reviewsByAsin.set(rev.parent_asin, list);
        }
      } catch {
        // skip
      }
    }
  }

  const quotas = {
    compatibility: Math.round(targetTotal * 0.30),
    specification: Math.round(targetTotal * 0.30),
    general: Math.round(targetTotal * 0.20),
    warranty: Math.round(targetTotal * 0.10),
    troubleshooting: targetTotal - Math.round(targetTotal * 0.30) - Math.round(targetTotal * 0.30) - Math.round(targetTotal * 0.20) - Math.round(targetTotal * 0.10),
  };

  const buckets = {
    compatibility: [],
    specification: [],
    general: [],
    warranty: [],
    troubleshooting: [],
  };

  const seenQuestions = new Set();
  const perAsinCount = new Map();

  const canUseAsin = (asin, maxPerAsin = 3) => (perAsinCount.get(asin) || 0) < maxPerAsin;
  const markUsed = (asin, question) => {
    seenQuestions.add(question.toLowerCase());
    perAsinCount.set(asin, (perAsinCount.get(asin) || 0) + 1);
  };

  // 1. Compatibility & Incompatibility (target 300)
  for (const rec of rawRecords) {
    if (buckets.compatibility.length >= quotas.compatibility) break;
    const asin = rec.parent_asin;
    const name = shortTitle(rec.title);
    const { positive, negative } = extractRawCompatibility(rec);

    for (const neg of negative) {
      if (buckets.compatibility.length >= quotas.compatibility) break;
      const q = `Is ${name} (${asin}) compatible with ${neg.target}?`;
      if (seenQuestions.has(q.toLowerCase()) || !canUseAsin(asin, 2)) continue;
      markUsed(asin, q);
      buckets.compatibility.push({
        id: `COMP-${String(buckets.compatibility.length + 1).padStart(3, '0')}`,
        question: q,
        category: 'compatibility',
        expectedAsins: [asin],
        expectedEntities: [asin, neg.target],
        requiredFacts: [{
          subjectAsin: asin,
          relation: 'INCOMPATIBLE_WITH',
          object: neg.target,
          polarity: 'negative',
        }],
        sourceField: neg.sourceField,
        evidence: neg.evidence,
        validated: false,
      });
    }

    for (const pos of positive.slice(0, 2)) {
      if (buckets.compatibility.length >= quotas.compatibility) break;
      const q = `Is ${name} (${asin}) compatible with ${pos.target}?`;
      if (seenQuestions.has(q.toLowerCase()) || !canUseAsin(asin, 2)) continue;
      markUsed(asin, q);
      buckets.compatibility.push({
        id: `COMP-${String(buckets.compatibility.length + 1).padStart(3, '0')}`,
        question: q,
        category: 'compatibility',
        expectedAsins: [asin],
        expectedEntities: [asin, pos.target],
        requiredFacts: [{
          subjectAsin: asin,
          relation: 'COMPATIBLE_WITH',
          object: pos.target,
          polarity: 'positive',
        }],
        sourceField: pos.sourceField,
        evidence: pos.evidence,
        validated: false,
      });
    }
  }

  // 2. Technical Specifications & Features (target 300)
  const specKeys = [
    'Wattage', 'Voltage', 'Battery Capacity', 'Connectivity Technology',
    'Connector Type', 'Memory Storage Capacity', 'Screen Size',
    'Item Weight', 'Color', 'Material', 'Item model number',
  ];

  for (const rec of rawRecords) {
    if (buckets.specification.length >= quotas.specification) break;
    const asin = rec.parent_asin;
    const name = shortTitle(rec.title);
    const details = rec.details || {};

    for (const key of specKeys) {
      if (buckets.specification.length >= quotas.specification) break;
      const val = cleanText(String(details[key] || ''));
      if (!val || val.length < 2 || val.length > 60) continue;
      if (!canUseAsin(asin, 2)) break;

      const q = `What is the ${key.toLowerCase()} of ${name} (${asin})?`;
      if (seenQuestions.has(q.toLowerCase())) continue;
      markUsed(asin, q);

      const { numeric, unit } = parseNumericAndUnit(val);
      buckets.specification.push({
        id: `SPEC-${String(buckets.specification.length + 1).padStart(3, '0')}`,
        question: q,
        category: 'specification',
        expectedAsins: [asin],
        expectedEntities: [asin, key],
        requiredFacts: [{
          subjectAsin: asin,
          relation: 'HAS_SPECIFICATION',
          attribute: key,
          value: val,
          numeric,
          unit,
          object: `${key}: ${val}`,
        }],
        sourceField: `details.${key}`,
        evidence: `${key}: ${val}`,
        validated: false,
      });
    }
  }

  // 3. Warranty Information (target 100)
  for (const rec of rawRecords) {
    if (buckets.warranty.length >= quotas.warranty) break;
    const asin = rec.parent_asin;
    const name = shortTitle(rec.title);
    const w = extractRawWarranty(rec);
    if (!w) continue;
    const q = `What warranty is provided for ${name} (${asin})?`;
    if (seenQuestions.has(q.toLowerCase()) || !canUseAsin(asin, 3)) continue;
    markUsed(asin, q);

    const durMatch = w.text.match(/\b(\d+|one|two|three|five|lifetime)\s*[-\s]?(year|month|day)s?\b/i);
    buckets.warranty.push({
      id: `WAR-${String(buckets.warranty.length + 1).padStart(3, '0')}`,
      question: q,
      category: 'warranty',
      expectedAsins: [asin],
      expectedEntities: [asin],
      requiredFacts: [{
        subjectAsin: asin,
        relation: 'HAS_WARRANTY',
        attribute: 'Warranty',
        value: durMatch ? durMatch[0] : w.text,
        object: w.text,
      }],
      sourceField: w.sourceField,
      evidence: w.evidence,
      validated: false,
    });
  }

  // 4. Troubleshooting (target 100 — only where real review or feature explicitly describes issue + resolution)
  const issueRx = /\b(disconnects|disconnecting|not charging|won't charge|overheating|flickering|static|not pairing|won't pair|not working|broken)\b/i;
  const solutionRx = /\b(fixed|solved|resolved|reset|restarted|updated firmware|replaced|reconnected|used .* instead)\b/i;

  for (const rec of rawRecords) {
    if (buckets.troubleshooting.length >= quotas.troubleshooting) break;
    const asin = rec.parent_asin;
    const name = shortTitle(rec.title);
    const revs = reviewsByAsin.get(asin) || [];

    for (const rev of revs) {
      if (buckets.troubleshooting.length >= quotas.troubleshooting) break;
      const im = rev.fullText.match(issueRx);
      const sm = rev.fullText.match(solutionRx);
      if (!im || !sm) continue;

      const issueTerm = cleanText(im[0]);
      const q = `What have customers reported and suggested to fix ${issueTerm.toLowerCase()} with ${name} (${asin})?`;
      if (seenQuestions.has(q.toLowerCase()) || !canUseAsin(asin, 3)) continue;
      markUsed(asin, q);

      buckets.troubleshooting.push({
        id: `TRB-${String(buckets.troubleshooting.length + 1).padStart(3, '0')}`,
        question: q,
        category: 'troubleshooting',
        expectedAsins: [asin],
        expectedEntities: [asin, issueTerm],
        reviewId: rev.review_id,
        requiredFacts: [{
          subjectAsin: asin,
          relation: 'HAS_ISSUE',
          object: issueTerm,
        }],
        sourceField: 'reviews',
        evidence: rev.fullText.slice(0, 260),
        validated: false,
      });
    }
  }

  // 5. General Product Information (target 200 + redistribute any shortfall from troubleshooting/warranty)
  const remainingNeeded = targetTotal - (
    buckets.compatibility.length +
    buckets.specification.length +
    buckets.warranty.length +
    buckets.troubleshooting.length
  );

  for (const rec of rawRecords) {
    if (buckets.general.length >= remainingNeeded) break;
    const asin = rec.parent_asin;
    const name = shortTitle(rec.title);
    const details = rec.details || {};
    const brand = normalizeBrand(details.Brand || details['Brand Name'] || details.Manufacturer || rec.store || '');
    const cats = Array.isArray(rec.categories) && rec.categories.length > 0 ? rec.categories : [rec.main_category || 'Electronics'];
    const leafCat = cleanText(cats[cats.length - 1]);
    if (!brand || !leafCat) continue;

    // Multi-fact general question (Brand + Category)
    const q = `Which brand manufactures ${name} (${asin}) and what category does it belong to?`;
    if (seenQuestions.has(q.toLowerCase()) || !canUseAsin(asin, 3)) continue;
    markUsed(asin, q);

    buckets.general.push({
      id: `GEN-${String(buckets.general.length + 1).padStart(3, '0')}`,
      question: q,
      category: 'general',
      expectedAsins: [asin],
      expectedEntities: [asin, brand, leafCat],
      requiredFacts: [
        { subjectAsin: asin, relation: 'HAS_BRAND', object: brand },
        { subjectAsin: asin, relation: 'BELONGS_TO', object: leafCat },
      ],
      sourceField: 'details.Brand,categories',
      evidence: `Brand: ${brand} | Category: ${leafCat}`,
      validated: false,
    });
  }

  // If still short of targetTotal (e.g. need extra compatibility/specification), top up from remaining specs
  let allQuestions = [
    ...buckets.compatibility,
    ...buckets.specification,
    ...buckets.warranty,
    ...buckets.troubleshooting,
    ...buckets.general,
  ];

  if (allQuestions.length < targetTotal) {
    for (const rec of rawRecords) {
      if (allQuestions.length >= targetTotal) break;
      const asin = rec.parent_asin;
      const name = shortTitle(rec.title);
      const details = rec.details || {};
      for (const [key, rawVal] of Object.entries(details)) {
        if (allQuestions.length >= targetTotal) break;
        if (key === 'Best Sellers Rank' || key === 'Date First Available') continue;
        const val = cleanText(String(rawVal || ''));
        if (!val || val.length < 2 || val.length > 60) continue;
        const q = `What is the ${key.toLowerCase()} specification of ${name} (${asin})?`;
        if (seenQuestions.has(q.toLowerCase())) continue;
        seenQuestions.add(q.toLowerCase());
        const { numeric, unit } = parseNumericAndUnit(val);
        const item = {
          id: `SPEC-${String(buckets.specification.length + 1).padStart(3, '0')}`,
          question: q,
          category: 'specification',
          expectedAsins: [asin],
          expectedEntities: [asin, key],
          requiredFacts: [{
            subjectAsin: asin,
            relation: 'HAS_SPECIFICATION',
            attribute: key,
            value: val,
            numeric,
            unit,
            object: `${key}: ${val}`,
          }],
          sourceField: `details.${key}`,
          evidence: `${key}: ${val}`,
          validated: false,
        };
        buckets.specification.push(item);
        allQuestions.push(item);
      }
    }
  }

  allQuestions = allQuestions.slice(0, targetTotal);

  const distribution = {
    compatibility: allQuestions.filter(q => q.category === 'compatibility').length,
    specification: allQuestions.filter(q => q.category === 'specification').length,
    general: allQuestions.filter(q => q.category === 'general').length,
    warranty: allQuestions.filter(q => q.category === 'warranty').length,
    troubleshooting: allQuestions.filter(q => q.category === 'troubleshooting').length,
  };

  const checksum = crypto
    .createHash('sha256')
    .update(`${allQuestions.length}:${JSON.stringify(distribution)}`)
    .digest('hex');

  const payload = {
    version: 1,
    checksum,
    generatedAt: new Date().toISOString(),
    totalQuestions: allQuestions.length,
    distribution,
    validatedCount: allQuestions.filter(q => q.validated).length,
    questions: allQuestions,
  };

  const outPath = path.join(config.processedDir, 'retrievalBenchmark.json');
  fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
  console.log(`[retrievalBenchmark] Generated ${allQuestions.length} questions at ${outPath}:`, distribution);
  return payload;
}

if (process.argv[1] && process.argv[1].endsWith('generateRetrievalBenchmark.js')) {
  const countArg = process.argv.find(a => a.startsWith('--count='));
  const targetTotal = countArg ? Number.parseInt(countArg.split('=')[1], 10) : 1000;
  generateRetrievalBenchmark({ targetTotal }).catch(err => {
    console.error('[retrievalBenchmark] Error:', err);
    process.exit(1);
  });
}
