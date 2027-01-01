import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { config, REPO_ROOT } from '../config.js';
import { normalizeBrand, normalizeIdentifier, extractReviewInsights } from '../preprocess.js';
import { validateProcessedData } from '../validateData.js';
import { signToken } from '../middleware/auth.js';
import { personalizedProductSearch, assessCompatibilityWithHistory } from '../personalization.js';
import { getProductByAsin } from '../catalogStore.js';
import { evaluateSingleFact, normalizeUnitString, aggregateRetrievalResults } from '../retrievalEval.js';
import { canonicalizeModel, buildModelAliasMap } from '../modelNormalization.js';
import { extractEntities, extractEntitiesDetailed, classifyIntent, analyzeQuery } from '../queryUnderstanding.js';
import { initRetrievalIndex, retrieveSparse, retrieveDense, retrieveHybrid, retrieveSubgraph } from '../retrieval.js';

test('config resolves datasetPath relative to repository root', () => {
  assert.ok(path.isAbsolute(config.datasetPath));
  assert.ok(config.datasetPath.startsWith(REPO_ROOT));
  assert.equal(config.maxProducts > 0, true);
});

test('brand and identifier normalization handles aliases and punctuation', () => {
  assert.equal(normalizeBrand('wd'), 'Western Digital');
  assert.equal(normalizeBrand('hewlett packard'), 'HP');
  assert.equal(normalizeBrand('lg electronics'), 'LG');
  assert.equal(normalizeIdentifier(' bn59-01312a, '), 'BN59-01312A');
  assert.equal(normalizeIdentifier('gm-vf4-l14girl'), 'GM-VF4-L14GIRL');
});

test('processed dataset artifacts exist with expected schema', () => {
  const productsPath = path.join(config.processedDir, 'products.json');
  const docsPath = path.join(config.processedDir, 'documents.json');
  const relsPath = path.join(config.processedDir, 'relationships.json');

  assert.equal(fs.existsSync(productsPath), true);
  assert.equal(fs.existsSync(docsPath), true);
  assert.equal(fs.existsSync(relsPath), true);

  const products = JSON.parse(fs.readFileSync(productsPath, 'utf8'));
  const rels = JSON.parse(fs.readFileSync(relsPath, 'utf8'));
  assert.ok(products.length > 0);
  assert.ok(products[0].parent_asin);
  assert.ok(rels.length > 0);
  assert.ok(rels[0].source_asin);
  assert.ok(rels[0].source_type);
});

test('review insight extraction & provenance handling', () => {
  const sampleReview = {
    review_id: 'REV_TEST_1',
    title: 'Fixed Bluetooth disconnecting',
    text: 'My Bluetooth headphones were disconnecting every few minutes. Updated firmware and reset the pairing, which fixed it.',
    rating: 4,
    verified_purchase: true,
  };
  const insights = extractReviewInsights(sampleReview);
  assert.ok(insights.issues.length > 0);
  assert.ok(insights.solutions.length > 0);
  assert.equal(insights.hasJointIssueAndSolution, true);

  const report = validateProcessedData();
  assert.ok(report.totalNodes > 0);
  assert.ok(report.totalRelationships > 0);
  assert.ok(report.nodeCountsByLabel.Review >= 0);
});

test('queryUnderstanding classifies all 5 paper intents and extracts identifiers', () => {
  assert.equal(classifyIntent('Is B07W8ZVKR7 AC Charger compatible with Dell XPS 13?'), 'compatibility');
  assert.equal(classifyIntent('How can I fix Bluetooth disconnecting on my headphones?'), 'troubleshooting');
  assert.equal(classifyIntent('What is the wattage and USB-C port specification of B08KSR8SKV?'), 'feature');
  assert.equal(classifyIntent('What warranty coverage does this cable include?'), 'warranty');
  assert.equal(classifyIntent('Who manufactures B00634PLTW?'), 'general');

  const detailed = extractEntitiesDetailed('Does B07W8ZVKR7 work with Dell XPS 13?');
  assert.ok(detailed.length > 0);
  const names = extractEntities('Does B07W8ZVKR7 work with Dell XPS 13?');
  assert.ok(names.length > 0);
});

