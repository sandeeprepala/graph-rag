import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runCypher } from './neo4j.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let cachedEntities = [];

// Local fallback initialization from products.json
try {
  const productsPath = path.join(__dirname, 'data', 'products.json');
  if (fs.existsSync(productsPath)) {
    const products = JSON.parse(fs.readFileSync(productsPath, 'utf8'));
    cachedEntities = products.map(p => ({ name: p.name, type: 'Product' }));
  }
} catch (e) {
  // ignore fallback errors
}

/**
 * Loads all Product and Feature names from Neo4j into memory for entity matching.
 */
export async function initEntityCache() {
  try {
    const prodRecords = await runCypher(`MATCH (p:Product) RETURN p.name AS name, 'Product' AS label`);
    const featRecords = await runCypher(`MATCH (f:Feature) RETURN f.name AS name, 'Feature' AS label`);

    if (prodRecords.length > 0 || featRecords.length > 0) {
      cachedEntities = [
        ...prodRecords.map(r => ({ name: r.get('name'), type: r.get('label') })),
        ...featRecords.map(r => ({ name: r.get('name'), type: r.get('label') })),
      ];
    }
    console.log(`[queryUnderstanding] Entity cache initialized with ${cachedEntities.length} entities.`);
  } catch (err) {
    console.error('[queryUnderstanding] Failed to load entities from Neo4j:', err.message);
  }
}

/**
 * Extracts entities mentioned in question using normalized token/substring overlap.
 */
export function extractEntities(question) {
  if (!cachedEntities || cachedEntities.length === 0) {
    return [];
  }

  const qNormalized = question.toLowerCase();
  const matched = [];

  for (const entity of cachedEntities) {
    const eName = entity.name.toLowerCase();
    
    // Exact or substring match (min len 3 to avoid noise)
    if (eName.length >= 3 && qNormalized.includes(eName)) {
      matched.push(entity.name);
      continue;
    }

    // Token overlap match (e.g., "AcmeWidget Pro" -> ["acmewidget", "pro"])
    const eTokens = eName.split(/\s+/).filter(t => t.length >= 3);
    if (eTokens.length > 1) {
      const allTokensMatch = eTokens.every(tok => qNormalized.includes(tok));
      if (allTokensMatch) {
        matched.push(entity.name);
      }
    }
  }

  // Deduplicate matches
  return Array.from(new Set(matched));
}

/**
 * Classifies question intent using keyword rules into:
 * 'compatibility' | 'troubleshooting' | 'feature' | 'warranty' | 'general'
 */
export function classifyIntent(question) {
  const q = question.toLowerCase();

  if (q.includes('compatib') || q.includes('work with') || q.includes('pair') || q.includes('fit') || q.includes('use with') || q.includes('support with')) {
    return 'compatibility';
  }
  if (q.includes('fix') || q.includes('error') || q.includes('stuck') || q.includes('issue') || q.includes('problem') || q.includes('reboot') || q.includes('disconnect') || q.includes('heat') || q.includes('sound')) {
    return 'troubleshooting';
  }
  if (q.includes('warranty') || q.includes('cover') || q.includes('guarantee') || q.includes('replacement')) {
    return 'warranty';
  }
  if (q.includes('spec') || q.includes('battery') || q.includes('port') || q.includes('bluetooth') || q.includes('charging') || q.includes('capacity') || q.includes('speed') || q.includes('size')) {
    return 'feature';
  }

  return 'general';
}
