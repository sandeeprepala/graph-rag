import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

import { initEntityCache } from './queryUnderstanding.js';
import { initRetrievalIndex } from './retrieval.js';
import { processQuestion } from './synthesis.js';
import { runEvaluation } from './evaluate.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const feedbackFile = path.join(__dirname, 'data', 'feedback.json');

const app = express();
app.use(cors());
app.use(express.json());

// In-memory feedback storage initialized from disk
let feedbackList = [];
if (fs.existsSync(feedbackFile)) {
  try {
    feedbackList = JSON.parse(fs.readFileSync(feedbackFile, 'utf8'));
  } catch (e) {
    feedbackList = [];
  }
}

// Initialize Indexes on Startup
async function initServer() {
  console.log('⚡ Initializing KG-RAG Server...');
  await initEntityCache();
  await initRetrievalIndex();
  console.log('✅ Server indexes ready.');
}

// POST /api/ask
app.post('/api/ask', async (req, res) => {
  try {
    const { question, method } = req.body;
    if (!question || typeof question !== 'string') {
      return res.status(400).json({ error: 'Question string is required' });
    }

    const selectedMethod = method || 'ours';
    const result = await processQuestion(question, selectedMethod);
    res.json(result);
  } catch (err) {
    console.error('Error in /api/ask:', err);
    res.status(500).json({ error: err.message || 'Internal server error' });
  }
});

// POST /api/feedback
app.post('/api/feedback', (req, res) => {
  try {
    const { question, method, rating } = req.body; // rating: 1 or 0
    const entry = {
      id: Date.now(),
      question,
      method,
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

// GET /api/stats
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

// GET /api/evaluate
app.get('/api/evaluate', async (req, res) => {
  try {
    const results = await runEvaluation();
    res.json(results);
  } catch (err) {
    console.error('Error in /api/evaluate:', err);
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, async () => {
  await initServer();
  console.log(`🚀 KG-RAG E-Commerce Server listening on http://localhost:${PORT}`);
});
