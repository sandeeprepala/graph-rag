import fs from 'fs';
import path from 'path';
import { config } from './config.js';
import { runCypher, closeDriver, verifyConnectivity } from './neo4j.js';
import { runPreprocessing } from './preprocess.js';

function chunkArray(arr, size) {
  const chunks = [];
  for (let i = 0; i < arr.length; i += size) {
    chunks.push(arr.slice(i, i + size));
  }
  return chunks;
}

async function createSchemaIndexes() {
  const statements = [
    `CREATE CONSTRAINT product_asin_uniq IF NOT EXISTS FOR (p:Product) REQUIRE p.parent_asin IS UNIQUE`,
    `CREATE INDEX product_name_idx IF NOT EXISTS FOR (p:Product) ON (p.name)`,
    `CREATE INDEX brand_name_idx IF NOT EXISTS FOR (b:Brand) ON (b.name)`,
    `CREATE INDEX category_name_idx IF NOT EXISTS FOR (c:Category) ON (c.name)`,
    `CREATE INDEX feature_name_idx IF NOT EXISTS FOR (f:Feature) ON (f.name)`,
    `CREATE INDEX spec_name_idx IF NOT EXISTS FOR (sp:Specification) ON (sp.name)`,
    `CREATE INDEX model_name_idx IF NOT EXISTS FOR (m:ProductModel) ON (m.name)`,
    `CREATE INDEX part_name_idx IF NOT EXISTS FOR (pn:PartNumber) ON (pn.name)`,
    `CREATE INDEX connector_name_idx IF NOT EXISTS FOR (cn:Connector) ON (cn.name)`,
    `CREATE INDEX protocol_name_idx IF NOT EXISTS FOR (pr:Protocol) ON (pr.name)`,
    `CREATE INDEX warranty_name_idx IF NOT EXISTS FOR (w:Warranty) ON (w.name)`,
    `CREATE INDEX issue_name_idx IF NOT EXISTS FOR (i:Issue) ON (i.name)`,
    `CREATE INDEX solution_name_idx IF NOT EXISTS FOR (s:Solution) ON (s.name)`,
    `CREATE CONSTRAINT review_id_uniq IF NOT EXISTS FOR (r:Review) REQUIRE r.review_id IS UNIQUE`,
    `CREATE INDEX review_id_idx IF NOT EXISTS FOR (r:Review) ON (r.review_id)`,
    `CREATE INDEX ticket_id_idx IF NOT EXISTS FOR (t:Ticket) ON (t.id)`,
  ];

  for (const stmt of statements) {
    try {
      await runCypher(stmt);
    } catch (err) {
      // Fallback if Aura tier restricts a constraint or syntax
      console.warn(`[seed] Schema statement warning (${stmt.slice(0, 45)}...): ${err.message}`);
    }
  }
}

async function seedRealDataset({ batchSize = config.retrieval.kgBatchSize } = {}) {
  const productsPath = path.join(config.processedDir, 'products.json');
  const reviewsPath = path.join(config.processedDir, 'reviews.json');
  const relsPath = path.join(config.processedDir, 'relationships.json');
  const entitiesPath = path.join(config.processedDir, 'entities.json');

  if (!fs.existsSync(productsPath) || !fs.existsSync(relsPath)) {
    console.log('[seed] Processed dataset not found. Running preprocessing first...');
    await runPreprocessing();
  }

  const products = JSON.parse(fs.readFileSync(productsPath, 'utf8'));
  const reviews = fs.existsSync(reviewsPath) ? JSON.parse(fs.readFileSync(reviewsPath, 'utf8')) : [];
  const relationships = JSON.parse(fs.readFileSync(relsPath, 'utf8'));
  const entitiesMeta = fs.existsSync(entitiesPath) ? JSON.parse(fs.readFileSync(entitiesPath, 'utf8')) : {};
  const modelAliases = entitiesMeta.modelAliases || {};

  console.log(`[seed] Ingesting ${products.length} products in batches of ${batchSize}...`);
  for (const batch of chunkArray(products, batchSize)) {
    await runCypher(
      `UNWIND $batch AS row
       MERGE (p:Product {parent_asin: row.parent_asin})
       SET p.id = row.parent_asin,
           p.name = row.name,
           p.title = row.title,
           p.category = row.category,
           p.brand = row.brand,
           p.price = row.price,
           p.model_number = row.model_number,
           p.average_rating = row.average_rating,
           p.rating_number = row.rating_number`,
      { batch }
    );
  }

  if (reviews.length > 0) {
    console.log(`[seed] Ingesting ${reviews.length} customer reviews in batches of ${batchSize}...`);
    for (const batch of chunkArray(reviews, batchSize)) {
      await runCypher(
        `UNWIND $batch AS row
         MERGE (rev:Review {review_id: row.review_id})
         SET rev.name = row.review_id,
             rev.parent_asin = row.parent_asin,
             rev.rating = row.rating,
             rev.title = row.title,
             rev.text = row.text,
             rev.timestamp = row.timestamp,
             rev.verified_purchase = row.verified_purchase`,
        { batch }
      );
    }
  }

  // Group relationships by (fromLabel, type, toLabel) for clean parameterized UNWIND queries
  const grouped = new Map();
  for (const rel of relationships) {
    const key = `${rel.fromLabel}|${rel.type}|${rel.toLabel}`;
    const list = grouped.get(key) || [];
    list.push(rel);
    grouped.set(key, list);
  }

  const keyPropFor = label => {
    if (label === 'Product') return 'parent_asin';
    if (label === 'Review') return 'review_id';
    return 'name';
  };

  console.log(`[seed] Ingesting ${relationships.length} evidence-backed relationships across ${grouped.size} schema patterns...`);
  for (const [key, relList] of grouped.entries()) {
    const [fromLabel, relType, toLabel] = key.split('|');
    const fromProp = keyPropFor(fromLabel);
    const toProp = keyPropFor(toLabel);

    for (const batch of chunkArray(relList, batchSize)) {
      const cypher = `
        UNWIND $batch AS row
        MERGE (a:${fromLabel} {${fromProp}: row.fromKey})
        MERGE (b:${toLabel} {${toProp}: row.toKey})
        MERGE (a)-[r:${relType}]->(b)
        SET r.source_asin = row.source_asin,
            r.source_type = row.source_type,
            r.source_review_id = row.source_review_id,
            r.evidence = row.evidence,
            r.confidence = row.confidence,
            r.verified_purchase = row.verified_purchase
      `;
      await runCypher(cypher, { batch });
    }
  }

  // Persist canonical aliases on ProductModel nodes
  const aliasRows = Object.entries(modelAliases).map(([name, aliases]) => ({ name, aliases }));
  for (const batch of chunkArray(aliasRows, batchSize)) {
    await runCypher(
      `UNWIND $batch AS row
       MATCH (m:ProductModel {name: row.name})
       SET m.canonical_name = row.name,
           m.aliases = row.aliases`,
      { batch }
    );
  }
}

