import fs from 'fs';
import path from 'path';
import { config } from './config.js';
import { initEntityCache, analyzeQuery } from './queryUnderstanding.js';
import { initRetrievalIndex, parallelRetrieve, getRetrievalStatus } from './retrieval.js';
import { normalizeIdentifier } from './preprocess.js';

const RESULTS_PATH = path.join(config.dataDir, 'retrievalEvalResults.json');
const CHECKPOINT_PATH = path.join(config.dataDir, 'retrievalEvalCheckpoint.json');
const BENCHMARK_PATH = path.join(config.processedDir, 'retrievalBenchmark.json');

let evalState = {
  running: false,
  completed: 0,
  total: 0,
  startedAt: null,
  elapsedMs: 0,
  lastError: null,
};

export function getRetrievalEvalStatus() {
  return {
    ...evalState,
    elapsedMs: evalState.running && evalState.startedAt ? Date.now() - evalState.startedAt : evalState.elapsedMs,
  };
}

export function getSavedRetrievalEvalResults() {
  if (!fs.existsSync(RESULTS_PATH)) return null;
  try {
    return JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8'));
  } catch {
    return null;
  }
}

export function normalizeUnitString(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/\bwatts?\b/g, 'w')
    .replace(/\bvolts?\b/g, 'v')
    .replace(/\bamps?|amperes?\b/g, 'a')
    .replace(/\binches?\b/g, 'in')
    .replace(/\bfeet\b/g, 'ft')
    .replace(/\bpounds?\b/g, 'lb')
    .replace(/\bounces?\b/g, 'oz')
    .replace(/\b12\s*[-\s]?\s*months?\b/g, '1 year')
    .replace(/\bone[-\s]?year\b/g, '1 year')
    .replace(/\btwo[-\s]?years?\b/g, '2 years')
    .replace(/\bthree[-\s]?years?\b/g, '3 years')
    .replace(/\bfive[-\s]?years?\b/g, '5 years')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRx(s) {
  return s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

function textContainsNormalizedTarget(haystack, target) {
  if (!haystack || !target) return false;
  const hNorm = normalizeUnitString(haystack);
  const tNorm = normalizeUnitString(target);
  if (hNorm.includes(tNorm)) return true;

  const tId = normalizeIdentifier(target);
  if (tId.length >= 4 && normalizeIdentifier(haystack).includes(tId)) return true;

  // Token overlap for multi-word model names (e.g. "Dell Latitude E7450")
  const tokens = tNorm.split(/[^a-z0-9]+/).filter(t => t.length >= 2);
  if (tokens.length >= 2) {
    return tokens.every(tok => hNorm.includes(tok));
  }
  return false;
}

function hasAsinOrProductEvidence(text, expectedAsins, expectedEntities = []) {
  const lower = String(text || '').toLowerCase();
  for (const asin of expectedAsins || []) {
    if (lower.includes(String(asin).toLowerCase())) return true;
  }
  for (const ent of expectedEntities || []) {
    if (String(ent).length >= 5 && lower.includes(String(ent).toLowerCase())) return true;
  }
  return false;
}

/**
 * Deterministically evaluates a single required fact against retrieved KG facts and documents.
 */
export function evaluateSingleFact(fact, { kgFacts, documents, expectedAsins }) {
  const kgText = (kgFacts || []).join('\n');
  const docText = (documents || [])
    .map(d => `[ASIN: ${d.parent_asin || d.id || ''}] ${d.text || ''}`)
    .join('\n');

  const kgHasAsin = hasAsinOrProductEvidence(kgText, expectedAsins);
  const docHasAsin = hasAsinOrProductEvidence(docText, expectedAsins);

  const checkCorpus = (corpusText, hasAsin) => {
    if (!corpusText || !hasAsin) return { matched: false, contradicted: false };
    const normCorpus = normalizeUnitString(corpusText);
    const rel = fact.relation;

    if (rel === 'INCOMPATIBLE_WITH' || fact.polarity === 'negative') {
      const hasTarget = textContainsNormalizedTarget(corpusText, fact.object);
      const hasNeg = /\b(?:incompatible_with|not compatible|incompatible|does not fit|doesn't fit|won't fit|will not fit|not for use with)\b/i.test(corpusText);
      return { matched: hasTarget && hasNeg, contradicted: false };
    }

    if (rel === 'COMPATIBLE_WITH' || fact.polarity === 'positive') {
      const hasTarget = textContainsNormalizedTarget(corpusText, fact.object);
      if (!hasTarget) return { matched: false, contradicted: false };

      const targetRx = escapeRx(normalizeUnitString(fact.object).split(' ')[0]);
      const negNearTarget = new RegExp(`(?:incompatible_with|not compatible|incompatible|does not fit|won't fit)[^\\n.]{0,50}${targetRx}`, 'i');
      if (negNearTarget.test(normCorpus)) {
        return { matched: false, contradicted: true };
      }
      return { matched: true, contradicted: false };
    }

    if (rel === 'HAS_SPECIFICATION') {
      const attrNorm = normalizeUnitString(fact.attribute || '');
      const valNorm = normalizeUnitString(fact.value || '');
      if (!valNorm) return { matched: false, contradicted: false };

      if (fact.numeric && fact.unit) {
        const unitShort = normalizeUnitString(fact.unit);
        const numUnitRx = new RegExp(`\\b${escapeRx(fact.numeric)}\\s*${escapeRx(unitShort)}\\b`, 'i');
        const matched = numUnitRx.test(normCorpus) || normCorpus.includes(valNorm);
        return { matched, contradicted: false };
      }

      const matched = normCorpus.includes(valNorm) && (!attrNorm || normCorpus.includes(attrNorm.split(' ')[0]));
      return { matched, contradicted: false };
    }

    if (rel === 'HAS_WARRANTY') {
      const valNorm = normalizeUnitString(fact.value || fact.object || '');
      const hasWarrantyWord = /\b(?:warranty|has_warranty|guarantee)\b/i.test(normCorpus);
      const hasVal = valNorm ? normCorpus.includes(valNorm) : hasWarrantyWord;
      return { matched: hasWarrantyWord && hasVal, contradicted: false };
    }

    if (rel === 'HAS_BRAND' || rel === 'BELONGS_TO' || rel === 'HAS_ISSUE') {
      const objNorm = normalizeUnitString(fact.object || '');
      return { matched: objNorm ? textContainsNormalizedTarget(normCorpus, objNorm) : false, contradicted: false };
    }

    return { matched: textContainsNormalizedTarget(normCorpus, fact.object || ''), contradicted: false };
  };

  const kgRes = checkCorpus(kgText, kgHasAsin);
  const docRes = checkCorpus(docText, docHasAsin);

  let source = 'missing';
  if (kgRes.matched && docRes.matched) source = 'both';
  else if (kgRes.matched) source = 'kg';
  else if (docRes.matched) source = 'doc';

  return {
    fact,
    matched: kgRes.matched || docRes.matched,
    kgMatched: kgRes.matched,
    docMatched: docRes.matched,
    contradicted: kgRes.contradicted || docRes.contradicted,
    source,
  };
}

function percentile(sortedArr, p) {
  if (!sortedArr.length) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.floor((p / 100) * sortedArr.length));
  return sortedArr[idx];
}

