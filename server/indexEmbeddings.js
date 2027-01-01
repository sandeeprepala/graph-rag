import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { config } from './config.js';
import { getEmbeddingsBatch, getActiveEmbeddingInfo } from './llm.js';

export function loadActiveDocuments() {
  const processedDocsPath = path.join(config.processedDir, 'documents.json');
  if (config.dataMode !== 'demo' && fs.existsSync(processedDocsPath)) {
    return {
      mode: 'real',
      documents: JSON.parse(fs.readFileSync(processedDocsPath, 'utf8')),
      sourcePath: processedDocsPath,
    };
  }

  const demoTicketsPath = path.join(config.dataDir, 'tickets.json');
  const tickets = JSON.parse(fs.readFileSync(demoTicketsPath, 'utf8'));
  const documents = tickets.map(t => ({
    id: t.id,
    parent_asin: t.product,
    product: t.product,
    brand: 'Acme',
    category: t.category,
    source_type: 'demo_ticket',
    review_id: null,
    rating: null,
    verified_purchase: null,
    text: `Ticket [${t.id}] - ${t.product} (${t.category}): ${t.question} | Resolution: ${t.resolution}`,
  }));
  return {
    mode: 'demo',
    documents,
    sourcePath: demoTicketsPath,
  };
}

function hashText(text) {
  return crypto.createHash('md5').update(String(text || '')).digest('hex');
}

export async function buildAndPersistEmbeddings({ force = false } = {}) {
  const { mode, documents, sourcePath } = loadActiveDocuments();
  const outDir = mode === 'real' ? config.processedDir : config.dataDir;
  const outPath = path.join(outDir, mode === 'real' ? 'embeddings.json' : 'demo_embeddings.json');

  const docHash = crypto
    .createHash('sha256')
    .update(`${mode}:${documents.length}:${config.embedding.provider}:${config.embedding.model}:${fs.statSync(sourcePath).mtimeMs}`)
    .digest('hex');

  const existingByTextHash = new Map();
  if (fs.existsSync(outPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(outPath, 'utf8'));
      if (
        !force &&
        existing.checksum === docHash &&
        Array.isArray(existing.vectors) &&
        existing.vectors.length === documents.length
      ) {
        console.log(`[index] Up-to-date embeddings found at ${outPath} (${existing.vectors.length} vectors, model: ${existing.model}).`);
        return existing;
      }
      if (
        existing.provider === config.embedding.provider &&
        existing.model === config.embedding.model &&
        Array.isArray(existing.textHashes) &&
        Array.isArray(existing.vectors)
      ) {
        for (let i = 0; i < existing.textHashes.length; i++) {
          if (existing.vectors[i]) {
            existingByTextHash.set(existing.textHashes[i], existing.vectors[i]);
          }
        }
      }
    } catch {
      // rebuild from scratch
    }
  }

  const textHashes = documents.map(d => hashText(d.text));
  const vectors = new Array(documents.length);
  const missingIndices = [];
  const missingTexts = [];

  for (let i = 0; i < documents.length; i++) {
    const cachedVec = !force ? existingByTextHash.get(textHashes[i]) : null;
    if (cachedVec) {
      vectors[i] = cachedVec;
    } else {
      missingIndices.push(i);
      missingTexts.push(documents[i].text);
    }
  }

  const reusedCount = documents.length - missingIndices.length;
  console.log(
    `[index] Reused ${reusedCount} unchanged embeddings; computing ${missingTexts.length} new embeddings (provider: ${config.embedding.provider})...`
  );

  if (missingTexts.length > 0) {
    const newVecs = await getEmbeddingsBatch(missingTexts, 32);
    missingIndices.forEach((origIdx, idx) => {
      vectors[origIdx] = newVecs[idx];
    });
  }

  const info = getActiveEmbeddingInfo();
  const payload = {
    checksum: docHash,
    mode,
    provider: info.provider,
    model: info.model,
    isGenuineSemantic: info.isGenuineSemantic,
    dimension: vectors[0]?.length || 0,
    count: vectors.length,
    generatedAt: new Date().toISOString(),
    textHashes,
    vectors,
  };

  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(payload));
  console.log(`[index] Saved ${payload.count} embeddings (${payload.dimension}-dim, semantic=${payload.isGenuineSemantic}) to ${outPath}`);
  return payload;
}

if (process.argv[1] && process.argv[1].endsWith('indexEmbeddings.js')) {
  const force = process.argv.includes('--force');
  buildAndPersistEmbeddings({ force }).catch(err => {
    console.error('[index] Failed:', err);
    process.exit(1);
  });
}
