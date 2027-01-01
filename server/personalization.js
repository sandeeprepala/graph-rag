import { config } from './config.js';
import { Order } from './models/Order.js';
import { isMongoConnected } from './db/mongo.js';
import {
  getAllProducts,
  getProductByAsin,
  getProductCompatibility,
  summarizeProductCard,
} from './catalogStore.js';
import { canonicalizeModel } from './modelNormalization.js';
import { retrieveHybrid } from './retrieval.js';

export async function getCustomerPurchaseContext(userId, overrideHistory = null) {
  let purchasedRaw = [];

  if (Array.isArray(overrideHistory)) {
    purchasedRaw = overrideHistory.map((item, idx) => ({
      parent_asin: item.parent_asin,
      purchasedAt: item.purchasedAt || new Date(Date.now() - idx * 86400000),
      quantity: item.quantity || 1,
    }));
  } else if (userId && isMongoConnected()) {
    const orders = await Order.find({ userId, archived: { $ne: true } }).sort({ createdAt: -1 }).limit(20).lean();
    for (const ord of orders) {
      if (ord.domain && ord.domain !== 'electronics') continue;
      for (const it of ord.items || []) {
        purchasedRaw.push({
          parent_asin: it.parent_asin,
          purchasedAt: ord.createdAt,
          quantity: it.quantity || 1,
        });
      }
    }
  }

  const seen = new Set();
  const purchasedProducts = [];
  const brandCounts = new Map();
  const categoryCounts = new Map();

  for (const entry of purchasedRaw) {
    if (!entry.parent_asin || seen.has(entry.parent_asin)) continue;
    const prod = getProductByAsin(entry.parent_asin);
    if (!prod) continue;
    seen.add(entry.parent_asin);

    const compat = getProductCompatibility(prod.parent_asin);
    purchasedProducts.push({
      ...prod,
      purchasedAt: entry.purchasedAt,
      compat,
    });

    if (prod.brand) brandCounts.set(prod.brand, (brandCounts.get(prod.brand) || 0) + 1);
    if (prod.category) categoryCounts.set(prod.category, (categoryCounts.get(prod.category) || 0) + 1);
  }

  return {
    hasHistory: purchasedProducts.length > 0,
    purchasedProducts,
    purchasedAsins: new Set(purchasedProducts.map(p => p.parent_asin)),
    brandCounts,
    categoryCounts,
  };
}

export function assessCompatibilityWithHistory(candidate, purchaseContext) {
  if (!purchaseContext || !purchaseContext.hasHistory) {
    return { state: 'unknown', score: 0, reason: null, matchedAsin: null };
  }

  const candCompat = getProductCompatibility(candidate.parent_asin);
  const candParts = new Set([
    ...(candidate.part_numbers || []),
    ...(candCompat.parts || []),
    ...(candCompat.replaces || []).map(r => r.part),
  ].map(s => String(s).toUpperCase()));

  // 1. Check explicit incompatibility first
  for (const owned of purchaseContext.purchasedProducts) {
    const ownedModel = owned.model_number ? owned.model_number.toUpperCase() : '';
    const ownedBrand = (owned.brand || '').toLowerCase();
    for (const inc of candCompat.incompatible || []) {
      const t = String(inc.target || '').toUpperCase();
      if ((ownedModel && t.includes(ownedModel)) || (ownedBrand && t.toLowerCase().includes(ownedBrand))) {
        return {
          state: 'incompatible',
          score: -1,
          reason: `Explicitly incompatible with ${owned.name} (${inc.evidence || t})`,
          matchedAsin: owned.parent_asin,
        };
      }
    }
  }

  // 2. Check explicit model / part-number compatibility
  for (const owned of purchaseContext.purchasedProducts) {
    const ownedParts = new Set([
      ...(owned.part_numbers || []),
      ...(owned.compat?.parts || []),
      ...(owned.compat?.replaces || []).map(r => r.part),
      owned.model_number,
    ].filter(Boolean).map(s => String(s).toUpperCase()));

    // Direct part overlap (e.g. candidate replaces owned part or shares exact part number)
    for (const p of candParts) {
      if (ownedParts.has(p) && candidate.parent_asin !== owned.parent_asin) {
        return {
          state: 'compatible',
          score: 1.0,
          reason: `Replacement / matching part (${p}) for your ${owned.name}`,
          matchedAsin: owned.parent_asin,
        };
      }
    }

    // Candidate COMPATIBLE_WITH owned model number (canonicalized across aliases)
    const ownedCanonModel = owned.model_number
      ? canonicalizeModel(owned.model_number, owned.brand, owned.title)
      : '';
    for (const comp of candCompat.compatible || []) {
      const targetUpper = String(comp.target || '').toUpperCase();
      const targetCanon = canonicalizeModel(comp.target, '', '');
      const exactModelMatch =
        (owned.model_number && targetUpper.includes(owned.model_number.toUpperCase())) ||
        (ownedCanonModel && targetCanon && targetCanon.toLowerCase() === ownedCanonModel.toLowerCase());
      if (exactModelMatch) {
        return {
          state: 'compatible',
          score: 1.0,
          reason: `Compatible with your ${owned.name} (${ownedCanonModel || owned.model_number})`,
          matchedAsin: owned.parent_asin,
        };
      }
    }
  }

  // 3. Appliance-brand compatibility statement (weaker than explicit model match)
  for (const owned of purchaseContext.purchasedProducts) {
    if (!owned.brand) continue;
    const ownedBrandLower = owned.brand.toLowerCase();
    for (const comp of candCompat.compatible || []) {
      const targetLower = String(comp.target || '').toLowerCase();
      if (targetLower.includes(ownedBrandLower)) {
        return {
          state: 'brand_model_match',
          score: 0.55,
          reason: `Listed as compatible with ${owned.brand} appliances (verify your exact model)`,
          matchedAsin: owned.parent_asin,
        };
      }
    }
  }

  return { state: 'unknown', score: 0, reason: null, matchedAsin: null };
}