export function aggregateRetrievalResults(itemResults, { totalBenchmarkQuestions, validatedCount, kgSources, startTime }) {
  const evaluated = itemResults.length;
  const infraErrors = itemResults.filter(r => r.status === 'error').length;
  const successful = itemResults.filter(r => r.status === 'pass').length;
  const failed = itemResults.filter(r => r.status === 'fail').length;

  const kgPassed = itemResults.filter(r => r.kgPassed).length;
  const docPassed = itemResults.filter(r => r.docPassed).length;

  const totalFacts = itemResults.reduce((s, r) => s + (r.totalFacts || 0), 0);
  const matchedFacts = itemResults.reduce((s, r) => s + (r.matchedFacts || 0), 0);

  const latencies = itemResults.map(r => r.latencyMs || 0).sort((a, b) => a - b);
  const avgLatencyMs = evaluated > 0 ? Math.round(latencies.reduce((a, b) => a + b, 0) / evaluated) : 0;
  const medianLatencyMs = Math.round(percentile(latencies, 50));
  const p95LatencyMs = Math.round(percentile(latencies, 95));

  const denom = evaluated || 1;
  const combinedAccuracy = Number(((successful / denom) * 100).toFixed(2));
  const kgAccuracy = Number(((kgPassed / denom) * 100).toFixed(2));
  const docAccuracy = Number(((docPassed / denom) * 100).toFixed(2));
  const requiredFactRecall = totalFacts > 0 ? Number((matchedFacts / totalFacts).toFixed(4)) : 0;

  const categories = ['compatibility', 'specification', 'general', 'warranty', 'troubleshooting'];
  const categoryStats = categories.map(cat => {
    const rows = itemResults.filter(r => r.category === cat);
    const pass = rows.filter(r => r.status === 'pass').length;
    const fail = rows.filter(r => r.status === 'fail').length;
    const err = rows.filter(r => r.status === 'error').length;
    const cFacts = rows.reduce((s, r) => s + (r.totalFacts || 0), 0);
    const cMatched = rows.reduce((s, r) => s + (r.matchedFacts || 0), 0);
    return {
      category: cat,
      total: rows.length,
      passed: pass,
      failed: fail,
      errors: err,
      accuracy: rows.length > 0 ? Number(((pass / rows.length) * 100).toFixed(2)) : 0,
      factRecall: cFacts > 0 ? Number((cMatched / cFacts).toFixed(4)) : 0,
    };
  });

  const validatedRows = itemResults.filter(r => r.validated);
  const provisionalRows = itemResults.filter(r => !r.validated);

  return {
    generatedAt: new Date().toISOString(),
    elapsedMs: Date.now() - startTime,
    totalBenchmarkQuestions,
    evaluatedQuestions: evaluated,
    successfulRetrievals: successful,
    failedRetrievals: failed,
    infrastructureErrors: infraErrors,
    combinedAccuracy,
    kgAccuracy,
    docAccuracy,
    requiredFactRecall,
    totalRequiredFacts: totalFacts,
    matchedRequiredFacts: matchedFacts,
    avgLatencyMs,
    medianLatencyMs,
    p95LatencyMs,
    llmApiCalls: 0,
    graphRetrievalSources: Array.from(kgSources),
    validatedSummary: {
      count: validatedRows.length,
      passed: validatedRows.filter(r => r.status === 'pass').length,
      accuracy: validatedRows.length > 0 ? Number(((validatedRows.filter(r => r.status === 'pass').length / validatedRows.length) * 100).toFixed(2)) : null,
    },
    provisionalSummary: {
      count: provisionalRows.length,
      passed: provisionalRows.filter(r => r.status === 'pass').length,
      accuracy: provisionalRows.length > 0 ? Number(((provisionalRows.filter(r => r.status === 'pass').length / provisionalRows.length) * 100).toFixed(2)) : 0,
    },
    categoryStats,
    retrievalConfig: {
      kgDepth: config.retrieval.kgDepth,
      kgMaxNodes: config.retrieval.kgMaxNodes,
      kgMaxFacts: config.retrieval.kgMaxFacts,
      hybridFusion: config.retrieval.hybridFusion,
      embeddingModel: config.embedding.model,
    },
    results: itemResults,
  };
}

