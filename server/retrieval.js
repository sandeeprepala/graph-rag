import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import MiniSearch from 'minisearch';
import { runCypher } from './neo4j.js';
import { getEmbedding } from './llm.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let miniSearch;
let cachedTickets = [];
let ticketEmbeddings = [];

/**
 * Initializes BM25 index and vector embeddings for tickets.
 */
export async function initRetrievalIndex() {
  try {
    const ticketsPath = path.join(__dirname, 'data', 'tickets.json');
    cachedTickets = JSON.parse(fs.readFileSync(ticketsPath, 'utf8'));

    // 1. Initialize MiniSearch for BM25 keyword retrieval
    miniSearch = new MiniSearch({
      fields: ['question', 'symptom', 'resolution', 'product'],
      storeFields: ['id', 'question', 'resolution', 'product', 'category'],
    });
    miniSearch.addAll(cachedTickets);

    // 2. Compute embeddings for all ticket text
    console.log(`[retrieval] Indexing ${cachedTickets.length} support tickets...`);
    ticketEmbeddings = await Promise.all(
      cachedTickets.map(t => getEmbedding(`${t.product} ${t.question} ${t.resolution}`))
    );

    console.log('[retrieval] Hybrid document retrieval index ready.');
  } catch (err) {
    console.error('[retrieval] Failed to initialize retrieval index:', err.message);
  }
}

/**
 * Retrieves subgraphs (depth 2) for each given entity from Neo4j.
 * Returns formatted nodes, links, and triples.
 */
export async function retrieveSubgraph(entities, depth = 2) {
  if (!entities || entities.length === 0) {
    return { nodes: [], links: [], triples: [] };
  }

  const nodesMap = new Map();
  const linksMap = new Map();
  const triples = new Set();

  for (const entityName of entities) {
    const query = `
      MATCH (start {name: $entityName})
      CALL apoc.path.subgraphAll(start, {maxLevel: $depth})
      YIELD nodes, relationships
      RETURN nodes, relationships
    `;

    // Fallback if APOC is not available
    const fallbackQuery = `
      MATCH (start {name: $entityName})-[r1]-(n1)
      OPTIONAL MATCH (n1)-[r2]-(n2)
      RETURN start, r1, n1, r2, n2
    `;

    try {
      let records;
      try {
        records = await runCypher(query, { entityName, depth });
      } catch (e) {
        records = await runCypher(fallbackQuery, { entityName });
      }

      for (const rec of records) {
        // Collect nodes & rels from fallback structure
        const keys = rec.keys;
        for (const k of keys) {
          const val = rec.get(k);
          if (!val) continue;

          if (val.labels) {
            // Node
            const id = val.properties.name || val.properties.id || String(val.identity);
            const labelName = val.properties.name || val.properties.value || val.properties.id;
            const type = val.labels[0] || 'Node';
            nodesMap.set(id, { id, name: labelName, type, properties: val.properties });
          } else if (val.type) {
            // Relationship
            const src = val.startNodeElementId || val.start;
            const tgt = val.endNodeElementId || val.end;
            const relType = val.type;
            const linkKey = `${src}-${relType}-${tgt}`;
            linksMap.set(linkKey, { source: src, target: tgt, label: relType });
          }
        }
      }
    } catch (err) {
      console.warn(`Cypher traversal error for ${entityName}:`, err.message);
    }
  }

  // Direct relationship retrieval to ensure exact 1-to-1 triples for facts
  for (const entityName of entities) {
    try {
      const relRecords = await runCypher(
        `MATCH (a {name: $entityName})-[r]-(b)
         RETURN a.name AS aName, labels(a)[0] AS aType, type(r) AS rel, b.name AS bName, b.value AS bVal, labels(b)[0] AS bType`,
        { entityName }
      );

      for (const r of relRecords) {
        const aName = r.get('aName');
        const rel = r.get('rel');
        const bName = r.get('bName') || r.get('bVal');
        const aType = r.get('aType');
        const bType = r.get('bType');

        if (aName && rel && bName) {
          nodesMap.set(aName, { id: aName, name: aName, type: aType });
          nodesMap.set(bName, { id: bName, name: bName, type: bType });
          const linkKey = `${aName}-${rel}-${bName}`;
          linksMap.set(linkKey, { source: aName, target: bName, label: rel });
          triples.add(`${aName} ${rel} ${bName}`);
        }
      }
    } catch (e) {
      console.warn('Triple retrieval fallback error:', e.message);
    }
  }

  return {
    nodes: Array.from(nodesMap.values()),
    links: Array.from(linksMap.values()),
    triples: Array.from(triples),
  };
}

/**
 * Hybrid Document Retrieval (BM25 Sparse + LLM/TFIDF Embedding Dense).
 */
export async function retrieveDocuments(question, topK = 3) {
  if (!cachedTickets || cachedTickets.length === 0) return [];

  // 1. BM25 Sparse Search
  const searchResults = miniSearch ? miniSearch.search(question, { prefix: true, fuzzy: 0.2 }) : [];
  const bm25Scores = new Map();
  let maxBm25 = 0;
  for (const res of searchResults) {
    bm25Scores.set(res.id, res.score);
    if (res.score > maxBm25) maxBm25 = res.score;
  }

  // Normalize BM25
  for (const [id, score] of bm25Scores.entries()) {
    bm25Scores.set(id, maxBm25 > 0 ? score / maxBm25 : 0);
  }

  // 2. Dense Vector Search
  const qEmb = await getEmbedding(question);
  const denseScores = new Map();
  for (let i = 0; i < cachedTickets.length; i++) {
    const t = cachedTickets[i];
    const tEmb = ticketEmbeddings[i];
    const cosSim = cosineSimilarity(qEmb, tEmb);
    denseScores.set(t.id, cosSim);
  }

  // 3. Hybrid Fusion Score (0.5 * sparse + 0.5 * dense)
  const scoredDocs = cachedTickets.map(t => {
    const sparse = bm25Scores.get(t.id) || 0;
    const dense = denseScores.get(t.id) || 0;
    const score = Number((0.5 * sparse + 0.5 * dense).toFixed(3));
    const text = `Ticket [${t.id}] - ${t.product} (${t.category}): ${t.question} | Resolution: ${t.resolution}`;
    return { id: t.id, product: t.product, text, score };
  });

  scoredDocs.sort((a, b) => b.score - a.score);
  return scoredDocs.slice(0, topK);
}

/**
 * Parallel retrieval helper combining KG Subgraph and Document Retrieval via Promise.all.
 */
export async function parallelRetrieve(question, entities, topKDocs = 3) {
  const [subgraph, documents] = await Promise.all([
    retrieveSubgraph(entities, 2),
    retrieveDocuments(question, topKDocs),
  ]);

  return { subgraph, documents };
}

function cosineSimilarity(vecA, vecB) {
  if (!vecA || !vecB || vecA.length !== vecB.length) return 0;
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < vecA.length; i++) {
    dot += vecA[i] * vecB[i];
    normA += vecA[i] * vecA[i];
    normB += vecB[i] * vecB[i];
  }
  return normA && normB ? dot / (Math.sqrt(normA) * Math.sqrt(normB)) : 0;
}