test('retrieval supports sparse, dense/hybrid, and intent-aware subgraph retrieval', async () => {
  await initRetrievalIndex();

  const sparse = await retrieveSparse('Dell XPS 13 AC Charger USB-C', 3);
  assert.ok(sparse.length > 0);
  assert.equal(sparse[0].retrievalType, 'sparse_bm25');
  assert.ok(sparse[0].parent_asin);

  const hybrid = await retrieveHybrid('Dell XPS 13 AC Charger', 3);
  assert.ok(hybrid.length > 0);

  const dense = await retrieveDense('wireless router portable wifi', 3);
  if (dense.length > 0) {
    assert.equal(dense[0].retrievalType, 'dense_semantic');
  }

  const sg = await retrieveSubgraph(['B07W8ZVKR7'], { intent: 'compatibility', depth: 2 });
  assert.ok(Array.isArray(sg.nodes));
  assert.ok(Array.isArray(sg.links));
  assert.ok(Array.isArray(sg.triples));
});

test('retrievalBenchmark.json covers expected categories', () => {
  const benchPath = path.join(config.processedDir, 'retrievalBenchmark.json');
  assert.equal(fs.existsSync(benchPath), true);
  const data = JSON.parse(fs.readFileSync(benchPath, 'utf8'));
  assert.equal(data.totalQuestions, 1000);
  const cats = new Set(data.questions.map(q => q.category));
  for (const expected of ['compatibility', 'specification', 'warranty', 'general']) {
    assert.ok(cats.has(expected), `Missing category ${expected}`);
  }
});

test('JWT signing and personalized product search ranking', async () => {
  const token = signToken({ _id: 'user123', email: 'test@example.com', name: 'Test User' });
  assert.ok(typeof token === 'string' && token.split('.').length === 3);

  const nonPers = await personalizedProductSearch({ query: 'dell laptop charger', limit: 5, personalize: false });
  assert.ok(nonPers.items.length > 0);
  assert.equal(nonPers.personalized, false);

  const ownedAsin = nonPers.items[0].parent_asin;
  const pers = await personalizedProductSearch({
    query: 'dell laptop charger',
    overrideHistory: [{ parent_asin: ownedAsin }],
    limit: 5,
    personalize: true,
  });
  assert.equal(pers.personalized, true);
  assert.ok(pers.items[0].scoreBreakdown);

  const prod = getProductByAsin(ownedAsin);
  const compat = assessCompatibilityWithHistory(prod, { hasHistory: false, purchasedProducts: [] });
  assert.equal(compat.state, 'unknown');
});

test('retrievalEval deterministic fact matching, unit normalization, and aggregation', () => {
  assert.equal(normalizeUnitString('65 watts'), '65 w');
  assert.equal(normalizeUnitString('19.5 volts'), '19.5 v');
  assert.equal(normalizeUnitString('12 months'), '1 year');
  assert.equal(normalizeUnitString('one-year'), '1 year');

  // Positive compatibility match
  const posRes = evaluateSingleFact(
    { subjectAsin: 'B07MDFF879', relation: 'COMPATIBLE_WITH', object: 'Dell Latitude E7450', polarity: 'positive' },
    {
      kgFacts: ['B07MDFF879 — compatible with — Dell Latitude E7450 [ASIN: B07MDFF879]'],
      documents: [],
      expectedAsins: ['B07MDFF879'],
    }
  );
  assert.equal(posRes.matched, true);
  assert.equal(posRes.source, 'kg');

  // Negative compatibility must not match positive-only text, and must match INCOMPATIBLE_WITH
  const negRes = evaluateSingleFact(
    { subjectAsin: 'B0822SL7JX', relation: 'INCOMPATIBLE_WITH', object: '13-inch MacBook', polarity: 'negative' },
    {
      kgFacts: ['B0822SL7JX — incompatible with — 13-inch MacBook [ASIN: B0822SL7JX]'],
      documents: [],
      expectedAsins: ['B0822SL7JX'],
    }
  );
  assert.equal(negRes.matched, true);

  // Unit-normalized specification match (65W == 65 watts)
  const specRes = evaluateSingleFact(
    { subjectAsin: 'B07MDFF879', relation: 'HAS_SPECIFICATION', attribute: 'Wattage', value: '65 watts', numeric: '65', unit: 'watts' },
    {
      kgFacts: [],
      documents: [{ id: 'doc1', parent_asin: 'B07MDFF879', text: 'DJW Charger Wattage: 65W output' }],
      expectedAsins: ['B07MDFF879'],
    }
  );
  assert.equal(specRes.matched, true);
  assert.equal(specRes.source, 'doc');

  // Missing ASIN must fail even if keyword matches
  const wrongAsin = evaluateSingleFact(
    { subjectAsin: 'B07MDFF879', relation: 'HAS_SPECIFICATION', attribute: 'Wattage', value: '65 watts', numeric: '65', unit: 'watts' },
    {
      kgFacts: [],
      documents: [{ id: 'doc2', parent_asin: 'B999999999', text: 'Other Charger Wattage: 65W' }],
      expectedAsins: ['B07MDFF879'],
    }
  );
  assert.equal(wrongAsin.matched, false);

  // Aggregation & 0 LLM calls check
  const agg = aggregateRetrievalResults(
    [
      { id: 'Q1', category: 'compatibility', status: 'pass', kgPassed: true, docPassed: false, totalFacts: 1, matchedFacts: 1, latencyMs: 100, validated: false },
      { id: 'Q2', category: 'specification', status: 'fail', kgPassed: false, docPassed: false, totalFacts: 1, matchedFacts: 0, latencyMs: 200, validated: false },
      { id: 'Q3', category: 'warranty', status: 'error', kgPassed: false, docPassed: false, totalFacts: 1, matchedFacts: 0, latencyMs: 300, validated: false },
    ],
    { totalBenchmarkQuestions: 3, validatedCount: 0, kgSources: new Set(['neo4j']), startTime: Date.now() - 500 }
  );
  assert.equal(agg.llmApiCalls, 0);
  assert.equal(agg.successfulRetrievals, 1);
  assert.equal(agg.failedRetrievals, 1);
  assert.equal(agg.infrastructureErrors, 1);
  assert.equal(agg.combinedAccuracy, 33.33);
});

