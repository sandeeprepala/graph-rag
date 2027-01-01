import fs from 'fs';
import path from 'path';
import MiniSearch from 'minisearch';
import { config } from './config.js';
import { runCypher, isNeo4jConfigured } from './neo4j.js';
import { getEmbedding, getActiveEmbeddingInfo } from './llm.js';
import { loadActiveDocuments, buildAndPersistEmbeddings } from './indexEmbeddings.js';

let miniSearch = null;
let cachedDocuments = [];
let docEmbeddings = [];
let embeddingMeta = { provider: 'unknown', model: 'unknown', isGenuineSemantic: false };

// Local in-memory KG index (used as fallback if Neo4j is unreachable)
let localKgIndex = null;

const INTENT_REL_PRIORITY = {
  compatibility: ['COMPATIBLE_WITH', 'INCOMPATIBLE_WITH', 'HAS_MODEL', 'REPLACES', 'HAS_PART_NUMBER', 'HAS_CONNECTOR', 'SUPPORTS_PROTOCOL', 'MANUFACTURED_BY', 'HAS_BRAND', 'SIMILAR_TO'],
  troubleshooting: ['HAS_ISSUE', 'RESOLVED_BY', 'REPORTS', 'SUGGESTS', 'REVIEWS', 'COMPATIBLE_WITH', 'SUPPORTS_PROTOCOL'],
  warranty: ['HAS_WARRANTY', 'HAS_BRAND', 'BELONGS_TO'],
  feature: ['HAS_SPECIFICATION', 'HAS_FEATURE', 'HAS_CONNECTOR', 'SUPPORTS_PROTOCOL', 'HAS_MODEL', 'HAS_PART_NUMBER', 'HAS_BRAND', 'BELONGS_TO', 'SUBCATEGORY_OF'],
  general: ['HAS_BRAND', 'BELONGS_TO', 'SUBCATEGORY_OF', 'HAS_MODEL', 'HAS_SPECIFICATION', 'HAS_FEATURE', 'COMPATIBLE_WITH', 'REVIEWS', 'HAS_WARRANTY'],
};

function loadLocalKgFallback() {
  if (localKgIndex) return localKgIndex;
  const relsPath = path.join(config.processedDir, 'relationships.json');
  const prodsPath = path.join(config.processedDir, 'products.json');
  if (config.dataMode === 'demo' || !fs.existsSync(relsPath) || !fs.existsSync(prodsPath)) {
    return null;
  }

  const products = JSON.parse(fs.readFileSync(prodsPath, 'utf8'));
  const relationships = JSON.parse(fs.readFileSync(relsPath, 'utf8'));
  const prodByAsin = new Map(products.map(p => [p.parent_asin, p]));
  const asinByName = new Map(products.map(p => [p.name.toLowerCase(), p.parent_asin]));
  const adj = new Map();

  const addAdj = (nodeKey, entry) => {
    const list = adj.get(nodeKey) || [];
    list.push(entry);
    adj.set(nodeKey, list);
  };

  for (const r of relationships) {
    const fromId = r.fromLabel === 'Product' ? (prodByAsin.get(r.fromKey)?.name || r.fromKey) : r.fromKey;
    const toId = r.toLabel === 'Product' ? (prodByAsin.get(r.toKey)?.name || r.toKey) : r.toKey;
    const edge = {
      fromId,
      fromType: r.fromLabel,
      toId,
      toType: r.toLabel,
      rel: r.type,
      source_asin: r.source_asin || '',
      source_type: r.source_type || 'metadata',
      evidence: r.evidence || '',
    };
    addAdj(fromId.toLowerCase(), edge);
    addAdj(toId.toLowerCase(), edge);
    if (r.fromLabel === 'Product') addAdj(r.fromKey.toLowerCase(), edge);
    if (r.toLabel === 'Product') addAdj(r.toKey.toLowerCase(), edge);
  }

  localKgIndex = { prodByAsin, asinByName, adj };
  return localKgIndex;
}

/**
 * Initializes BM25 MiniSearch index and loads persisted semantic embeddings.
 * Never regenerates all embeddings on server startup if persisted file exists.
 */
