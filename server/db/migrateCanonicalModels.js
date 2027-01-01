import { verifyConnectivity, runCypher, closeDriver } from '../neo4j.js';
import { canonicalizeModel, buildModelAliasMap, parseModelComponents } from '../modelNormalization.js';

async function migrate() {
  const conn = await verifyConnectivity();
  if (!conn.ok) {
    throw new Error(conn.error);
  }

  console.log('[migrateModels] Fetching existing ProductModel nodes from Neo4j...');
  const records = await runCypher(`
    MATCH (m:ProductModel)
    OPTIONAL MATCH (p:Product)-[:HAS_MODEL]->(m)
    RETURN m.name AS name, collect(DISTINCT p.brand)[0] AS prodBrand, collect(DISTINCT p.title)[0] AS prodTitle
  `);

  const allNames = [];
  const contextByModel = new Map();
  for (const r of records) {
    const name = r.get('name');
    if (!name) continue;
    allNames.push(name);
    contextByModel.set(name, {
      brand: r.get('prodBrand') || '',
      title: r.get('prodTitle') || '',
    });
  }

  console.log(`[migrateModels] Analyzing ${allNames.length} ProductModel nodes...`);
  const { nameToCanonical } = buildModelAliasMap(allNames);

  // Refine bare codes that have a connected Product brand/title context
  const finalMap = new Map();
  const canonicalGroups = new Map();

  for (const name of allNames) {
    let canon = nameToCanonical.get(name) || name;
    const p = parseModelComponents(name);
    const ctx = contextByModel.get(name);
    if (p && !p.brand && !p.family && ctx && (ctx.brand || ctx.title)) {
      const contextualCanon = canonicalizeModel(name, ctx.brand, ctx.title);
      if (contextualCanon && contextualCanon.length > name.length) {
        canon = contextualCanon;
      }
    }
    finalMap.set(name, canon);
    const set = canonicalGroups.get(canon) || new Set();
    set.add(name);
    canonicalGroups.set(canon, set);
  }

  const mergeGroups = Array.from(canonicalGroups.entries()).filter(
    ([canon, aliases]) => aliases.size > 1 || !aliases.has(canon)
  );

  console.log(`[migrateModels] Found ${mergeGroups.length} ProductModel groups to canonicalize/merge.`);

  let mergedNodesCount = 0;
  for (const [canon, aliasSet] of mergeGroups) {
    const aliases = Array.from(aliasSet);
    await runCypher(
      `MERGE (c:ProductModel {name: $canon})
       SET c.canonical_name = $canon,
           c.aliases = $aliases`,
      { canon, aliases }
    );

    for (const dupName of aliases) {
      if (dupName === canon) continue;

      // Copy incoming Product -> dup relationships to Product -> canon preserving properties
      for (const relType of ['HAS_MODEL', 'COMPATIBLE_WITH', 'INCOMPATIBLE_WITH']) {
        await runCypher(
          `MATCH (p:Product)-[r:${relType}]->(dup:ProductModel {name: $dupName})
           MATCH (c:ProductModel {name: $canon})
           MERGE (p)-[r2:${relType}]->(c)
           SET r2 += properties(r)`,
          { dupName, canon }
        );
      }

      // Copy outgoing dup -> Brand relationships
      await runCypher(
        `MATCH (dup:ProductModel {name: $dupName})-[r:MANUFACTURED_BY]->(b:Brand)
         MATCH (c:ProductModel {name: $canon})
         MERGE (c)-[r2:MANUFACTURED_BY]->(b)
         SET r2 += properties(r)`,
        { dupName, canon }
      );

      // Update Product.model_number if it pointed to dupName
      await runCypher(
        `MATCH (p:Product)
         WHERE p.model_number = $dupName
         SET p.model_number = $canon`,
        { dupName, canon }
      );

      // Safely remove only the redundant duplicate ProductModel node
      await runCypher(
        `MATCH (dup:ProductModel {name: $dupName})
         DETACH DELETE dup`,
        { dupName }
      );
      mergedNodesCount++;
    }
  }

  console.log(`[migrateModels] Consolidated ${mergedNodesCount} duplicate ProductModel nodes safely.`);

  // Verify Dell Latitude E7450 traversal in Neo4j
  const e7450Check = await runCypher(`
    MATCH (p:Product {parent_asin: 'B076DKFYF9'})-[:HAS_MODEL]->(m:ProductModel)<-[:COMPATIBLE_WITH]-(acc:Product)
    RETURN p.parent_asin AS laptopAsin, m.name AS modelName, m.aliases AS aliases,
           collect(DISTINCT acc.parent_asin + ': ' + acc.name) AS compatibleAccessories
  `);

  if (e7450Check.length > 0) {
    const row = e7450Check[0];
    console.log('[migrateModels] Verified B076DKFYF9 2-hop traversal:', {
      laptopAsin: row.get('laptopAsin'),
      modelName: row.get('modelName'),
      aliases: row.get('aliases'),
      compatibleAccessories: row.get('compatibleAccessories'),
    });
  } else {
    console.log('[migrateModels] Note: B076DKFYF9 traversal returned 0 rows (checking direct edges)...');
  }
}

migrate()
  .then(async () => {
    await closeDriver();
    process.exit(0);
  })
  .catch(async err => {
    console.error('[migrateModels] Failed:', err.message);
    await closeDriver();
    process.exit(1);
  });
