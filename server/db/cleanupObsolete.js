import { config } from '../config.js';
import { connectMongo } from './mongo.js';
import { Cart } from '../models/Cart.js';
import { Order } from '../models/Order.js';
import { getAllProducts } from '../catalogStore.js';
import { verifyConnectivity, runCypher, closeDriver } from '../neo4j.js';

async function cleanup() {
  // 1. MongoDB cleanup: clear obsolete Appliances cart items & archive non-Electronics orders
  const mongoStatus = await connectMongo();
  if (mongoStatus.ok) {
    const electronicsAsins = new Set(getAllProducts().map(p => p.parent_asin));
    const carts = await Cart.find({});
    let cartCleared = 0;
    for (const c of carts) {
      const before = c.items.length;
      c.items = c.items.filter(it => electronicsAsins.has(it.parent_asin));
      if (c.items.length !== before) {
        await c.save();
        cartCleared++;
      }
    }

    const orders = await Order.find({ archived: { $ne: true } });
    let ordersArchived = 0;
    for (const o of orders) {
      const hasNonElectronics = (o.items || []).some(it => !electronicsAsins.has(it.parent_asin));
      if (hasNonElectronics) {
        o.archived = true;
        o.domain = 'appliances_archived';
        await o.save();
        ordersArchived++;
      }
    }
    console.log(`[cleanup] MongoDB: updated ${cartCleared} carts, archived ${ordersArchived} historical non-Electronics orders.`);
  } else {
    console.warn(`[cleanup] MongoDB skipped (${mongoStatus.error}).`);
  }

  // 2. Neo4j cleanup: verify database before deleting obsolete Appliances graph data
  const neoStatus = await verifyConnectivity();
  if (neoStatus.ok) {
    console.log(`[cleanup] Connected to Neo4j database "${config.neo4j.database}". Clearing obsolete graph nodes before Electronics re-seed...`);
    await runCypher(`MATCH (n) DETACH DELETE n`);
    console.log('[cleanup] Neo4j graph cleared.');
  } else {
    console.warn(`[cleanup] Neo4j skipped (${neoStatus.error}).`);
  }
  await closeDriver();
}

cleanup()
  .then(() => process.exit(0))
  .catch(err => {
    console.error('[cleanup] Error:', err);
    process.exit(1);
  });
