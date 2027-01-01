import express from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';

import { config, validateEnv } from './config.js';
import { verifyConnectivity } from './neo4j.js';
import { connectMongo, getMongoStatus } from './db/mongo.js';
import { initCatalogStore } from './catalogStore.js';
import { initEntityCache } from './queryUnderstanding.js';
import { initRetrievalIndex, getRetrievalStatus } from './retrieval.js';
import { processQuestion } from './synthesis.js';
import {
  runRetrievalEvaluation,
  getRetrievalEvalStatus,
  getSavedRetrievalEvalResults,
  exportRetrievalEvalCsv,
} from './retrievalEval.js';
import { getLLMStatus } from './llm.js';
import { optionalAuth } from './middleware/auth.js';

import authRoutes from './routes/auth.js';
import catalogRoutes from './routes/catalog.js';
import cartRoutes from './routes/cart.js';
import orderRoutes from './routes/orders.js';

const feedbackFile = path.join(config.dataDir, 'feedback.json');

const app = express();
app.use(cors());
app.use(express.json());

let feedbackList = [];
if (fs.existsSync(feedbackFile)) {
  try {
    feedbackList = JSON.parse(fs.readFileSync(feedbackFile, 'utf8'));
  } catch {
    feedbackList = [];
  }
}

async function initServer() {
  console.log('⚡ Initializing graph-rag Server...');
  const envCheck = validateEnv();
  envCheck.warnings.forEach(w => console.warn(`⚠️ [config] ${w}`));

  initCatalogStore();
  await connectMongo();

  const neo4jStatus = await verifyConnectivity();
  if (neo4jStatus.ok) {
    console.log('✅ Neo4j Aura connectivity verified.');
  } else {
    console.warn(`⚠️ ${neo4jStatus.error} (Local processed KG fallback remains active.)`);
  }

  await initEntityCache();
  await initRetrievalIndex();
  console.log('✅ Server indexes ready.');
}

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    dataMode: config.dataMode,
    mongo: getMongoStatus(),
    llm: getLLMStatus(),
    retrieval: getRetrievalStatus(),
  });
});

// Customer Auth, Storefront Catalog, Cart & Simulated Orders
app.use('/api/auth', authRoutes);
app.use('/api', catalogRoutes);
app.use('/api/cart', cartRoutes);
app.use('/api/orders', orderRoutes);

// Personalized & Research QA Endpoint
app.post('/api/ask', optionalAuth, async (req, res) => {
  try {
    const { question, method } = req.body || {};
    if (!question || typeof question !== 'string' || !question.trim()) {
      return res.status(400).json({ error: 'Question string is required' });
    }

    const allowedMethods = new Set(['ours', 'llm_only', 'standard_rag', 'kg_only', 'hybrid']);
    const selectedMethod = allowedMethods.has(method) ? method : 'ours';
    const result = await processQuestion(question.trim(), selectedMethod, {
      userId: req.user?.id || null,
    });
    res.json(result);
  } catch (err) {
    console.error('Error in /api/ask:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

app.post('/api/feedback', (req, res) => {
  try {
    const { question, method, rating } = req.body || {};
    if (!question || typeof question !== 'string') {
      return res.status(400).json({ error: 'Question string is required' });
    }

    const entry = {
      id: Date.now(),
      question,
      method: method || 'ours',
      rating: rating === 1 || rating === '1' ? 1 : 0,
      timestamp: new Date().toISOString(),
    };

    feedbackList.push(entry);
    fs.writeFileSync(feedbackFile, JSON.stringify(feedbackList, null, 2));

    res.json({ success: true, message: 'Feedback recorded', feedback: entry });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/stats', (req, res) => {
  const total = feedbackList.length;
  const positive = feedbackList.filter(f => f.rating === 1).length;
  const satisfactionPercent = total > 0 ? Number(((positive / total) * 100).toFixed(1)) : 100;

  res.json({
    satisfactionPercent,
    totalFeedback: total,
    positiveCount: positive,
  });
});

app.get('/api/evaluate/retrieval', (req, res) => {
  const saved = getSavedRetrievalEvalResults();
  const status = getRetrievalEvalStatus();
  res.json({ status, report: saved });
});

app.get('/api/evaluate/retrieval/status', (req, res) => {
  res.json(getRetrievalEvalStatus());
});

app.post('/api/evaluate/retrieval/run', async (req, res) => {
  const status = getRetrievalEvalStatus();
  if (status.running) {
    return res.status(409).json({ error: 'Retrieval evaluation is already running.', status });
  }

  const sampleSize = Math.min(1000, Math.max(1, Number.parseInt(req.body?.sampleSize ?? 1000, 10) || 1000));
  const concurrency = Math.min(8, Math.max(1, Number.parseInt(req.body?.concurrency ?? 4, 10) || 4));
  const force = Boolean(req.body?.force);

  // Start asynchronously so client can poll /api/evaluate/retrieval/status
  runRetrievalEvaluation({ sampleSize, concurrency, force }).catch(err => {
    console.error('Background retrieval evaluation failed:', err);
  });

  res.status(202).json({ started: true, sampleSize, concurrency });
});

app.get('/api/evaluate/retrieval/export', (req, res) => {
  const saved = getSavedRetrievalEvalResults();
  if (!saved) {
    return res.status(404).json({ error: 'No saved retrieval evaluation results found.' });
  }
  const format = (req.query.format || 'json').toString().toLowerCase();
  if (format === 'csv') {
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', 'attachment; filename="retrievalEvalResults.csv"');
    return res.send(exportRetrievalEvalCsv(saved));
  }
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', 'attachment; filename="retrievalEvalResults.json"');
  return res.send(JSON.stringify(saved, null, 2));
});

const PORT = config.port;
app.listen(PORT, async () => {
  await initServer();
  console.log(`🚀 graph-rag Server listening on http://localhost:${PORT}`);
});
