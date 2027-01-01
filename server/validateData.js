import fs from 'fs';
import path from 'path';
import { config } from './config.js';

export function validateProcessedData() {
  const manifestPath = path.join(config.processedDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    throw new Error('Processed manifest.json not found. Run `npm run preprocess` first.');
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const products = JSON.parse(fs.readFileSync(path.join(config.processedDir, 'products.json'), 'utf8'));
  const reviews = fs.existsSync(path.join(config.processedDir, 'reviews.json'))
    ? JSON.parse(fs.readFileSync(path.join(config.processedDir, 'reviews.json'), 'utf8'))
    : [];
  const documents = JSON.parse(fs.readFileSync(path.join(config.processedDir, 'documents.json'), 'utf8'));
  const relationships = JSON.parse(fs.readFileSync(path.join(config.processedDir, 'relationships.json'), 'utf8'));
  const entities = JSON.parse(fs.readFileSync(path.join(config.processedDir, 'entities.json'), 'utf8'));

  const nodeCountsByLabel = {
    Product: products.length,
    Brand: (entities.brands || []).length,
    Category: (entities.categories || []).length,
    ProductModel: (entities.models || []).length,
    PartNumber: (entities.parts || []).length,
    Feature: (entities.features || []).length,
    Specification: (entities.specifications || []).length,
    Connector: (entities.connectors || []).length,
    Protocol: (entities.protocols || []).length,
    Warranty: (entities.warranties || []).length,
    Review: reviews.length,
    Issue: (entities.issues || []).length,
    Solution: (entities.solutions || []).length,
  };

  const relCountsByType = {};
  for (const r of relationships) {
    relCountsByType[r.type] = (relCountsByType[r.type] || 0) + 1;
  }

  const totalNodes = Object.values(nodeCountsByLabel).reduce((a, b) => a + b, 0);
  const totalRelationships = relationships.length;

  const sampleTypes = ['COMPATIBLE_WITH', 'HAS_PART_NUMBER', 'REPLACES', 'REPORTS', 'SUGGESTS', 'RESOLVED_BY'];
  const samples = {};
  for (const t of sampleTypes) {
    const match = relationships.find(r => r.type === t && r.evidence && r.source_asin);
    if (match) {
      samples[t] = {
        from: `${match.fromLabel}:${match.fromKey}`,
        to: `${match.toLabel}:${match.toKey}`,
        source_asin: match.source_asin,
        source_type: match.source_type,
        source_review_id: match.source_review_id,
        confidence: match.confidence,
        evidence: match.evidence,
      };
    }
  }

  const report = {
    datasetStats: manifest.stats,
    totalNodes,
    totalRelationships,
    nodeCountsByLabel,
    relCountsByType,
    documentsCount: documents.length,
    samples,
  };

  return report;
}

if (process.argv[1] && process.argv[1].endsWith('validateData.js')) {
  const report = validateProcessedData();
  console.log('=== Data Quality Verification Report ===');
  console.log(JSON.stringify(report, null, 2));
}
