import fs from 'fs';
import path from 'path';
import { config } from './config.js';
import { runCypher, isNeo4jConfigured } from './neo4j.js';
import { normalizeBrand, normalizeIdentifier } from './preprocess.js';
import { canonicalizeModel, cleanModelSpacing } from './modelNormalization.js';

let entityCache = {
  products: [],
  brands: [],
  models: [],
  parts: [],
  connectors: [],
  protocols: [],
  features: [],
  issues: [],
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'your', 'are', 'was',
  'will', 'have', 'has', 'can', 'does', 'what', 'which', 'how', 'when', 'where',
  'is', 'it', 'in', 'on', 'to', 'of', 'a', 'an', 'by', 'or', 'pack', 'set',
]);

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, ' ')
    .split(/\s+/)
    .filter(t => t.length >= 2 && !STOP_WORDS.has(t));
}

function loadLocalEntityFallback() {
  const processedEntitiesPath = path.join(config.processedDir, 'entities.json');
  if (config.dataMode !== 'demo' && fs.existsSync(processedEntitiesPath)) {
    const raw = JSON.parse(fs.readFileSync(processedEntitiesPath, 'utf8'));
    entityCache = {
      products: (raw.products || []).map(p => ({
        name: p.name,
        title: p.title || p.name,
        parent_asin: p.parent_asin,
        model_number: p.model_number,
        tokens: tokenize(p.title || p.name),
      })),
      brands: (raw.brands || []).map(name => ({ name, lower: name.toLowerCase() })),
      models: (raw.models || []).map(name => ({ name, norm: normalizeIdentifier(name), lower: name.toLowerCase() })),
      parts: (raw.parts || []).map(name => ({ name, norm: normalizeIdentifier(name) })),
      connectors: (raw.connectors || []).map(name => ({ name, lower: name.toLowerCase() })),
      protocols: (raw.protocols || []).map(name => ({ name, lower: name.toLowerCase() })),
      features: (raw.features || []).map(name => ({ name, tokens: tokenize(name) })),
      issues: (raw.issues || []).map(name => ({ name, tokens: tokenize(name) })),
    };
    return true;
  }

  const demoProductsPath = path.join(config.dataDir, 'products.json');
  if (fs.existsSync(demoProductsPath)) {
    const products = JSON.parse(fs.readFileSync(demoProductsPath, 'utf8'));
    const featureSet = new Set();
    for (const p of products) {
      for (const f of p.features || []) {
        featureSet.add(`${f.name}: ${f.value}`);
      }
    }
    entityCache = {
      products: products.map(p => ({
        name: p.name,
        title: p.name,
        parent_asin: p.id,
        model_number: null,
        tokens: tokenize(p.name),
      })),
      brands: [],
      models: [],
      parts: [],
      features: Array.from(featureSet).map(name => ({ name, tokens: tokenize(name) })),
      issues: [],
    };
    return true;
  }
  return false;
}

// Initialize synchronously from local files so extractEntities works immediately in tests/CLI
loadLocalEntityFallback();

/**
 * Loads Product, Brand, ApplianceModel, PartNumber, Feature, and Issue entities
 * from Neo4j (with local processed/demo fallback if Neo4j is unreachable).
 */
