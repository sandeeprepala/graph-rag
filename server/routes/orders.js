import express from 'express';
import { Order } from '../models/Order.js';
import { Cart } from '../models/Cart.js';
import { requireMongo } from '../db/mongo.js';
import { requireAuth } from '../middleware/auth.js';
import { getProductByAsin } from '../catalogStore.js';

const router = express.Router();

router.get('/', requireMongo, requireAuth, async (req, res) => {
  try {
    const orders = await Order.find({ userId: req.user.id }).sort({ createdAt: -1 }).lean();
    res.json({ orders });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * Simulated Purchase Endpoint:
 * Accepts either `{ items: [{ parent_asin, quantity }] }` (Buy Now)
 * or `{ fromCart: true }` (Checkout Cart).
 * Validates prices server-side from catalogStore.
 */
router.post('/', requireMongo, requireAuth, async (req, res) => {
  try {
    const { items: directItems, fromCart } = req.body || {};
    let requestedItems = [];

    if (fromCart) {
      const cart = await Cart.findOne({ userId: req.user.id });
      if (!cart || cart.items.length === 0) {
        return res.status(400).json({ error: 'Your cart is empty.' });
      }
      requestedItems = cart.items.map(i => ({ parent_asin: i.parent_asin, quantity: i.quantity }));
    } else if (Array.isArray(directItems) && directItems.length > 0) {
      requestedItems = directItems;
    } else {
      return res.status(400).json({ error: 'Provide items or set fromCart=true.' });
    }

    const orderItems = [];
    let totalAmount = 0;

    for (const raw of requestedItems) {
      const qty = Number.parseInt(raw.quantity ?? 1, 10);
      if (!raw.parent_asin || !Number.isFinite(qty) || qty < 1 || qty > 50) {
        return res.status(400).json({ error: 'Invalid item or quantity.' });
      }
      const prod = getProductByAsin(raw.parent_asin);
      if (!prod) {
        return res.status(404).json({ error: `Product ${raw.parent_asin} not found in catalog.` });
      }
      if (typeof prod.price !== 'number' || prod.price <= 0) {
        return res.status(400).json({
          error: `Product "${prod.name}" (${prod.parent_asin}) has no verified price and cannot be purchased.`,
        });
      }

      const lineTotal = prod.price * qty;
      totalAmount += lineTotal;
      orderItems.push({
        parent_asin: prod.parent_asin,
        name: prod.name,
        quantity: qty,
        priceAtPurchase: prod.price,
        brand: prod.brand || '',
        modelOrPart: prod.model_number || prod.part_numbers?.[0] || '',
        image: (prod.images && prod.images[0]) || '',
      });
    }

    const order = await Order.create({
      userId: req.user.id,
      items: orderItems,
      totalAmount: Number(totalAmount.toFixed(2)),
      currency: 'USD',
      status: 'SIMULATED_COMPLETED',
      isSimulated: true,
    });

    if (fromCart) {
      await Cart.updateOne({ userId: req.user.id }, { $set: { items: [] } });
    }

    res.status(201).json({
      message: 'Simulated purchase confirmed.',
      order,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
