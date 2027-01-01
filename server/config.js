import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const SERVER_DIR = __dirname;
export const REPO_ROOT = path.resolve(__dirname, '..');

// Load server/.env first, then root .env (existing values take precedence)
dotenv.config({ path: path.join(SERVER_DIR, '.env') });
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

function parseIntEnv(name, defaultValue, min = 1) {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return defaultValue;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed >= min ? parsed : defaultValue;
}

function parseFloatEnv(name, defaultValue) {
  const raw = process.env[name];
  if (raw == null || raw.trim() === '') return defaultValue;
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : defaultValue;
}

export function resolveRepoPath(targetPath) {
  if (!targetPath) return null;
  const cleaned = targetPath.trim().replace(/^["']|["']$/g, '');
  return path.isAbsolute(cleaned) ? cleaned : path.resolve(REPO_ROOT, cleaned);
}

export const config = {
  port: parseIntEnv('PORT', 5000, 1),
  dataMode: (process.env.DATA_MODE || 'real').trim().toLowerCase(),
  datasetPath: resolveRepoPath(process.env.DATASET_PATH || './dataset/meta_Electronics.jsonl'),
  reviewsPath: resolveRepoPath(process.env.REVIEWS_PATH || './dataset/Electronics.jsonl'),
  maxProducts: parseIntEnv('MAX_PRODUCTS', 2000, 1),
  maxReviewsPerProduct: parseIntEnv('MAX_REVIEWS_PER_PRODUCT', 10, 0),
  processedDir: path.join(SERVER_DIR, 'data', 'processed'),
  dataDir: path.join(SERVER_DIR, 'data'),

  neo4j: {
    uri: process.env.NEO4J_URI?.trim() || '',
    user: (process.env.NEO4J_USER || process.env.NEO4J_USERNAME)?.trim() || '',
    password: process.env.NEO4J_PASSWORD?.trim() || '',
    database: process.env.NEO4J_DATABASE?.trim() || 'neo4j',
  },

  llm: {
    provider: (process.env.LLM_PROVIDER || 'gemini').trim().toLowerCase(),
    geminiKey: process.env.GEMINI_API_KEY?.trim() || '',
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    openaiKey: process.env.OPENAI_API_KEY?.trim() || '',
    openaiModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
  },

  embedding: {
    provider: (process.env.EMBEDDING_PROVIDER || 'local').trim().toLowerCase(),
    model: process.env.EMBEDDING_MODEL?.trim() || 'Xenova/all-MiniLM-L6-v2',
  },

  retrieval: {
    kgDepth: parseIntEnv('KG_TRAVERSAL_DEPTH', 2, 1),
    kgMaxNodes: parseIntEnv('KG_MAX_NODES', 35, 5),
    kgMaxFacts: parseIntEnv('KG_MAX_FACTS', 40, 5),
    kgBatchSize: parseIntEnv('KG_BATCH_SIZE', 200, 10),
    hybridFusion: (process.env.HYBRID_FUSION || 'weighted').trim().toLowerCase(),
    sparseWeight: parseFloatEnv('HYBRID_SPARSE_WEIGHT', 0.5),
    denseWeight: parseFloatEnv('HYBRID_DENSE_WEIGHT', 0.5),
  },

  evaluation: {
    sampleSize: parseIntEnv('EVAL_SAMPLE_SIZE', 100, 1),
    concurrency: parseIntEnv('EVAL_CONCURRENCY', 2, 1),
  },

  nlpService: {
    url: (process.env.NLP_SERVICE_URL || 'http://127.0.0.1:8000').trim().replace(/\/+$/, ''),
    timeoutMs: parseIntEnv('NLP_TIMEOUT_MS', 2500, 200),
  },

  mongo: {
    uri: process.env.MONGODB_URI?.trim() || '',
    dbName: process.env.MONGODB_DB_NAME?.trim() || 'graph_rag',
  },

  auth: {
    jwtSecret: process.env.JWT_SECRET?.trim() || 'dev-insecure-jwt-secret-change-in-env',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || '7d',
  },

  personalization: {
    wQuery: parseFloatEnv('RANK_W_QUERY', 0.55),
    wCompat: parseFloatEnv('RANK_W_COMPAT', 0.25),
    wHistory: parseFloatEnv('RANK_W_HISTORY', 0.10),
    wBrand: parseFloatEnv('RANK_W_BRAND', 0.05),
    wQuality: parseFloatEnv('RANK_W_QUALITY', 0.05),
  },
};

export function validateEnv({ requireNeo4j = false } = {}) {
  const warnings = [];
  const errors = [];

  if (requireNeo4j) {
    if (!config.neo4j.uri) errors.push('NEO4J_URI is missing');
    if (!config.neo4j.user) errors.push('NEO4J_USER is missing');
    if (!config.neo4j.password) errors.push('NEO4J_PASSWORD is missing');
  }

  if (config.dataMode === 'real' && !fs.existsSync(config.datasetPath) && !fs.existsSync(path.join(config.processedDir, 'products.json'))) {
    warnings.push(`Dataset not found at ${config.datasetPath} and no processed data exists yet.`);
  }

  const hasGemini = config.llm.geminiKey && !config.llm.geminiKey.includes('your_gemini');
  const hasOpenAI = config.llm.openaiKey && !config.llm.openaiKey.includes('your_openai');
  if (!hasGemini && !hasOpenAI) {
    warnings.push('No valid GEMINI_API_KEY or OPENAI_API_KEY configured; LLM calls will use rule-based fallback synthesis.');
  }

  return { valid: errors.length === 0, errors, warnings };
}