export async function initEntityCache() {
  loadLocalEntityFallback();

  if (!isNeo4jConfigured) {
    console.log(`[queryUnderstanding] Loaded local entity cache (${entityCache.products.length} products, ${entityCache.parts.length} parts).`);
    return;
  }

  try {
    const [prodRecs, brandRecs, modelRecs, partRecs, connRecs, protoRecs, featRecs, issueRecs] = await Promise.all([
      runCypher(`MATCH (p:Product) RETURN p.parent_asin AS asin, p.name AS name, p.title AS title, p.model_number AS model`),
      runCypher(`MATCH (b:Brand) RETURN b.name AS name`),
      runCypher(`MATCH (m:ProductModel) RETURN m.name AS name`),
      runCypher(`MATCH (pn:PartNumber) RETURN pn.name AS name`),
      runCypher(`MATCH (c:Connector) RETURN c.name AS name`),
      runCypher(`MATCH (pr:Protocol) RETURN pr.name AS name`),
      runCypher(`MATCH (f:Feature) RETURN f.name AS name LIMIT 1000`),
      runCypher(`MATCH (i:Issue) RETURN i.name AS name LIMIT 500`),
    ]);

    if (prodRecs.length > 0) {
      entityCache.products = prodRecs.map(r => {
        const name = r.get('name') || r.get('title') || r.get('asin');
        const title = r.get('title') || name;
        return {
          name,
          title,
          parent_asin: r.get('asin') || name,
          model_number: r.get('model') || null,
          tokens: tokenize(title),
        };
      });
    }
    if (brandRecs.length > 0) {
      entityCache.brands = brandRecs.map(r => ({ name: r.get('name'), lower: r.get('name').toLowerCase() }));
    }
    if (modelRecs.length > 0) {
      entityCache.models = modelRecs.map(r => {
        const name = r.get('name');
        const canon = canonicalizeModel(name) || name;
        return { name, canonical: canon, norm: normalizeIdentifier(name), lower: name.toLowerCase(), cleanLower: cleanModelSpacing(name).toLowerCase() };
      });
    }
    if (partRecs.length > 0) {
      entityCache.parts = partRecs.map(r => ({ name: r.get('name'), norm: normalizeIdentifier(r.get('name')) }));
    }
    if (connRecs.length > 0) {
      entityCache.connectors = connRecs.map(r => ({ name: r.get('name'), lower: r.get('name').toLowerCase() }));
    }
    if (protoRecs.length > 0) {
      entityCache.protocols = protoRecs.map(r => ({ name: r.get('name'), lower: r.get('name').toLowerCase() }));
    }
    if (featRecs.length > 0) {
      entityCache.features = featRecs.map(r => ({ name: r.get('name'), tokens: tokenize(r.get('name')) }));
    }
    if (issueRecs.length > 0) {
      entityCache.issues = issueRecs.map(r => ({ name: r.get('name'), tokens: tokenize(r.get('name')) }));
    }

    console.log(
      `[queryUnderstanding] Neo4j entity cache ready: ${entityCache.products.length} products, ${entityCache.brands.length} brands, ${entityCache.parts.length} parts, ${entityCache.models.length} models.`
    );
  } catch (err) {
    console.warn(`[queryUnderstanding] Neo4j unavailable (${err.message}); using local entity cache (${entityCache.products.length} products).`);
  }
}

/**
 * Detailed entity recognition prioritizing exact/normalized identifiers (ASIN, PartNumber, ApplianceModel),
 * followed by Brand, Product (exact + token overlap), Feature, and Issue.
 */
