import fs from 'fs';
import path from 'path';
import { config } from './config.js';

let productsCache = null;
let productsByAsin = null;
let reviewsByAsin = null;
let compatByAsin = null;
let facetCache = null;

export function initCatalogStore() {
  if (productsCache) return;

  const productsPath = path.join(config.processedDir, 'products.json');
  const reviewsPath = path.join(config.processedDir, 'reviews.json');
  const relsPath = path.join(config.processedDir, 'relationships.json');

  if (config.dataMode !== 'demo' && fs.existsSync(productsPath)) {
    productsCache = JSON.parse(fs.readFileSync(productsPath, 'utf8'));
  } else {
    const demoProducts = JSON.parse(fs.readFileSync(path.join(config.dataDir, 'products.json'), 'utf8'));
    productsCache = demoProducts.map(p => ({
      ...p,
      parent_asin: p.id,
      title: p.name,
      brand: 'Acme',
      currency: 'USD',
      images: [],
      average_rating: 4.5,
      rating_number: 10,
      model_number: p.id,
      part_numbers: [],
      reviews_count: 0,
    }));
  }

  productsByAsin = new Map(productsCache.map(p => [p.parent_asin, p]));

  reviewsByAsin = new Map();
  if (fs.existsSync(reviewsPath)) {
    const reviews = JSON.parse(fs.readFileSync(reviewsPath, 'utf8'));
    for (const r of reviews) {
      const list = reviewsByAsin.get(r.parent_asin) || [];
      list.push(r);
      reviewsByAsin.set(r.parent_asin, list);
    }
  }

  compatByAsin = new Map();
  if (fs.existsSync(relsPath)) {
    const rels = JSON.parse(fs.readFileSync(relsPath, 'utf8'));
    for (const r of rels) {
      if (!r.source_asin) continue;
      if (!['COMPATIBLE_WITH', 'INCOMPATIBLE_WITH', 'REPLACES', 'HAS_PART_NUMBER', 'CONTAINS'].includes(r.type)) {
        continue;
      }
      const entry = compatByAsin.get(r.source_asin) || {
        compatible: [],
        incompatible: [],
        replaces: [],
        parts: [],
      };
      if (r.type === 'COMPATIBLE_WITH') entry.compatible.push({ target: r.toKey, evidence: r.evidence });
      if (r.type === 'INCOMPATIBLE_WITH') entry.incompatible.push({ target: r.toKey, evidence: r.evidence });
      if (r.type === 'REPLACES') entry.replaces.push({ part: r.toKey, evidence: r.evidence });
      if (r.type === 'HAS_PART_NUMBER' || r.type === 'CONTAINS') entry.parts.push(r.toKey);
      compatByAsin.set(r.source_asin, entry);
    }
  }

  const categoryCounts = new Map();
  const brandCounts = new Map();
  for (const p of productsCache) {
    if (p.category) categoryCounts.set(p.category, (categoryCounts.get(p.category) || 0) + 1);
    if (p.brand) brandCounts.set(p.brand, (brandCounts.get(p.brand) || 0) + 1);
  }

  facetCache = {
    categories: Array.from(categoryCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
    brands: Array.from(brandCounts.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count),
  };
}

export function getAllProducts() {
  initCatalogStore();
  return productsCache;
}

export function getProductByAsin(asin) {
  initCatalogStore();
  return productsByAsin.get(asin) || null;
}

export function getProductReviews(asin) {
  initCatalogStore();
  return reviewsByAsin.get(asin) || [];
}

export function getProductCompatibility(asin) {
  initCatalogStore();
  return compatByAsin.get(asin) || { compatible: [], incompatible: [], replaces: [], parts: [] };
}

export function getCatalogFacets() {
  initCatalogStore();
  return facetCache;
}

export function summarizeProductCard(p) {
  return {
    parent_asin: p.parent_asin,
    name: p.name,
    title: p.title,
    brand: p.brand || '',
    category: p.category || 'Appliances',
    price: p.price ?? null,
    currency: p.currency || 'USD',
    purchasable: typeof p.price === 'number' && p.price > 0,
    image: (p.images && p.images[0]) || '',
    images: p.images || [],
    average_rating: p.average_rating ?? null,
    rating_number: p.rating_number ?? 0,
    model_number: p.model_number || null,
    part_numbers: p.part_numbers || [],
    reviews_count: p.reviews_count ?? 0,
  };
}