test('analyzeQuery returns entities, intent, and nlpSource with graceful fallback', async () => {
  const res = await analyzeQuery('Which 65W charger is compatible with Dell Latitude E7450?');
  assert.ok(Array.isArray(res.entities));
  assert.ok(Array.isArray(res.entityDetails));
  assert.ok(['compatibility', 'troubleshooting', 'feature', 'warranty', 'general'].includes(res.intent));
  assert.ok(['spacy_bert', 'rule_fallback'].includes(res.nlpSource));
});

test('modelNormalization canonicalizes equivalent models and preserves brand/family boundaries', async () => {
  assert.equal(canonicalizeModel('LATITUDE-E7450', 'Dell', 'Dell Latitude E7450 Laptop'), 'Dell Latitude E7450');
  assert.equal(canonicalizeModel('E7450', '', 'Compatible for Dell Latitude E7450'), 'Dell Latitude E7450');
  assert.equal(canonicalizeModel('Samsung galaxy s7'), 'Samsung Galaxy S7');
  assert.equal(canonicalizeModel('Macbook pro'), 'Apple MacBook Pro');

  const { nameToCanonical } = buildModelAliasMap([
    'LATITUDE-E7450', 'E7450', 'Latitude E7450', 'Dell Latitude E7450',
    'XPS 15', 'XPS15', 'Inspiron 15',
  ]);
  assert.equal(nameToCanonical.get('LATITUDE-E7450'), 'Dell Latitude E7450');
  assert.equal(nameToCanonical.get('E7450'), 'Dell Latitude E7450');
  assert.equal(nameToCanonical.get('XPS15'), 'Dell XPS 15');
  assert.notEqual(nameToCanonical.get('XPS 15'), nameToCanonical.get('Inspiron 15'));

  // Regression: B076DKFYF9 purchase history matches compatible Dell Latitude E7450 accessories
  const laptop = getProductByAsin('B076DKFYF9');
  const charger = getProductByAsin('B07MDFF879');
  const supererCharger = getProductByAsin('B073WB8WJB');
  if (laptop && charger) {
    const compat = assessCompatibilityWithHistory(charger, {
      hasHistory: true,
      purchasedProducts: [{ ...laptop, compat: { compatible: [], incompatible: [], replaces: [], parts: [] } }],
    });
    assert.equal(compat.state, 'compatible');
  }
  if (laptop && supererCharger) {
    const persCharger = await personalizedProductSearch({
      query: 'laptop charger',
      overrideHistory: [{ parent_asin: 'B076DKFYF9' }],
      limit: 4,
      personalize: true,
    });
    assert.ok(persCharger.items.length > 0);
    assert.equal(persCharger.items[0].parent_asin, 'B073WB8WJB');
    assert.equal(persCharger.items[0].compatibilityState, 'compatible');
  }
});
