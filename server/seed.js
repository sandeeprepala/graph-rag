import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { runCypher, closeDriver } from './neo4j.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function seed() {
  console.log('🌱 Starting Neo4j Knowledge Graph construction...');

  const productsPath = path.join(__dirname, 'data', 'products.json');
  const ticketsPath = path.join(__dirname, 'data', 'tickets.json');

  const products = JSON.parse(fs.readFileSync(productsPath, 'utf8'));
  const tickets = JSON.parse(fs.readFileSync(ticketsPath, 'utf8'));

  try {
    // 1. Graph Indexing Step: Create Indexes
    console.log('Creating Neo4j indexes...');
    await runCypher(`CREATE INDEX product_name_idx IF NOT EXISTS FOR (p:Product) ON (p.name)`);
    await runCypher(`CREATE INDEX feature_name_idx IF NOT EXISTS FOR (f:Feature) ON (f.name)`);
    await runCypher(`CREATE INDEX issue_name_idx IF NOT EXISTS FOR (i:Issue) ON (i.name)`);
    await runCypher(`CREATE INDEX ticket_id_idx IF NOT EXISTS FOR (t:Ticket) ON (t.id)`);

    // 2. Load Products and Features
    console.log(`Ingesting ${products.length} products...`);
    for (const prod of products) {
      await runCypher(
        `MERGE (p:Product {name: $name})
         SET p.id = $id, p.category = $category, p.price = $price`,
        { id: prod.id, name: prod.name, category: prod.category, price: prod.price }
      );

      for (const feat of prod.features) {
        await runCypher(
          `MERGE (f:Feature {name: $featName, value: $featVal})
           WITH f
           MATCH (p:Product {name: $prodName})
           MERGE (p)-[:HAS_FEATURE]->(f)`,
          { featName: feat.name, featVal: feat.value, prodName: prod.name }
        );
      }

      if (prod.compatibilities) {
        for (const targetName of prod.compatibilities) {
          await runCypher(
            `MERGE (target:Product {name: $targetName})
             WITH target
             MATCH (p:Product {name: $prodName})
             MERGE (p)-[:COMPATIBLE_WITH]->(target)`,
            { targetName, prodName: prod.name }
          );
        }
      }

      if (prod.incompatibilities) {
        for (const targetName of prod.incompatibilities) {
          await runCypher(
            `MERGE (target:Product {name: $targetName})
             WITH target
             MATCH (p:Product {name: $prodName})
             MERGE (p)-[:INCOMPATIBLE_WITH]->(target)`,
            { targetName, prodName: prod.name }
          );
        }
      }
    }

    // 3. Auto-generate SIMILAR_TO between products in the same category
    console.log('Generating SIMILAR_TO relationships...');
    await runCypher(
      `MATCH (p1:Product), (p2:Product)
       WHERE p1.category = p2.category AND p1.name < p2.name
       MERGE (p1)-[:SIMILAR_TO]->(p2)`
    );

    // 4. Load Tickets and Issues
    console.log(`Ingesting ${tickets.length} tickets...`);
    for (const t of tickets) {
      const ticketText = `${t.question} - Resolution: ${t.resolution}`;
      await runCypher(
        `MERGE (tk:Ticket {id: $id})
         SET tk.text = $text, tk.question = $question, tk.symptom = $symptom, tk.category = $category`,
        { id: t.id, text: ticketText, question: t.question, symptom: t.symptom, category: t.category }
      );

      // (Ticket)-[:ABOUT]->(Product)
      await runCypher(
        `MATCH (tk:Ticket {id: $tId})
         MERGE (p:Product {name: $prodName})
         MERGE (tk)-[:ABOUT]->(p)`,
        { tId: t.id, prodName: t.product }
      );

      // (Issue) + (Ticket)-[:DESCRIBES]->(Issue) + (Issue)-[:RESOLVES]->(Product)
      await runCypher(
        `MERGE (i:Issue {name: $symptom})
         SET i.category = $category, i.symptom = $symptom, i.solution = $resolution
         WITH i
         MATCH (tk:Ticket {id: $tId}), (p:Product {name: $prodName})
         MERGE (tk)-[:DESCRIBES]->(i)
         MERGE (i)-[:RESOLVES]->(p)`,
        { symptom: t.symptom, category: t.category, resolution: t.resolution, tId: t.id, prodName: t.product }
      );
    }

    // 5. Verification & Counts
    const nodeCounts = await runCypher(`
      MATCH (n)
      RETURN labels(n)[0] AS label, count(n) AS count
    `);

    const relCounts = await runCypher(`
      MATCH ()-[r]->()
      RETURN type(r) AS type, count(r) AS count
    `);

    console.log('\n✅ Knowledge Graph Seeding Complete!');
    console.log('--- Node Counts ---');
    nodeCounts.forEach(r => console.log(`  ${r.get('label')}: ${r.get('count').toInt ? r.get('count').toInt() : r.get('count')}`));
    console.log('--- Relationship Counts ---');
    relCounts.forEach(r => console.log(`  ${r.get('type')}: ${r.get('count').toInt ? r.get('count').toInt() : r.get('count')}`));

  } catch (err) {
    console.error('Error during seeding:', err);
    process.exitCode = 1;
  } finally {
    await closeDriver();
  }
}

seed();