async function seedDemoDataset() {
  const products = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'products.json'), 'utf8'));
  const tickets = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'tickets.json'), 'utf8'));

  console.log(`[seed] Seeding demo dataset (${products.length} products, ${tickets.length} tickets)...`);
  for (const prod of products) {
    await runCypher(
      `MERGE (p:Product {parent_asin: $id})
       SET p.id = $id, p.name = $name, p.title = $name, p.category = $category, p.price = $price`,
      { id: prod.id, name: prod.name, category: prod.category, price: prod.price }
    );

    for (const feat of prod.features || []) {
      const featName = `${feat.name}: ${feat.value}`;
      await runCypher(
        `MERGE (f:Feature {name: $featName})
         SET f.value = $featVal
         WITH f
         MATCH (p:Product {parent_asin: $id})
         MERGE (p)-[:HAS_FEATURE]->(f)`,
        { featName, featVal: feat.value, id: prod.id }
      );
    }

    for (const targetName of prod.compatibilities || []) {
      await runCypher(
        `MERGE (m:ApplianceModel {name: $targetName})
         WITH m
         MATCH (p:Product {parent_asin: $id})
         MERGE (p)-[:COMPATIBLE_WITH]->(m)`,
        { targetName, id: prod.id }
      );
    }

    for (const targetName of prod.incompatibilities || []) {
      await runCypher(
        `MERGE (m:ApplianceModel {name: $targetName})
         WITH m
         MATCH (p:Product {parent_asin: $id})
         MERGE (p)-[:INCOMPATIBLE_WITH]->(m)`,
        { targetName, id: prod.id }
      );
    }
  }

  for (const t of tickets) {
    const ticketText = `${t.question} - Resolution: ${t.resolution}`;
    await runCypher(
      `MERGE (tk:Ticket {id: $id})
       SET tk.text = $text, tk.question = $question, tk.symptom = $symptom, tk.category = $category
       WITH tk
       MERGE (p:Product {name: $prodName})
       ON CREATE SET p.parent_asin = $prodName, p.id = $prodName
       MERGE (tk)-[:ABOUT]->(p)
       MERGE (i:Issue {name: $symptom})
       MERGE (s:Solution {name: $resolution})
       MERGE (p)-[:HAS_ISSUE]->(i)
       MERGE (i)-[:RESOLVED_BY]->(s)`,
      {
        id: t.id,
        text: ticketText,
        question: t.question,
        symptom: t.symptom,
        category: t.category,
        prodName: t.product,
        resolution: t.resolution,
      }
    );
  }
}

async function seed() {
  const args = process.argv.slice(2);
  const useDemo = args.includes('--demo') || config.dataMode === 'demo';
  const confirmReset = args.includes('--confirm-reset');

  console.log(`🌱 Starting Neo4j Knowledge Graph construction (mode: ${useDemo ? 'demo' : 'real'})...`);

  const conn = await verifyConnectivity();
  if (!conn.ok) {
    console.error(`❌ ${conn.error}`);
    process.exitCode = 1;
    return;
  }

  try {
    if (confirmReset) {
      console.log('⚠️ --confirm-reset provided: clearing existing graph nodes and relationships...');
      await runCypher(`MATCH (n) DETACH DELETE n`);
    }

    console.log('Creating Neo4j constraints & indexes...');
    await createSchemaIndexes();

    if (useDemo) {
      await seedDemoDataset();
    } else {
      await seedRealDataset();
    }

    const nodeCounts = await runCypher(`MATCH (n) RETURN labels(n)[0] AS label, count(n) AS count`);
    const relCounts = await runCypher(`MATCH ()-[r]->() RETURN type(r) AS type, count(r) AS count`);

    console.log('\n✅ Knowledge Graph Seeding Complete!');
    console.log('--- Node Counts ---');
    nodeCounts.forEach(r => console.log(`  ${r.get('label')}: ${r.get('count').toInt ? r.get('count').toInt() : r.get('count')}`));
    console.log('--- Relationship Counts ---');
    relCounts.forEach(r => console.log(`  ${r.get('type')}: ${r.get('count').toInt ? r.get('count').toInt() : r.get('count')}`));
  } catch (err) {
    console.error('❌ Error during seeding:', err.message);
    process.exitCode = 1;
  } finally {
    await closeDriver();
  }
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  seed();
}