export async function initRetrievalIndex() {
  try {
    const { mode, documents } = loadActiveDocuments();
    cachedDocuments = documents;

    miniSearch = new MiniSearch({
      fields: ['text', 'product', 'brand', 'category', 'parent_asin'],
      storeFields: ['id', 'parent_asin', 'product', 'brand', 'category', 'source_type', 'review_id', 'rating', 'verified_purchase', 'text'],
      tokenize: text =>
        String(text || '')
          .toLowerCase()
          .split(/[\s,.;:!?()[\]{}"']+/)
          .filter(Boolean),
    });
    miniSearch.addAll(cachedDocuments);

    const embFile = path.join(
      mode === 'real' ? config.processedDir : config.dataDir,
      mode === 'real' ? 'embeddings.json' : 'demo_embeddings.json'
    );

    if (fs.existsSync(embFile)) {
      const saved = JSON.parse(fs.readFileSync(embFile, 'utf8'));
      if (Array.isArray(saved.vectors) && saved.vectors.length === cachedDocuments.length) {
        docEmbeddings = saved.vectors;
        embeddingMeta = {
          provider: saved.provider || 'local',
          model: saved.model || config.embedding.model,
          isGenuineSemantic: Boolean(saved.isGenuineSemantic),
        };
        console.log(
          `[retrieval] Loaded ${docEmbeddings.length} persisted embeddings (${embeddingMeta.provider}:${embeddingMeta.model}, semantic=${embeddingMeta.isGenuineSemantic}).`
        );
        return;
      }
    }

    // Only auto-build if small demo dataset; for large datasets advise running `npm run index`
    if (cachedDocuments.length <= 200) {
      const built = await buildAndPersistEmbeddings();
      docEmbeddings = built.vectors;
      embeddingMeta = {
        provider: built.provider,
        model: built.model,
        isGenuineSemantic: built.isGenuineSemantic,
      };
    } else {
      console.warn(
        `[retrieval] Persisted embeddings not found at ${embFile}. Run "npm run index" to precompute semantic embeddings.`
      );
    }
  } catch (err) {
    console.error('[retrieval] Failed to initialize retrieval index:', err.message);
  }
}

export function getRetrievalStatus() {
  return {
    documentCount: cachedDocuments.length,
    embeddingsLoaded: docEmbeddings.length,
    embedding: embeddingMeta,
    activeQueryEmbedding: getActiveEmbeddingInfo(),
  };
}

function formatFactStatement(aName, rel, bName, props = {}) {
  const readableRel = rel.replace(/_/g, ' ').toLowerCase();
  const tags = [];
  if (props.source_asin) tags.push(`ASIN: ${props.source_asin}`);
  if (props.source_type) tags.push(props.source_type);
  if (props.source_review_id) tags.push(`Rev: ${props.source_review_id}`);
  const provenanceRef = tags.length > 0 ? ` [${tags.join(' | ')}]` : '';
  return {
    triple: `${aName} ${rel} ${bName}`,
    statement: `${aName} — ${readableRel} — ${bName}${provenanceRef}`,
    rel,
    source_asin: props.source_asin || null,
    source_type: props.source_type || null,
    source_review_id: props.source_review_id || null,
    evidence: props.evidence || null,
    confidence: props.confidence || null,
    verified_purchase: props.verified_purchase ?? null,
  };
}

function scoreFactByIntent(rel, intent, entitySet) {
  const priorities = INTENT_REL_PRIORITY[intent] || INTENT_REL_PRIORITY.general;
  const idx = priorities.indexOf(rel);
  let score = idx >= 0 ? 100 - idx * 12 : 10;
  return score;
}

/**
 * Retrieves 2-hop KG subgraphs from Neo4j (with local processed KG fallback if Neo4j is unreachable),
 * applies intent-aware filtering, ranking, deduplication, and size limits.
 */
export async function retrieveSubgraph(entities, options = 2) {
  const opts = typeof options === 'number' ? { depth: options } : (options || {});
  const depth = opts.depth ?? config.retrieval.kgDepth;
  const intent = opts.intent || 'general';
  const maxNodes = opts.maxNodes ?? config.retrieval.kgMaxNodes;
  const maxFacts = opts.maxFacts ?? config.retrieval.kgMaxFacts;

  if (!entities || entities.length === 0) {
    return { nodes: [], links: [], triples: [], factObjects: [], source: 'none' };
  }

  const nodesMap = new Map();
  const linksMap = new Map();
  const graphIdsByElementId = new Map();
  const factMap = new Map();
  const entitySet = new Set(entities.map(e => String(e).toLowerCase()));
  let source = 'neo4j';

  const addNode = node => {
    const properties = node.properties || {};
    const id = String(properties.name || properties.parent_asin || properties.id || node.elementId || node.identity);
    const name = properties.name || properties.value || properties.title || properties.id || id;
    const normalizedNode = {
      id,
      name,
      type: node.labels?.[0] || 'Node',
      properties,
    };
    nodesMap.set(id, { ...nodesMap.get(id), ...normalizedNode });
    if (node.elementId != null) graphIdsByElementId.set(String(node.elementId), id);
    if (node.identity != null) graphIdsByElementId.set(String(node.identity), id);
  };

  const flattenValues = value => {
    if (Array.isArray(value)) return value.flatMap(flattenValues);
    if (value && typeof value !== 'string' && typeof value[Symbol.iterator] === 'function' && !value.labels && !value.type) {
      return Array.from(value).flatMap(flattenValues);
    }
    return value ? [value] : [];
  };

  let neo4jSucceeded = false;

  if (isNeo4jConfigured) {
    for (const entityName of entities.slice(0, 6)) {
      const apocQuery = `
        MATCH (start)
        WHERE start.name = $entityName OR start.parent_asin = $entityName OR $entityName IN coalesce(start.aliases, [])
        CALL apoc.path.subgraphAll(start, {maxLevel: $depth, limit: $maxNodes})
        YIELD nodes, relationships
        RETURN nodes, relationships
      `;

      const compatHop2 = intent === 'compatibility'
        ? `MATCH (start)-[r1]-(n1)
           WHERE start.name = $entityName OR start.parent_asin = $entityName OR $entityName IN coalesce(start.aliases, [])
           WITH start, r1, n1 LIMIT 25
           OPTIONAL MATCH (n1)-[r2:COMPATIBLE_WITH|INCOMPATIBLE_WITH|HAS_MODEL|REPLACES]-(n2)
           RETURN start, r1, n1, r2, n2 LIMIT 60`
        : `MATCH (start)-[r1]-(n1)
           WHERE start.name = $entityName OR start.parent_asin = $entityName OR $entityName IN coalesce(start.aliases, [])
           WITH start, r1, n1 LIMIT 25
           OPTIONAL MATCH (n1)-[r2]-(n2)
           RETURN start, r1, n1, r2, n2 LIMIT 60`;

      const fallbackQuery = compatHop2;

      try {
        let records;
        try {
          records = await runCypher(apocQuery, { entityName, depth, maxNodes });
        } catch {
          records = await runCypher(fallbackQuery, { entityName });
        }
        neo4jSucceeded = true;

        for (const rec of records) {
          const values = rec.keys.flatMap(key => flattenValues(rec.get(key)));
          values.filter(value => value.labels).forEach(addNode);

          for (const relationship of values.filter(value => value.type && value.start != null)) {
            const sourceKey = String(relationship.startNodeElementId ?? relationship.start);
            const targetKey = String(relationship.endNodeElementId ?? relationship.end);
            const src = graphIdsByElementId.get(sourceKey) || sourceKey;
            const tgt = graphIdsByElementId.get(targetKey) || targetKey;
            const linkKey = `${src}-${relationship.type}-${tgt}`;
            const props = relationship.properties || {};
            linksMap.set(linkKey, { source: src, target: tgt, label: relationship.type, ...props });

            const fact = formatFactStatement(src, relationship.type, tgt, props);
            const directBoost = entitySet.has(src.toLowerCase()) || entitySet.has(tgt.toLowerCase()) ? 25 : 0;
            fact.score = scoreFactByIntent(relationship.type, intent, entitySet) + directBoost;
            factMap.set(fact.triple, fact);
          }
        }
      } catch (err) {
        console.warn(`[retrieval] Neo4j traversal error for "${entityName}": ${err.message}`);
      }
    }
  }

  // Fallback to local processed KG if Neo4j is unreachable or returned nothing
  if (!neo4jSucceeded || factMap.size === 0) {
    const local = loadLocalKgFallback();
    if (local) {
      source = neo4jSucceeded ? 'neo4j+local_fallback' : 'local_processed_kg';
      for (const entityName of entities.slice(0, 6)) {
        const key = String(entityName).toLowerCase();
        const hop1 = local.adj.get(key) || [];
        for (const edge of hop1.slice(0, 25)) {
          if (!nodesMap.has(edge.fromId)) {
            nodesMap.set(edge.fromId, { id: edge.fromId, name: edge.fromId, type: edge.fromType, properties: {} });
          }
          if (!nodesMap.has(edge.toId)) {
            nodesMap.set(edge.toId, { id: edge.toId, name: edge.toId, type: edge.toType, properties: {} });
          }
          const linkKey = `${edge.fromId}-${edge.rel}-${edge.toId}`;
          linksMap.set(linkKey, {
            source: edge.fromId,
            target: edge.toId,
            label: edge.rel,
            source_asin: edge.source_asin,
            evidence: edge.evidence,
          });
          const fact = formatFactStatement(edge.fromId, edge.rel, edge.toId, edge);
          fact.score = scoreFactByIntent(edge.rel, intent, entitySet) + 25;
          factMap.set(fact.triple, fact);

          // 2nd hop expansion
          if (depth >= 2 && nodesMap.size < maxNodes) {
            const hop2Target = edge.fromId.toLowerCase() === key ? edge.toId : edge.fromId;
            const hop2 = local.adj.get(hop2Target.toLowerCase()) || [];
            for (const e2 of hop2.slice(0, 6)) {
              if (nodesMap.size >= maxNodes) break;
              if (!nodesMap.has(e2.fromId)) {
                nodesMap.set(e2.fromId, { id: e2.fromId, name: e2.fromId, type: e2.fromType, properties: {} });
              }
              if (!nodesMap.has(e2.toId)) {
                nodesMap.set(e2.toId, { id: e2.toId, name: e2.toId, type: e2.toType, properties: {} });
              }
              const lk2 = `${e2.fromId}-${e2.rel}-${e2.toId}`;
              linksMap.set(lk2, {
                source: e2.fromId,
                target: e2.toId,
                label: e2.rel,
                source_asin: e2.source_asin,
                evidence: e2.evidence,
              });
              const f2 = formatFactStatement(e2.fromId, e2.rel, e2.toId, e2);
              f2.score = scoreFactByIntent(e2.rel, intent, entitySet);
              if (!factMap.has(f2.triple)) factMap.set(f2.triple, f2);
            }
          }
        }
      }
    }
  }

  const rankedFacts = Array.from(factMap.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, maxFacts);

  const boundedNodes = Array.from(nodesMap.values()).slice(0, maxNodes);
  const allowedIds = new Set(boundedNodes.map(n => n.id));
  const boundedLinks = Array.from(linksMap.values()).filter(
    l => allowedIds.has(l.source) && allowedIds.has(l.target)
  );

  return {
    nodes: boundedNodes,
    links: boundedLinks,
    triples: rankedFacts.map(f => f.statement),
    factObjects: rankedFacts,
    source,
  };
}

function formatDocResult(doc, score, retrievalType) {
  return {
    id: doc.id,
    parent_asin: doc.parent_asin || doc.product,
    product: doc.product,
    brand: doc.brand || '',
    category: doc.category || '',
    source_type: doc.source_type || 'metadata',
    review_id: doc.review_id || null,
    rating: doc.rating ?? null,
    verified_purchase: doc.verified_purchase ?? null,
    text: doc.text,
    score: Number(score.toFixed(4)),
    retrievalType,
  };
}

function getIntentDocBoost(doc, intent) {
  const st = doc.source_type || '';
  if (intent === 'compatibility') {
    return (st === 'product_metadata_claim' || st === 'seller_specification') ? 0.08 : 0;
  }
  if (intent === 'troubleshooting') {
    return (st === 'customer_reported_experience' || st === 'customer_suggested_solution') ? 0.08 : 0;
  }
  if (intent === 'warranty') {
    return /warranty/i.test(doc.id) || /warranty/i.test(doc.text) ? 0.12 : 0;
  }
  if (intent === 'feature') {
    return st === 'seller_specification' ? 0.08 : 0;
  }
  return 0;
}

/**
 * Sparse BM25 Retrieval via MiniSearch.
 */
export async function retrieveSparse(question, topK = 3) {
  if (!miniSearch || cachedDocuments.length === 0) return [];
  const results = miniSearch.search(question, { prefix: true, fuzzy: 0.15 });
  if (results.length === 0) return [];

  const maxScore = results[0].score || 1;
  const byId = new Map(cachedDocuments.map(d => [d.id, d]));

  return results.slice(0, topK).map(r => {
    const doc = byId.get(r.id) || r;
    return formatDocResult(doc, r.score / maxScore, 'sparse_bm25');
  });
}

/**
 * Dense Semantic Retrieval via Sentence Transformer / Embedding cosine similarity.
 */
export async function retrieveDense(question, topK = 3) {
  if (cachedDocuments.length === 0 || docEmbeddings.length !== cachedDocuments.length) {
    return [];
  }

  const qEmb = await getEmbedding(question);
  const scored = cachedDocuments.map((doc, idx) => {
    const sim = cosineSimilarity(qEmb, docEmbeddings[idx]);
    return formatDocResult(doc, sim, 'dense_semantic');
  });

  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

/**
 * Hybrid Retrieval (BM25 Sparse + Semantic Dense) using weighted score fusion or RRF.
 */
export async function retrieveHybrid(question, topK = 3, intent = 'general') {
  if (cachedDocuments.length === 0) return [];

  const searchResults = miniSearch ? miniSearch.search(question, { prefix: true, fuzzy: 0.15 }) : [];
  const bm25Scores = new Map();
  const bm25Ranks = new Map();
  let maxBm25 = 0;
  searchResults.forEach((res, idx) => {
    bm25Scores.set(res.id, res.score);
    bm25Ranks.set(res.id, idx + 1);
    if (res.score > maxBm25) maxBm25 = res.score;
  });
  for (const [id, score] of bm25Scores.entries()) {
    bm25Scores.set(id, maxBm25 > 0 ? score / maxBm25 : 0);
  }

  const denseScores = new Map();
  const denseRanks = new Map();
  if (docEmbeddings.length === cachedDocuments.length) {
    const qEmb = await getEmbedding(question);
    const denseList = cachedDocuments.map((doc, idx) => ({
      id: doc.id,
      sim: cosineSimilarity(qEmb, docEmbeddings[idx]),
    }));
    denseList.sort((a, b) => b.sim - a.sim);
    denseList.forEach((item, idx) => {
      denseScores.set(item.id, item.sim);
      denseRanks.set(item.id, idx + 1);
    });
  }

  const useRRF = config.retrieval.hybridFusion === 'rrf';
  const wSparse = config.retrieval.sparseWeight;
  const wDense = config.retrieval.denseWeight;

  const scoredDocs = cachedDocuments.map(doc => {
    const baseScore = useRRF
      ? ((bm25Ranks.get(doc.id) ? 1 / (60 + bm25Ranks.get(doc.id)) : 0) +
         (denseRanks.get(doc.id) ? 1 / (60 + denseRanks.get(doc.id)) : 0))
      : (wSparse * (bm25Scores.get(doc.id) || 0) + wDense * (denseScores.get(doc.id) || 0));
    const score = baseScore + getIntentDocBoost(doc, intent);
    return formatDocResult(doc, score, useRRF ? 'hybrid_rrf' : 'hybrid_weighted');
  });

  scoredDocs.sort((a, b) => b.score - a.score);
  return scoredDocs.slice(0, topK);
}

/**
 * Backward-compatible alias for hybrid document retrieval.
 */
export async function retrieveDocuments(question, topK = 3) {
  return retrieveHybrid(question, topK);
}

/**
 * Parallel retrieval helper combining KG Subgraph and Hybrid Document Retrieval via Promise.all.
 */
export async function parallelRetrieve(question, entities, options = {}) {
  const topKDocs = typeof options === 'number' ? options : (options.topKDocs ?? 4);
  const intent = typeof options === 'object' ? (options.intent || 'general') : 'general';

  const [subgraph, documents] = await Promise.all([
    retrieveSubgraph(entities, { depth: config.retrieval.kgDepth, intent }),
    retrieveHybrid(question, topKDocs, intent),
  ]);

  return { subgraph, documents };
}

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  return normA && normB ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
}