export function extractEntitiesDetailed(question) {
  if (!question || typeof question !== 'string') return [];

  const qLower = question.toLowerCase();
  const qTokens = tokenize(question);
  const qTokenSet = new Set(qTokens);
  const rawAlnumTokens = (question.match(/[A-Za-z0-9-]+/g) || [])
    .map(t => normalizeIdentifier(t))
    .filter(t => t.length >= 4);
  const normTokenSet = new Set(rawAlnumTokens);

  const results = [];
  const seen = new Set();

  const addMatch = (name, type, matchType, score, extra = {}) => {
    const key = `${type}:${name}`;
    if (seen.has(key)) return;
    seen.add(key);
    results.push({ name, type, matchType, score, ...extra });
  };

  // 1. Exact ASIN match (e.g. B08Z743RRD)
  for (const prod of entityCache.products) {
    if (prod.parent_asin && normTokenSet.has(prod.parent_asin.toUpperCase())) {
      addMatch(prod.name, 'Product', 'exact_asin', 1.0, { parent_asin: prod.parent_asin });
    }
  }

  // 2. Exact/normalized PartNumber match
  for (const part of entityCache.parts) {
    if (part.norm && normTokenSet.has(part.norm)) {
      addMatch(part.name, 'PartNumber', 'exact_part', 0.98);
    }
  }

  // 3. Exact/normalized ProductModel match (canonical + alias aware)
  const qCleanLower = cleanModelSpacing(question).toLowerCase();
  for (const model of entityCache.models) {
    const mCleanLower = model.cleanLower || cleanModelSpacing(model.name).toLowerCase();
    if (model.norm && model.norm.length >= 4 && normTokenSet.has(model.norm)) {
      addMatch(model.name, 'ProductModel', 'exact_model', 0.95);
    } else if (mCleanLower.length >= 4 && qCleanLower.includes(mCleanLower)) {
      addMatch(model.name, 'ProductModel', 'canonical_model', 0.92);
    } else if (model.lower && model.lower.length >= 5 && qLower.includes(model.lower)) {
      addMatch(model.name, 'ProductModel', 'substring_model', 0.88);
    }
  }

  // 3b. Connector & Protocol recognition
  for (const conn of entityCache.connectors || []) {
    if (qLower.includes(conn.lower)) {
      addMatch(conn.name, 'Connector', 'exact_connector', 0.87);
    }
  }
  for (const proto of entityCache.protocols || []) {
    if (qLower.includes(proto.lower)) {
      addMatch(proto.name, 'Protocol', 'exact_protocol', 0.87);
    }
  }

  // 4. Brand recognition (including normalized aliases like GE -> General Electric)
  for (const tok of question.split(/\s+/)) {
    const normB = normalizeBrand(tok);
    if (normB) {
      const found = entityCache.brands.find(b => b.lower === normB.toLowerCase());
      if (found) addMatch(found.name, 'Brand', 'normalized_brand', 0.85);
    }
  }
  for (const brand of entityCache.brands) {
    if (brand.lower.length >= 2 && new RegExp(`\\b${brand.lower.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}\\b`, 'i').test(question)) {
      addMatch(brand.name, 'Brand', 'exact_brand', 0.86);
    }
  }

  // 5. Product title/model matching (exact substring or multi-token overlap)
  const productCandidates = [];
  for (const prod of entityCache.products) {
    const pNameLower = prod.name.toLowerCase();
    if (pNameLower.length >= 6 && qLower.includes(pNameLower)) {
      productCandidates.push({ prod, matchType: 'exact_product', score: 0.96 });
      continue;
    }
    if (prod.model_number && normTokenSet.has(prod.model_number)) {
      productCandidates.push({ prod, matchType: 'model_product', score: 0.95 });
      continue;
    }
    if (prod.tokens.length >= 2 && qTokenSet.size >= 2) {
      const overlap = prod.tokens.filter(t => qTokenSet.has(t));
      const queryCoverage = overlap.length / qTokenSet.size;
      const prodCoverage = overlap.length / prod.tokens.length;
      if (overlap.length >= 3 && (queryCoverage >= 0.5 || prodCoverage >= 0.45)) {
        const score = Number((0.6 * queryCoverage + 0.4 * prodCoverage).toFixed(3));
        productCandidates.push({ prod, matchType: 'token_overlap', score });
      }
    }
  }
  productCandidates
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .forEach(c => addMatch(c.prod.name, 'Product', c.matchType, c.score, { parent_asin: c.prod.parent_asin }));

  // 6. Issue & Feature recognition (only if strong token overlap)
  for (const iss of entityCache.issues) {
    if (iss.tokens.length >= 2) {
      const overlap = iss.tokens.filter(t => qTokenSet.has(t));
      if (overlap.length >= 2 && overlap.length / iss.tokens.length >= 0.5) {
        addMatch(iss.name, 'Issue', 'token_overlap', 0.72);
      }
    }
  }

  return results.sort((a, b) => b.score - a.score).slice(0, 10);
}

/**
 * Backward-compatible entity name list for retrieval & UI.
 */
export function extractEntities(question) {
  return extractEntitiesDetailed(question).map(e => e.name);
}

/**
 * Classifies question intent into the 5 categories from arXiv:2509.14267:
 * 'compatibility' | 'troubleshooting' | 'feature' | 'warranty' | 'general'
 */