function computeProductQualityScore(p) {
  const rating = typeof p.average_rating === 'number' ? p.average_rating / 5 : 0.6;
  const pop = typeof p.rating_number === 'number' && p.rating_number > 0
    ? Math.min(Math.log10(p.rating_number + 1) / 3.5, 1)
    : 0.2;
  return Number((0.7 * rating + 0.3 * pop).toFixed(4));
}

export async function personalizedProductSearch({
  query = '',
  userId = null,
  overrideHistory = null,
  category = '',
  brand = '',
  minPrice = null,
  maxPrice = null,
  inStockOnly = false,
  page = 1,
  limit = 20,
  personalize = true,
} = {}) {
  const allProducts = getAllProducts();
  const purchaseContext = personalize
    ? await getCustomerPurchaseContext(userId, overrideHistory)
    : { hasHistory: false, purchasedProducts: [], purchasedAsins: new Set(), brandCounts: new Map(), categoryCounts: new Map() };

  // 1. Compute Query Relevance via Hybrid BM25 + Semantic Search when query is non-empty
  const queryScores = new Map();
  const trimmedQuery = String(query || '').trim();
  if (trimmedQuery) {
    const retrieved = await retrieveHybrid(trimmedQuery, 120);
    for (const doc of retrieved) {
      const prev = queryScores.get(doc.parent_asin) || 0;
      if (doc.score > prev) queryScores.set(doc.parent_asin, doc.score);
    }

    // Direct lexical boost for exact ASIN / model / part match in title
    const qLower = trimmedQuery.toLowerCase();
    const qTokens = qLower.split(/\s+/).filter(t => t.length >= 2);
    for (const p of allProducts) {
      const haystack = `${p.parent_asin} ${p.title} ${p.brand} ${p.model_number || ''} ${(p.part_numbers || []).join(' ')}`.toLowerCase();
      if (p.parent_asin.toLowerCase() === qLower || (p.model_number && p.model_number.toLowerCase() === qLower)) {
        queryScores.set(p.parent_asin, 1.0);
      } else if (qTokens.length > 0) {
        const hits = qTokens.filter(t => haystack.includes(t)).length;
        if (hits > 0) {
          const lex = hits / qTokens.length;
          const cur = queryScores.get(p.parent_asin) || 0;
          queryScores.set(p.parent_asin, Math.max(cur, lex * 0.85));
        }
      }
    }
  }

  // Normalize query scores to [0..1]
  let maxQ = 0;
  for (const v of queryScores.values()) if (v > maxQ) maxQ = v;

  // 2. Filter catalog
  let filtered = allProducts.filter(p => {
    if (category && p.category !== category) return false;
    if (brand && p.brand !== brand) return false;
    if (inStockOnly && (typeof p.price !== 'number' || p.price <= 0)) return false;
    if (minPrice != null && (typeof p.price !== 'number' || p.price < minPrice)) return false;
    if (maxPrice != null && (typeof p.price !== 'number' || p.price > maxPrice)) return false;
    if (trimmedQuery && (queryScores.get(p.parent_asin) || 0) <= 0.05) return false;
    return true;
  });

  // 3. Score and rank candidates
  const { wQuery, wCompat, wHistory, wBrand, wQuality } = config.personalization;

  const scored = filtered.map(p => {
    const queryRel = trimmedQuery && maxQ > 0 ? (queryScores.get(p.parent_asin) || 0) / maxQ : 0.5;
    const quality = computeProductQualityScore(p);

    if (!purchaseContext.hasHistory) {
      const baseScore = trimmedQuery ? (0.85 * queryRel + 0.15 * quality) : quality;
      return {
        ...summarizeProductCard(p),
        score: Number(baseScore.toFixed(4)),
        compatibilityState: 'unknown',
        explanations: [],
        scoreBreakdown: {
          queryRelevance: Number(queryRel.toFixed(3)),
          graphCompatibility: 0,
          purchaseHistoryRelevance: 0,
          brandPreference: 0,
          productQuality: Number(quality.toFixed(3)),
        },
      };
    }

    const compat = assessCompatibilityWithHistory(p, purchaseContext);
    const graphCompat = compat.state === 'incompatible' ? -1 : compat.score;

    const historyRel = purchaseContext.categoryCounts.has(p.category) ? 1.0 : 0;
    const brandPref = p.brand && purchaseContext.brandCounts.has(p.brand) ? 1.0 : 0;

    let finalScore =
      wQuery * queryRel +
      wCompat * Math.max(0, graphCompat) +
      wHistory * historyRel +
      wBrand * brandPref +
      wQuality * quality;

    if (compat.state === 'incompatible') {
      finalScore = Math.max(0, finalScore - 0.8);
    }

    const explanations = [];
    if (compat.reason) explanations.push(compat.reason);
    if (historyRel > 0 && compat.state === 'unknown') {
      explanations.push(`Related to your previous ${p.category} purchase`);
    }

    return {
      ...summarizeProductCard(p),
      score: Number(finalScore.toFixed(4)),
      compatibilityState: compat.state,
      explanations,
      scoreBreakdown: {
        queryRelevance: Number(queryRel.toFixed(3)),
        graphCompatibility: Number(graphCompat.toFixed(3)),
        purchaseHistoryRelevance: historyRel,
        brandPreference: brandPref,
        productQuality: Number(quality.toFixed(3)),
      },
    };
  });

  scored.sort((a, b) => b.score - a.score);

  const total = scored.length;
  const safePage = Math.max(1, page);
  const safeLimit = Math.min(60, Math.max(1, limit));
  const start = (safePage - 1) * safeLimit;
  const items = scored.slice(start, start + safeLimit);

  return {
    items,
    total,
    page: safePage,
    limit: safeLimit,
    totalPages: Math.max(1, Math.ceil(total / safeLimit)),
    personalized: purchaseContext.hasHistory,
    purchasedCount: purchaseContext.purchasedProducts.length,
  };
}