export async function runRetrievalEvaluation({
  sampleSize = 1000,
  concurrency = 4,
  force = false,
  resume = true,
} = {}) {
  if (evalState.running) {
    throw new Error('Retrieval evaluation is already running.');
  }
  if (!fs.existsSync(BENCHMARK_PATH)) {
    throw new Error('Benchmark file retrievalBenchmark.json not found. Run `npm run retrieval:gen` first.');
  }

  const benchmark = JSON.parse(fs.readFileSync(BENCHMARK_PATH, 'utf8'));
  const targetQuestions = benchmark.questions.slice(0, sampleSize);

  if (!force && fs.existsSync(RESULTS_PATH)) {
    try {
      const cached = JSON.parse(fs.readFileSync(RESULTS_PATH, 'utf8'));
      if (
        cached.benchmarkChecksum === benchmark.checksum &&
        cached.evaluatedQuestions === targetQuestions.length &&
        cached.llmApiCalls === 0
      ) {
        return cached;
      }
    } catch {
      // rerun
    }
  }

  const startTime = Date.now();
  evalState = {
    running: true,
    completed: 0,
    total: targetQuestions.length,
    startedAt: startTime,
    elapsedMs: 0,
    lastError: null,
  };

  try {
    await initEntityCache();
    await initRetrievalIndex();

    const completedMap = new Map();
    if (!force && resume && fs.existsSync(CHECKPOINT_PATH)) {
      try {
        const cp = JSON.parse(fs.readFileSync(CHECKPOINT_PATH, 'utf8'));
        if (cp.benchmarkChecksum === benchmark.checksum && Array.isArray(cp.results)) {
          cp.results.forEach(r => completedMap.set(r.id, r));
          evalState.completed = completedMap.size;
        }
      } catch {
        // ignore corrupt checkpoint
      }
    }

    const pending = targetQuestions.filter(q => !completedMap.has(q.id));
    const kgSources = new Set();

    for (let i = 0; i < pending.length; i += concurrency) {
      const batch = pending.slice(i, i + concurrency);
      const batchOut = await Promise.all(
        batch.map(async qItem => {
          const t0 = Date.now();
          try {
            const qAnalysis = await analyzeQuery(qItem.question);
            const entities = qAnalysis.entities;
            const intent = qAnalysis.intent;
            const retrieved = await parallelRetrieve(qItem.question, entities, {
              topKDocs: 4,
              intent,
            });

            const kgFacts = retrieved.subgraph?.triples || [];
            const documents = retrieved.documents || [];
            kgSources.add(retrieved.subgraph?.source || 'unknown');

            const factEvals = (qItem.requiredFacts || []).map(f =>
              evaluateSingleFact(f, {
                kgFacts,
                documents,
                expectedAsins: qItem.expectedAsins || [],
              })
            );

            const hasContradiction = factEvals.some(fe => fe.contradicted);
            const allMatched = factEvals.length > 0 && factEvals.every(fe => fe.matched) && !hasContradiction;
            const kgPassed = factEvals.length > 0 && factEvals.every(fe => fe.kgMatched) && !hasContradiction;
            const docPassed = factEvals.length > 0 && factEvals.every(fe => fe.docMatched) && !hasContradiction;

            const sourcesUsed = Array.from(new Set(factEvals.map(fe => fe.source).filter(s => s !== 'missing')));

            return {
              id: qItem.id,
              question: qItem.question,
              category: qItem.category,
              validated: Boolean(qItem.validated),
              status: allMatched ? 'pass' : 'fail',
              kgPassed,
              docPassed,
              totalFacts: factEvals.length,
              matchedFacts: factEvals.filter(fe => fe.matched).length,
              expectedFacts: (qItem.requiredFacts || []).map(f => `${f.subjectAsin} ${f.relation} ${f.object}`),
              retrievedFacts: kgFacts.slice(0, 8),
              missingFacts: factEvals.filter(fe => !fe.matched).map(fe => `${fe.fact.subjectAsin} ${fe.fact.relation} ${fe.fact.object}`),
              contradictoryFacts: factEvals.filter(fe => fe.contradicted).map(fe => `${fe.fact.subjectAsin} ${fe.fact.relation} ${fe.fact.object}`),
              retrievalSource: sourcesUsed.length > 0 ? sourcesUsed.join('+') : 'none',
              kgSource: retrieved.subgraph?.source || 'unknown',
              subgraphNodesCount: retrieved.subgraph?.nodes?.length || 0,
              documentsCount: documents.length,
              topDocs: documents.slice(0, 2).map(d => ({ id: d.id, asin: d.parent_asin, score: d.score, text: d.text.slice(0, 220) })),
              latencyMs: Date.now() - t0,
              error: null,
            };
          } catch (err) {
            return {
              id: qItem.id,
              question: qItem.question,
              category: qItem.category,
              validated: Boolean(qItem.validated),
              status: 'error',
              kgPassed: false,
              docPassed: false,
              totalFacts: (qItem.requiredFacts || []).length,
              matchedFacts: 0,
              expectedFacts: (qItem.requiredFacts || []).map(f => `${f.subjectAsin} ${f.relation} ${f.object}`),
              retrievedFacts: [],
              missingFacts: [],
              contradictoryFacts: [],
              retrievalSource: 'error',
              kgSource: 'error',
              latencyMs: Date.now() - t0,
              error: err.message,
            };
          }
        })
      );

      for (const res of batchOut) {
        completedMap.set(res.id, res);
      }
      evalState.completed = completedMap.size;
      evalState.elapsedMs = Date.now() - startTime;

      if (evalState.completed % 50 === 0 || i + concurrency >= pending.length) {
        fs.writeFileSync(
          CHECKPOINT_PATH,
          JSON.stringify({ benchmarkChecksum: benchmark.checksum, results: Array.from(completedMap.values()) })
        );
      }
    }

    const orderedResults = targetQuestions.map(q => completedMap.get(q.id)).filter(Boolean);
    const report = aggregateRetrievalResults(orderedResults, {
      totalBenchmarkQuestions: benchmark.totalQuestions,
      validatedCount: benchmark.validatedCount || 0,
      kgSources,
      startTime,
    });
    report.benchmarkChecksum = benchmark.checksum;
    report.retrievalStatus = getRetrievalStatus();

    fs.writeFileSync(RESULTS_PATH, JSON.stringify(report, null, 2));
    if (fs.existsSync(CHECKPOINT_PATH)) fs.unlinkSync(CHECKPOINT_PATH);

    return report;
  } catch (err) {
    evalState.lastError = err.message;
    throw err;
  } finally {
    evalState.running = false;
    evalState.elapsedMs = Date.now() - startTime;
  }
}