export function classifyIntent(question) {
  const q = String(question || '').toLowerCase();

  if (/\b(?:compatib\w*|work with|works with|fits?|replaces?|replacement for|pair with|use with|model)\b/.test(q) &&
      !/\b(?:warranty|guarantee|refund|broken|leak|noise|error|fix)\b/.test(q)) {
    return 'compatibility';
  }
  if (/\b(?:compatib\w*|fits?|work with|replaces?)\b/.test(q)) {
    return 'compatibility';
  }
  if (/\b(?:fix|error|stuck|issue|problem|troubleshoot|reboot|disconnect|pair|won't charge|not charging|flicker|static|heat|noise|not working|broken|solve)\b/.test(q)) {
    return 'troubleshooting';
  }
  if (/\b(?:warranty|guarantee|covered|coverage|return policy)\b/.test(q)) {
    return 'warranty';
  }
  if (/\b(?:spec|specification|feature|capacity|wattage|voltage|dimension|weight|material|color|size|rating|price|battery|port|usb|hdmi|bluetooth|wi-fi|resolution|connector)\b/.test(q)) {
    return 'feature';
  }

  return 'general';
}

const SPACY_TO_KG_TYPE = {
  PRODUCT: 'Product',
  BRAND: 'Brand',
  PRODUCT_MODEL: 'ProductModel',
  PART_NUMBER: 'PartNumber',
  FEATURE: 'Feature',
  SPECIFICATION: 'Specification',
  CONNECTOR: 'Connector',
  PROTOCOL: 'Protocol',
  ISSUE: 'Issue',
};

function linkSpacyEntityToCache(entText, entType) {
  const normId = normalizeIdentifier(entText);
  const lower = entText.toLowerCase();

  if (entType === 'PART_NUMBER' || entType === 'PRODUCT_MODEL') {
    const canonEnt = canonicalizeModel(entText);
    const prodMatch = entityCache.products.find(
      p => p.parent_asin.toUpperCase() === normId ||
           (p.model_number && (p.model_number === normId || canonicalizeModel(p.model_number) === canonEnt))
    );
    if (prodMatch) return { name: prodMatch.name, type: 'Product', parent_asin: prodMatch.parent_asin };

    const modelMatch = entityCache.models.find(
      m => m.norm === normId || m.lower === lower ||
           (canonEnt && (m.name.toLowerCase() === canonEnt.toLowerCase() || m.canonical === canonEnt))
    );
    if (modelMatch) return { name: modelMatch.name, type: 'ProductModel' };

    const partMatch = entityCache.parts.find(p => p.norm === normId);
    if (partMatch) return { name: partMatch.name, type: 'PartNumber' };
  }

  if (entType === 'BRAND') {
    const normB = normalizeBrand(entText).toLowerCase();
    const brandMatch = entityCache.brands.find(b => b.lower === normB || b.lower === lower);
    if (brandMatch) return { name: brandMatch.name, type: 'Brand' };
  }

  if (entType === 'CONNECTOR') {
    const connMatch = (entityCache.connectors || []).find(c => c.lower === lower || lower.includes(c.lower));
    if (connMatch) return { name: connMatch.name, type: 'Connector' };
  }

  if (entType === 'PROTOCOL') {
    const protoMatch = (entityCache.protocols || []).find(p => p.lower === lower || lower.includes(p.lower));
    if (protoMatch) return { name: protoMatch.name, type: 'Protocol' };
  }

  return { name: entText, type: SPACY_TO_KG_TYPE[entType] || entType };
}

/**
 * Calls the local Python FastAPI NLP service (spaCy NER + Fine-Tuned BERT)
 * and links extracted entities to Neo4j/catalog nodes, with graceful fallback.
 */
export async function analyzeQuery(question) {
  const exactDetails = extractEntitiesDetailed(question);
  const fallbackIntent = classifyIntent(question);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.nlpService.timeoutMs);
    const res = await fetch(`${config.nlpService.url}/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question }),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) throw new Error(`NLP service HTTP ${res.status}`);
    const data = await res.json();

    const merged = [];
    const seen = new Set();
    const pushDetail = item => {
      const key = `${item.type}:${String(item.name).toLowerCase()}`;
      if (seen.has(key)) return;
      seen.add(key);
      merged.push(item);
    };

    // Prioritize exact ASIN/part/model links first
    for (const d of exactDetails) pushDetail(d);

    // Link spaCy NER entities to Neo4j/catalog entities
    for (const ent of data.entities || []) {
      const linked = linkSpacyEntityToCache(ent.text, ent.type);
      pushDetail({
        name: linked.name,
        type: linked.type,
        matchType: 'spacy_ner',
        score: 0.92,
        ...(linked.parent_asin ? { parent_asin: linked.parent_asin } : {}),
      });
    }

    const finalDetails = merged.slice(0, 12);
    return {
      entities: finalDetails.map(e => e.name),
      entityDetails: finalDetails,
      intent: data.intent || fallbackIntent,
      intentConfidence: data.intentConfidence ?? 0,
      nlpSource: 'spacy_bert',
    };
  } catch {
    return {
      entities: exactDetails.map(e => e.name),
      entityDetails: exactDetails,
      intent: fallbackIntent,
      intentConfidence: null,
      nlpSource: 'rule_fallback',
    };
  }
}
