import express from 'express';
import { optionalAuth } from '../middleware/auth.js';
import {
  getCatalogFacets,
  getProductByAsin,
  getProductCompatibility,
  getProductReviews,
  summarizeProductCard,
} from '../catalogStore.js';
import { getDynamicRecommendations, getRelatedItemsDirectory, personalizedProductSearch } from '../personalization.js';

const router = express.Router();

router.get('/facets', (req, res) => {
  res.json(getCatalogFacets());
});

router.get('/related-items', (req, res) => {
  try {
    res.json({ items: getRelatedItemsDirectory() });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/recommendations', optionalAuth, async (req, res) => {
  try {
    const limit = Number.parseInt(req.query.limit || '8', 10);
    const currentAsin = req.query.asin || null;
    const data = await getDynamicRecommendations({
      userId: req.user?.id || null,
      currentAsin,
      limit: Number.isFinite(limit) ? limit : 8,
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/products', optionalAuth, async (req, res) => {
  try {
    const {
      q = '',
      category = '',
      brand = '',
      minPrice,
      maxPrice,
      inStockOnly,
      page = '1',
      limit = '20',
      personalize = 'true',
    } = req.query;

    const result = await personalizedProductSearch({
      query: String(q),
      userId: req.user?.id || null,
      category: String(category),
      brand: String(brand),
      minPrice: minPrice !== undefined && minPrice !== '' ? Number.parseFloat(minPrice) : null,
      maxPrice: maxPrice !== undefined && maxPrice !== '' ? Number.parseFloat(maxPrice) : null,
      inStockOnly: inStockOnly === 'true',
      page: Number.parseInt(page, 10) || 1,
      limit: Number.parseInt(limit, 10) || 20,
      personalize: personalize !== 'false',
    });
    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/products/:asin', optionalAuth, async (req, res) => {
  try {
    const prod = getProductByAsin(req.params.asin);
    if (!prod) {
      return res.status(404).json({ error: 'Product not found.' });
    }
    const reviews = getProductReviews(prod.parent_asin);
    const compatibility = getProductCompatibility(prod.parent_asin);

    res.json({
      product: {
        ...summarizeProductCard(prod),
        categories: prod.categories || [prod.category],
        features: prod.features || [],
        feature_bullets: prod.feature_bullets || [],
        description: prod.description || [],
        warranty: prod.warranty || null,
      },
      compatibility,
      reviews,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

export default router;
