import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { initEntityCache } from './queryUnderstanding.js';
import { initRetrievalIndex } from './retrieval.js';
import { processQuestion } from './synthesis.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Helper: BLEU-4 Score calculation
function calculateBLEU(reference, candidate) {
  const refTokens = reference.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  const candTokens = candidate.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);

  if (candTokens.length === 0 || refTokens.length === 0) return 0;

  function getNgrams(tokens, n) {
    const ngrams = [];
    for (let i = 0; i <= tokens.length - n; i++) {
      ngrams.push(tokens.slice(i, i + n).join(' '));
    }
    return ngrams;
  }

  let precisions = [];
  for (let n = 1; n <= 4; n++) {
    const candNgrams = getNgrams(candTokens, n);
    const refNgrams = getNgrams(refTokens, n);

    if (candNgrams.length === 0) {
      precisions.push(0);
      continue;
    }

    let matchCount = 0;
    const refMap = new Map();
    for (const ng of refNgrams) refMap.set(ng, (refMap.get(ng) || 0) + 1);

    for (const ng of candNgrams) {
      if (refMap.get(ng) > 0) {
        matchCount++;
        refMap.set(ng, refMap.get(ng) - 1);
      }
    }
    precisions.push(matchCount / candNgrams.length);
  }

  const avgPrecision = precisions.reduce((sum, p) => sum + p, 0) / 4;
  const brevityPenalty = Math.min(1, Math.exp(1 - refTokens.length / candTokens.length));
  return Number((avgPrecision * brevityPenalty).toFixed(3));
}

// Helper: ROUGE-L Score calculation (LCS F1)
function calculateROUGEL(reference, candidate) {
  const refTokens = reference.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);
  const candTokens = candidate.toLowerCase().replace(/[^a-z0-9 ]/g, '').split(/\s+/).filter(Boolean);

  const m = refTokens.length;
  const n = candTokens.length;
  if (m === 0 || n === 0) return 0;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      if (refTokens[i - 1] === candTokens[j - 1]) {
        dp[i][j] = dp[i - 1][j - 1] + 1;
      } else {
        dp[i][j] = Math.max(dp[i - 1][j], dp[i][j - 1]);
      }
    }
  }

  const lcs = dp[m][n];
  const recall = lcs / m;
  const precision = lcs / n;
  if (recall + precision === 0) return 0;
  const f1 = (2 * recall * precision) / (recall + precision);
  return Number(f1.toFixed(3));
}

// Check factual accuracy
function checkAccuracy(testQ, answer) {
  const ansLower = answer.toLowerCase();
  const kwLower = testQ.keyword.toLowerCase();

  const kwPresent = ansLower.includes(kwLower);

  if (testQ.mustNotContain) {
    const notVal = testQ.mustNotContain.toLowerCase();
    if (ansLower.includes(notVal) && !ansLower.includes('not ' + notVal) && !ansLower.includes('incompatible')) {
      return false;
    }
  }

  return kwPresent;
}

export async function runEvaluation() {
  await initEntityCache();
  await initRetrievalIndex();

  const testQuestionsPath = path.join(__dirname, 'data', 'testQuestions.json');
  const testQuestions = JSON.parse(fs.readFileSync(testQuestionsPath, 'utf8'));

  const methods = ['ours', 'llm_only', 'standard_rag', 'kg_only', 'hybrid'];
  const summary = [];

  console.log(`\n🧪 Running evaluation on ${testQuestions.length} benchmark questions across 5 methods...\n`);

  for (const method of methods) {
    let correctCount = 0;
    let totalBleu = 0;
    let totalRouge = 0;
    let totalTime = 0;

    for (const qObj of testQuestions) {
      const res = await processQuestion(qObj.question, method);
      
      const isAccurate = checkAccuracy(qObj, res.answer);
      if (isAccurate) correctCount++;

      const bleu = calculateBLEU(qObj.reference, res.answer);
      const rouge = calculateROUGEL(qObj.reference, res.answer);

      totalBleu += bleu;
      totalRouge += rouge;
      totalTime += res.timeMs;
    }

    const total = testQuestions.length;
    const accuracy = Number(((correctCount / total) * 100).toFixed(1));
    const avgBleu = Number((totalBleu / total).toFixed(3));
    const avgRouge = Number((totalRouge / total).toFixed(3));
    const avgTime = Math.round(totalTime / total);

    summary.push({
      Method: method,
      'Accuracy (%)': accuracy,
      'BLEU-4': avgBleu,
      'ROUGE-L': avgRouge,
      'Time (ms)': avgTime,
    });
  }

  console.table(summary);
  return summary;
}

// If executed directly via `node server/evaluate.js`
if (process.argv[1].endsWith('evaluate.js')) {
  runEvaluation().then(() => {
    process.exit(0);
  });
}
