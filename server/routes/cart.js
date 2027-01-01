import express from 'express';
import { Cart } from '../models/Cart.js';
import { requireMongo } from '../db/mongo.js';
import { requireAuth } from '../middleware/auth.js';
import { getProductByAsin, summarizeProductCard } from '../catalogStore.js';

const router = express.Router();

function hydrateCart(cartDoc) {
  const items = (cartDoc?.items || [])
    .map(item => {
      const prod = getProductByAsin(item.parent_asin);
      if (!prod) return null;
      return {
        ...summarizeProductCard(prod),
        quantity: item.quantity,
        lineTotal: typeof prod.price === 'number' ? Number((prod.price * item.quantity).toFixed(2)) : null,
      };
    })
    .filter(Boolean);

  const subtotal = Number(
    items.reduce((sum, it) => sum + (it.lineTotal || 0), 0).toFixed(2)
  );
  return { items, subtotal, currency: 'USD' };
}

router.get('/', requireMongo, requireAuth, async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: req.user.id });
    res.json(hydrateCart(cart));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/items', requireMongo, requireAuth, async (req, res) => {
  try {
    const { parent_asin, quantity = 1 } = req.body || {};
    const qty = Number.parseInt(quantity, 10);
    if (!parent_asin || !Number.isFinite(qty) || qty < 1 || qty > 50) {
      return res.status(400).json({ error: 'Valid parent_asin and quantity (1-50) are required.' });
    }

    const prod = getProductByAsin(parent_asin);
    if (!prod) {
      return res.status(404).json({ error: 'Product not found.' });
    }
    if (typeof prod.price !== 'number' || prod.price <= 0) {
      return res.status(400).json({ error: 'This product has no verified dataset price and cannot be purchased.' });
    }

    let cart = await Cart.findOne({ userId: req.user.id });
    if (!cart) {
      cart = await Cart.create({ userId: req.user.id, items: [{ parent_asin, quantity: qty }] });
    } else {
      const existing = cart.items.find(i => i.parent_asin === parent_asin);
      if (existing) {
        existing.quantity = Math.min(50, existing.quantity + qty);
      } else {
        cart.items.push({ parent_asin, quantity: qty });
      }
      await cart.save();
    }

    res.json(hydrateCart(cart));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.patch('/items/:asin', requireMongo, requireAuth, async (req, res) => {
  try {
    const qty = Number.parseInt(req.body?.quantity, 10);
    if (!Number.isFinite(qty) || qty < 1 || qty > 50) {
      return res.status(400).json({ error: 'Quantity must be between 1 and 50.' });
    }

    const cart = await Cart.findOne({ userId: req.user.id });
    if (!cart) return res.status(404).json({ error: 'Cart not found.' });

    const target = cart.items.find(i => i.parent_asin === req.params.asin);
    if (!target) return res.status(404).json({ error: 'Item not in cart.' });

    target.quantity = qty;
    await cart.save();
    res.json(hydrateCart(cart));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.delete('/items/:asin', requireMongo, requireAuth, async (req, res) => {
  try {
    const cart = await Cart.findOne({ userId: req.user.id });
    if (!cart) return res.json({ items: [], subtotal: 0, currency: 'USD' });

    cart.items = cart.items.filter(i => i.parent_asin !== req.params.asin);
    await cart.save();
    res.json(hydrateCart(cart));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