export async function getDynamicRecommendations({
  userId = null,
  overrideHistory = null,
  currentAsin = null,
  limit = 8,
} = {}) {
  const allProducts = getAllProducts();
  const purchasablePool = allProducts.filter(p => typeof p.price === 'number' && p.price > 0 && p.images?.length > 0);
  const pool = purchasablePool.length >= 20 ? purchasablePool : allProducts;

  const purchaseContext = await getCustomerPurchaseContext(userId, overrideHistory);

  // Popular fallback for guests / new users
  const popular = [...pool]
    .sort((a, b) => computeProductQualityScore(b) - computeProductQualityScore(a))
    .slice(0, limit)
    .map(p => ({ ...summarizeProductCard(p), compatibilityState: 'unknown', explanations: ['Top-rated electronics item'] }));

  const FEATURED_PAIRS = [
    { device: 'Dell Laptop', accessory: 'AC / USB-C Charger', terms: ['dell', 'charger'] },
    { device: 'Samsung TV', accessory: 'Voice Replacement Remote', terms: ['samsung', 'remote'] },
    { device: 'Camera', accessory: 'Battery & Charger Kit', terms: ['camera', 'battery', 'charger'] },
    { device: 'Headphones / Audio', accessory: 'Bluetooth Transmitter / Cable', terms: ['audio', 'transmitter'] },
    { device: 'Garmin Smartwatch', accessory: 'Replacement Band', terms: ['garmin', 'band'] },
    { device: 'Lenovo Chromebook', accessory: '65W USB-C Charger', terms: ['lenovo', 'usb-c', 'charger'] },
    { device: 'Apple Devices', accessory: 'MFi Lightning Cable', terms: ['lightning', 'cable'] },
    { device: 'Home Network', accessory: 'Portable Wi-Fi Router', terms: ['router', 'wireless'] },
    { device: 'Windows Laptop', accessory: 'Ultrathin Touch Mouse', terms: ['logitech', 'mouse'] },
    { device: 'USB Peripherals', accessory: 'USB 3.0 Extension Cable', terms: ['usb', 'extension', 'cable'] },
    { device: 'Sony Smartwatch', accessory: 'Screen Protector', terms: ['sony', 'watch'] },
    { device: 'Gaming Laptop', accessory: 'IdeaPad / SSD Laptop', terms: ['lenovo', 'laptop'] },
  ];

  const usedFeatured = new Set();
  const featuredApplianceProducts = [];
  for (const fp of FEATURED_PAIRS) {
    const match = pool.find(p => {
      if (usedFeatured.has(p.parent_asin)) return false;
      const hay = `${p.title} ${p.brand} ${p.category}`.toLowerCase();
      return fp.terms.every(t => hay.includes(t));
    }) || pool.find(p => {
      if (usedFeatured.has(p.parent_asin)) return false;
      const hay = `${p.title} ${p.brand} ${p.category}`.toLowerCase();
      return fp.terms.some(t => hay.includes(t));
    });

    if (match) {
      usedFeatured.add(match.parent_asin);
      featuredApplianceProducts.push({
        ...summarizeProductCard(match),
        compatibilityState: 'unknown',
        explanations: [`${fp.device} → ${fp.accessory}`],
      });
    }
  }

  let compatibleWithPurchases = [];
  let replacementParts = [];
  let recommendedForYou = popular;
  let recentlyPurchased = [];

  if (purchaseContext.hasHistory) {
    recentlyPurchased = purchaseContext.purchasedProducts.slice(0, limit).map(summarizeProductCard);

    const compatCandidates = [];
    const partCandidates = [];

    for (const p of pool) {
      if (purchaseContext.purchasedAsins.has(p.parent_asin)) continue;
      const c = assessCompatibilityWithHistory(p, purchaseContext);
      if (c.state === 'compatible' || c.state === 'brand_model_match') {
        const card = {
          ...summarizeProductCard(p),
          compatibilityState: c.state,
          explanations: [c.reason],
          _score: c.score + 0.2 * computeProductQualityScore(p),
        };
        compatCandidates.push(card);
        if (p.category?.toLowerCase().includes('part') || (p.part_numbers || []).length > 0) {
          partCandidates.push(card);
        }
      }
    }

    compatCandidates.sort((a, b) => b._score - a._score);
    partCandidates.sort((a, b) => b._score - a._score);

    compatibleWithPurchases = compatCandidates.slice(0, limit);
    replacementParts = partCandidates.slice(0, limit);
    recommendedForYou = compatCandidates.length > 0 ? compatCandidates.slice(0, limit) : popular;
  }

  let relatedProducts = [];
  if (currentAsin) {
    const current = getProductByAsin(currentAsin);
    if (current) {
      relatedProducts = pool
        .filter(p => p.parent_asin !== currentAsin && p.category === current.category)
        .sort((a, b) => computeProductQualityScore(b) - computeProductQualityScore(a))
        .slice(0, limit)
        .map(summarizeProductCard);
    }
  }

  return {
    personalized: purchaseContext.hasHistory,
    featuredApplianceProducts,
    compatibleWithPurchases,
    replacementParts,
    recommendedForYou,
    recentlyPurchased,
    relatedProducts,
  };
}