export function exportRetrievalEvalCsv(report) {
  const header = ['ID', 'Category', 'Status', 'RetrievalSource', 'KGSource', 'MatchedFacts', 'TotalFacts', 'LatencyMs', 'Validated', 'Question'];
  const lines = [header.join(',')];
  for (const r of report.results || []) {
    const esc = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    lines.push([
      esc(r.id),
      esc(r.category),
      esc(r.status),
      esc(r.retrievalSource),
      esc(r.kgSource),
      r.matchedFacts,
      r.totalFacts,
      r.latencyMs,
      r.validated,
      esc(r.question),
    ].join(','));
  }
  return lines.join('\n');
}

if (process.argv[1] && process.argv[1].endsWith('retrievalEval.js')) {
  const sampleArg = process.argv.find(a => a.startsWith('--sample='));
  const concArg = process.argv.find(a => a.startsWith('--concurrency='));
  const force = process.argv.includes('--force');
  const sampleSize = sampleArg ? Number.parseInt(sampleArg.split('=')[1], 10) : 1000;
  const concurrency = concArg ? Number.parseInt(concArg.split('=')[1], 10) : 4;

  runRetrievalEvaluation({ sampleSize, concurrency, force })
    .then(report => {
      console.log('\n=== Graph RAG Retrieval-Only Evaluation Summary ===');
      console.log({
        evaluatedQuestions: report.evaluatedQuestions,
        successfulRetrievals: report.successfulRetrievals,
        failedRetrievals: report.failedRetrievals,
        infrastructureErrors: report.infrastructureErrors,
        combinedAccuracy: `${report.combinedAccuracy}%`,
        kgAccuracy: `${report.kgAccuracy}%`,
        docAccuracy: `${report.docAccuracy}%`,
        requiredFactRecall: report.requiredFactRecall,
        avgLatencyMs: report.avgLatencyMs,
        medianLatencyMs: report.medianLatencyMs,
        p95LatencyMs: report.p95LatencyMs,
        llmApiCalls: report.llmApiCalls,
        graphRetrievalSources: report.graphRetrievalSources,
      });
      console.table(report.categoryStats);
      process.exit(0);
    })
    .catch(err => {
      console.error('[retrievalEval] Failed:', err);
      process.exit(1);
    });
}