export function getRelatedItemsDirectory() {
  const allProducts = getAllProducts();
  const purchasablePool = allProducts.filter(p => typeof p.price === 'number' && p.price > 0 && p.images?.length > 0);
  const pool = purchasablePool.length >= 20 ? purchasablePool : allProducts;

  const accessoryRegex = /\b(cable|cord|charger|adapter|splitter|band|strap|case|cover|protector|mount|earpad|cushion|battery|batteries|remote|stand|tripod|sleeve|bag|film|extender|transmitter|receiver|ink|toner|bulb|keyboard)\b/i;

  const TARGET_GROUPS = [
    {
      label: 'Laptop / Notebook',
      mainRegex: /\b(laptop|notebook|chromebook|ideapad|macbook)\b/i,
      minPrice: 120,
      subTerms: ['usb-c charger', 'laptop charger', 'wireless mouse', 'laptop sleeve'],
    },
    {
      label: 'Television / Smart TV',
      mainRegex: /\b(smart tv|4k hdr|television|oled tv|qled tv)\b/i,
      minPrice: 150,
      subTerms: ['tv remote', 'hdmi cable', 'wall mount', 'audio transmitter'],
    },
    {
      label: 'Digital Camera',
      mainRegex: /\b(digital camera|powershot|pixpro|camcorder|dslr)\b/i,
      minPrice: 80,
      subTerms: ['camera battery', 'camera tripod', 'camera lens', 'sd card'],
    },
    {
      label: 'Headphones / Audio',
      mainRegex: /\b(headphones|earbuds|headset)\b/i,
      minPrice: 30,
      subTerms: ['audio cable', 'ear cushion', 'bluetooth adapter', 'charger cable'],
    },
    {
      label: 'Wireless Router',
      mainRegex: /\b(wireless.*router|wi-fi router|portable router)\b/i,
      minPrice: 24,
      subTerms: ['ethernet cable', 'wifi adapter', 'power adapter', 'range extender'],
    },
    {
      label: 'Bluetooth Speaker',
      mainRegex: /\b(bluetooth speaker|wireless speaker|soundbar)\b/i,
      minPrice: 30,
      subTerms: ['aux cable', 'usb-c cable', 'power cord', 'wall mount'],
    },
    {
      label: 'Photo / Mobile Printer',
      mainRegex: /\b(step printer|photo printer|laser printer|inkjet printer)\b/i,
      minPrice: 50,
      subTerms: ['printer cable', 'usb cable', 'power cord', 'photo paper'],
    },
    {
      label: 'Computer Monitor',
      mainRegex: /\b(gaming monitor|ips monitor|led monitor|computer monitor|4k monitor)\b/i,
      minPrice: 80,
      subTerms: ['hdmi cable', 'displayport', 'vga cable', 'monitor stand'],
    },
    {
      label: 'Smartwatch / Fitness',
      mainRegex: /\b(smartwatch|fitness tracker|activity tracker|gps watch)\b/i,
      minPrice: 40,
      subTerms: ['watch band', 'screen protector', 'charging cable', 'silicone band'],
    },
    {
      label: 'Tablet / E-Reader',
      mainRegex: /\b(tablet|ipad|kindle|fire hd)\b/i,
      minPrice: 60,
      subTerms: ['lightning cable', 'usb-c charger', 'screen protector', 'tablet case'],
    },
  ];

  const usedMain = new Set();
  const rows = [];

  for (const grp of TARGET_GROUPS) {
    const mainProd = pool.find(p => {
      if (usedMain.has(p.parent_asin)) return false;
      if ((p.price || 0) < grp.minPrice) return false;
      const hay = `${p.title} ${p.category}`;
      return grp.mainRegex.test(hay) && !accessoryRegex.test(p.title);
    }) || pool.find(p => {
      if (usedMain.has(p.parent_asin)) return false;
      const hay = `${p.title} ${p.category}`;
      return grp.mainRegex.test(hay) && !accessoryRegex.test(p.title);
    });

    if (!mainProd) continue;
    usedMain.add(mainProd.parent_asin);

    const subProducts = [];
    const usedSub = new Set([mainProd.parent_asin]);

    // 1. Prioritize products sharing part numbers / compatibility with mainProd
    const mainParts = new Set((mainProd.part_numbers || []).map(s => s.toUpperCase()));
    if (mainParts.size > 0) {
      for (const cand of pool) {
        if (usedSub.has(cand.parent_asin)) continue;
        const sharesPart = (cand.part_numbers || []).some(pt => mainParts.has(pt.toUpperCase()));
        if (sharesPart) {
          usedSub.add(cand.parent_asin);
          subProducts.push({
            ...summarizeProductCard(cand),
            relationNote: 'Shared compatible part number',
          });
          if (subProducts.length >= 4) break;
        }
      }
    }

    // 2. Fill remaining slots with compatible accessories (chargers, cables, cases, mounts, etc.)
    for (const subTerm of grp.subTerms) {
      if (subProducts.length >= 4) break;
      const toks = subTerm.split(' ');
      const cand = pool.find(p => {
        if (usedSub.has(p.parent_asin)) return false;
        const hay = `${p.title} ${p.brand} ${p.category}`.toLowerCase();
        return toks.every(t => hay.includes(t)) && accessoryRegex.test(p.title);
      }) || pool.find(p => {
        if (usedSub.has(p.parent_asin)) return false;
        const hay = `${p.title} ${p.brand} ${p.category}`.toLowerCase();
        return toks.every(t => hay.includes(t));
      });

      if (cand) {
        usedSub.add(cand.parent_asin);
        subProducts.push({
          ...summarizeProductCard(cand),
          relationNote: `Compatible ${subTerm}`,
        });
      }
    }

    rows.push({
      categoryLabel: grp.label,
      product: summarizeProductCard(mainProd),
      compatibleSubProducts: subProducts,
    });
  }

  return rows;
}
