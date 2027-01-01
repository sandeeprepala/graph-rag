import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import readline from 'readline';
import { config } from './config.js';
import { canonicalizeModel, buildModelAliasMap } from './modelNormalization.js';

const BRAND_ALIASES = new Map([
  ['samsung', 'Samsung'],
  ['apple', 'Apple'],
  ['sony', 'Sony'],
  ['dell', 'Dell'],
  ['hp', 'HP'],
  ['hewlett packard', 'HP'],
  ['lenovo', 'Lenovo'],
  ['asus', 'ASUS'],
  ['acer', 'Acer'],
  ['lg', 'LG'],
  ['lg electronics', 'LG'],
  ['logitech', 'Logitech'],
  ['anker', 'Anker'],
  ['belkin', 'Belkin'],
  ['garmin', 'Garmin'],
  ['fitbit', 'Fitbit'],
  ['bose', 'Bose'],
  ['jbl', 'JBL'],
  ['sennheiser', 'Sennheiser'],
  ['canon', 'Canon'],
  ['nikon', 'Nikon'],
  ['gopro', 'GoPro'],
  ['sandisk', 'SanDisk'],
  ['seagate', 'Seagate'],
  ['western digital', 'Western Digital'],
  ['wd', 'Western Digital'],
  ['microsoft', 'Microsoft'],
  ['nintendo', 'Nintendo'],
  ['roku', 'Roku'],
  ['amazon', 'Amazon'],
  ['tp-link', 'TP-Link'],
  ['netgear', 'Netgear'],
]);

const KNOWN_ELECTRONICS_BRANDS = [
  'Apple', 'Samsung', 'Sony', 'Dell', 'HP', 'Lenovo', 'ASUS', 'Acer', 'LG',
  'Logitech', 'Anker', 'Belkin', 'Garmin', 'Fitbit', 'Bose', 'JBL', 'Sennheiser',
  'Canon', 'Nikon', 'GoPro', 'SanDisk', 'Seagate', 'Western Digital', 'Microsoft',
  'Nintendo', 'Roku', 'Amazon', 'TP-Link', 'Netgear', 'Intel', 'AMD', 'NVIDIA',
  'Panasonic', 'Philips', 'Toshiba', 'Sharp', 'Vizio', 'TCL', 'Hisense', 'Polar',
  'iPhone', 'iPad', 'MacBook', 'Galaxy', 'Pixel', 'Kindle', 'PlayStation', 'Xbox',
];

const CONNECTOR_PATTERNS = [
  { name: 'USB-C', regex: /\b(?:usb-c|usb type-c|type-c|type c)\b/i },
  { name: 'USB-A', regex: /\b(?:usb-a|usb 3\.0|usb 2\.0|usb type-a)\b/i },
  { name: 'Micro-USB', regex: /\b(?:micro-usb|micro usb)\b/i },
  { name: 'Lightning', regex: /\blightning\b/i },
  { name: 'HDMI', regex: /\bhdmi\b/i },
  { name: 'DisplayPort', regex: /\b(?:displayport|mini displayport)\b/i },
  { name: 'VGA', regex: /\bvga\b/i },
  { name: '3.5mm Audio', regex: /\b(?:3\.5mm|3\.5 mm|aux jack)\b/i },
  { name: 'Ethernet / RJ45', regex: /\b(?:ethernet|rj45|rj-45)\b/i },
  { name: 'SD / MicroSD', regex: /\b(?:microsd|micro sd|sd card)\b/i },
  { name: 'SATA', regex: /\bsata\b/i },
  { name: 'RCA', regex: /\brca\b/i },
  { name: 'XLR', regex: /\bxlr\b/i },
];

const PROTOCOL_PATTERNS = [
  { name: 'Bluetooth', regex: /\bbluetooth(?:\s*\d\.\d)?\b/i },
  { name: 'Wi-Fi', regex: /\b(?:wi-fi|wifi|802\.11)\b/i },
  { name: 'USB Power Delivery (USB-PD)', regex: /\b(?:usb-pd|power delivery)\b/i },
  { name: 'Quick Charge', regex: /\bquick charge\b/i },
  { name: 'Thunderbolt', regex: /\bthunderbolt(?:\s*[34])?\b/i },
  { name: 'Qi Wireless', regex: /\bqi\s*(?:wireless|charging|certified)\b/i },
  { name: 'NFC', regex: /\bnfc\b/i },
  { name: 'NVMe / PCIe', regex: /\b(?:nvme|pcie)\b/i },
];

const SPEC_KEYS = [
  'Connectivity Technology', 'Connector Type', 'Compatible Devices', 'Wattage',
  'Voltage', 'Battery Capacity', 'Memory Storage Capacity', 'Screen Size',
  'Display Resolution Maximum', 'Color', 'Material', 'Item Weight',
  'Product Dimensions', 'Package Dimensions', 'Special features', 'Mounting Type',
];

function cleanText(str) {
  if (typeof str !== 'string') return '';
  return str.replace(/\s+/g, ' ').trim();
}

export function normalizeBrand(raw) {
  const cleaned = cleanText(raw).replace(/[.,;:/]+$/, '');
  if (!cleaned || cleaned.length < 2) return '';
  const lower = cleaned.toLowerCase();
  if (lower === 'unknown' || lower === 'generic' || lower === 'n/a' || lower === 'none') return '';
  if (BRAND_ALIASES.has(lower)) return BRAND_ALIASES.get(lower);
  return cleaned;
}

export function normalizeIdentifier(raw) {
  if (typeof raw !== 'string') return '';
  return raw
    .trim()
    .toUpperCase()
    .replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, '')
    .replace(/\s+/g, '');
}

function normalizeCategoryChain(categories, mainCategory) {
  if (Array.isArray(categories) && categories.length > 0) {
    const cleaned = categories.map(cleanText).filter(Boolean);
    if (cleaned.length > 0) return cleaned;
  }
  const fallback = cleanText(mainCategory) || 'Electronics';
  return [fallback];
}

function parsePrice(rawPrice) {
  if (typeof rawPrice === 'number' && Number.isFinite(rawPrice)) return rawPrice;
  if (typeof rawPrice === 'string') {
    const m = rawPrice.match(/[\d,.]+/);
    if (m) {
      const val = Number.parseFloat(m[0].replace(/,/g, ''));
      if (Number.isFinite(val)) return val;
    }
  }
  return null;
}

function scoreRecordQuality(rec) {
  if (!rec || !rec.parent_asin || !rec.title) return -1;
  const title = cleanText(rec.title);
  if (title.length < 10) return -1;

  const features = Array.isArray(rec.features) ? rec.features.filter(Boolean) : [];
  const desc = Array.isArray(rec.description) ? rec.description.filter(Boolean) : [];
  const details = rec.details && typeof rec.details === 'object' ? rec.details : {};
  const detailKeys = Object.keys(details);

  if (features.length === 0 && desc.length === 0 && detailKeys.length < 2) {
    return 0;
  }

  let score = 0;
  score += Math.min(features.length, 6) * 4;
  score += Math.min(desc.length, 4) * 3;
  score += Math.min(detailKeys.length, 10) * 1.5;

  if (details.Brand || details['Brand Name'] || details.Manufacturer || rec.store) score += 5;
  if (details['Item model number'] || details['Model Name'] || details['Model Info'] || details['Part Number']) score += 6;
  if (details['Warranty Description'] || features.some(f => /warrant/i.test(f))) score += 4;
  if (parsePrice(rec.price) !== null) score += 2;
  if (Array.isArray(rec.images) && rec.images.length > 0) score += 3;
  if (typeof rec.rating_number === 'number' && rec.rating_number > 0) {
    score += Math.min(Math.log10(rec.rating_number + 1) * 3, 6);
  }

  const combinedLower = `${title} ${features.join(' ')} ${desc.join(' ')}`.toLowerCase();
  if (/compatib|fits |replaces |for |charger|cable|battery|adapter|remote|filter|band/.test(combinedLower)) score += 6;
  if (/usb|hdmi|bluetooth|wi-fi|watt|mah|gb|tb|4k|hd/.test(combinedLower)) score += 3;

  return score;
}

function extractPartNumbers(text, details) {
  const parts = new Set();
  const rawDetails = [
    details?.['Part Number'],
    details?.['Item model number'],
    details?.['Model Name'],
    details?.['Model Info'],
  ].filter(Boolean);

  for (const val of rawDetails) {
    const tokens = String(val).split(/[,;/\s]+/);
    for (const tok of tokens) {
      const norm = normalizeIdentifier(tok);
      if (norm.length >= 4 && norm.length <= 24 && /\d/.test(norm) && /[A-Z0-9]{4,}/.test(norm)) {
        parts.add(norm);
      }
    }
  }

  const replaceRegex = /(?:replaces(?:\s+part(?:\s+numbers?)?)?|part\s*(?:number|#)|equivalent\s+(?:for|to)|model\s*(?:number|#))[:\s-]+([A-Z0-9][A-Z0-9\-\s,./]{3,140})/gi;
  let match;
  while ((match = replaceRegex.exec(text)) !== null) {
    const segment = match[1].split(/[.;\n]/)[0];
    const candidates = segment.split(/[,\s/]+/);
    for (const c of candidates) {
      const norm = normalizeIdentifier(c);
      if (norm.length >= 5 && norm.length <= 20 && /\d/.test(norm) && /^[A-Z0-9-]+$/.test(norm)) {
        parts.add(norm);
      }
    }
  }

  return Array.from(parts).slice(0, 12);
}

function extractCompatibility(text, details, manufacturerBrand) {
  const compatible = [];
  const incompatible = [];

  const compatField = cleanText(details?.['Compatible Devices'] || '');
  if (compatField) {
    for (const item of compatField.split(/[,;/]+/).map(cleanText).filter(s => s.length >= 3).slice(0, 6)) {
      compatible.push({
        target: item,
        targetBrand: KNOWN_ELECTRONICS_BRANDS.find(b => new RegExp(`\\b${b}\\b`, 'i').test(item)) || null,
        evidence: `Details Compatible Devices: ${compatField.slice(0, 200)}`,
      });
    }
  }

  const sentences = text.split(/(?<=[.!?])\s+|\n+/);
  for (const sent of sentences) {
    const s = cleanText(sent);
    if (!s || s.length < 8) continue;

    const isNegated = /\b(?:not compatible|incompatible|does not fit|won't fit|will not fit|do not use with|not for use with|not work with|doesn't work with)\b/i.test(s);
    const isPositive = !isNegated && /\b(?:compatible with|compatible|fits|works with|designed for|for use with|replacement for|made for)\b/i.test(s);

    if (!isNegated && !isPositive) continue;

    const targetList = isNegated ? incompatible : compatible;

    // Extract named product lines / models (e.g., iPhone 14, Galaxy S23, Vivoactive 4, Garmin Vivofit 4, MacBook Pro)
    const namedModelRegex = /\b(?:iPhone|iPad|MacBook(?:\s+Pro|\s+Air)?|Galaxy\s+[A-Z0-9]+|Pixel\s+\d+|Vivoactive\s+\d+|Vivofit\s+\d+|Forerunner\s+\d+|Gear\s+S\d+|PlayStation\s+\d|Xbox\s+\w+|Kindle\s+\w+|Surface\s+\w+|Inspiron\s+\d+|Latitude\s+\d+|ThinkPad\s+\w+)\b/gi;
    let mm;
    while ((mm = namedModelRegex.exec(s)) !== null) {
      const mName = cleanText(mm[0]);
      if (mName.length >= 4) {
        targetList.push({
          target: mName,
          targetBrand: KNOWN_ELECTRONICS_BRANDS.find(b => mName.toLowerCase().includes(b.toLowerCase())) || null,
          evidence: s.slice(0, 220),
        });
      }
    }

    // Explicit alphanumeric model codes
    const modelMatches = s.match(/\b[A-Z]{1,5}[-]?[0-9]{2,}[A-Z0-9-]*\b/g) || [];
    for (const m of modelMatches) {
      const norm = normalizeIdentifier(m);
      if (norm.length >= 5 && norm.length <= 20) {
        targetList.push({
          target: norm,
          targetBrand: null,
          evidence: s.slice(0, 220),
        });
      }
    }
  }

  const dedup = arr => {
    const map = new Map();
    for (const item of arr) {
      if (!map.has(item.target)) map.set(item.target, item);
    }
    return Array.from(map.values()).slice(0, 8);
  };

  return {
    compatible: dedup(compatible),
    incompatible: dedup(incompatible),
  };
}

function extractConnectorsAndProtocols(text) {
  const connectors = [];
  const protocols = [];
  for (const c of CONNECTOR_PATTERNS) {
    if (c.regex.test(text)) connectors.push(c.name);
  }
  for (const p of PROTOCOL_PATTERNS) {
    if (p.regex.test(text)) protocols.push(p.name);
  }
  return { connectors, protocols };
}

function extractWarranty(details, features, description) {
  const explicit = cleanText(details?.['Warranty Description'] || details?.Warranty || '');
  if (explicit && explicit.length >= 3 && !/^no\b/i.test(explicit)) {
    return {
      text: explicit.slice(0, 200),
      evidence: `Details Warranty Description: ${explicit.slice(0, 200)}`,
    };
  }

  const allLines = [...(features || []), ...(description || [])].map(cleanText).filter(Boolean);
  for (const line of allLines) {
    if (/\b(?:warranty|guarantee)\b/i.test(line) && /\b(?:\d+[-\s]?(?:year|month|day)|lifetime|limited|full)\b/i.test(line)) {
      return {
        text: line.slice(0, 200),
        evidence: line.slice(0, 220),
      };
    }
  }
  return null;
}

function extractMetadataIssues(features, description) {
  const pairs = [];
  const allTexts = [
    ...(features || []).map(t => ({ text: cleanText(t), sourceType: 'seller_specification' })),
    ...(description || []).map(t => ({ text: cleanText(t), sourceType: 'product_metadata_claim' })),
  ].filter(item => item.text.length > 15);

  const issuePattern = /\b(?:will help if|fixes?|solves?|prevents?|protects against|overheating|short circuit|flickering|static|interference|dropped connection)\b/i;

  for (const item of allTexts) {
    const sentences = item.text.split(/(?<=[.!?])\s+/);
    for (const s of sentences) {
      if (s.length < 20 || s.length > 260) continue;
      if (issuePattern.test(s)) {
        const issueMatch = s.match(/(?:if (?:your )?|fixes?|solves?|prevents?|protects against)\s+([^.!?,;]{8,90})/i);
        const issueName = cleanText(issueMatch ? issueMatch[1] : s.slice(0, 80));
        if (issueName.length >= 8) {
          pairs.push({
            issue: issueName.charAt(0).toUpperCase() + issueName.slice(1),
            solution: s,
            sourceType: item.sourceType,
          });
        }
      }
      if (pairs.length >= 3) break;
    }
    if (pairs.length >= 3) break;
  }
  return pairs;
}

export function extractReviewInsights(review) {
  const fullText = cleanText(`${review.title || ''}. ${review.text || ''}`);
  const sentences = fullText.split(/(?<=[.!?])\s+/).map(cleanText).filter(s => s.length >= 15);

  const issueRegex = /\b(?:broken|cracked|won't charge|not charging|not working|stopped working|doesn't fit|did not fit|didn't fit|not compatible|disconnects|disconnecting|won't pair|not pairing|overheating|flickering|static|buzzing|error|failed|defective|dead)\b/i;
  const solutionRegex = /\b(?:fixed|solved|resolved|worked after|replaced|installing|installed|reset|restarted|updated firmware|paired|reconnected|used .* instead|did the trick|works great now)\b/i;

  const issues = [];
  const solutions = [];

  for (const s of sentences) {
    if (issueRegex.test(s)) {
      const m = s.match(/(?:was |is |started |had (?:a |an )?)?(broken|cracked|won't charge|not charging|not working|stopped working|doesn't fit|did not fit|didn't fit|not compatible|disconnects|disconnecting|won't pair|not pairing|overheating|flickering|static|buzzing|defective)/i);
      const label = m ? cleanText(m[0]) : s.slice(0, 75);
      if (label.length >= 4) {
        issues.push({
          issue: label.charAt(0).toUpperCase() + label.slice(1),
          evidence: s.slice(0, 220),
        });
      }
    }
    if (solutionRegex.test(s)) {
      solutions.push({
        solution: s.slice(0, 220),
        evidence: s.slice(0, 220),
      });
    }
  }

  return {
    issues: issues.slice(0, 2),
    solutions: solutions.slice(0, 2),
    hasJointIssueAndSolution: issues.length > 0 && solutions.length > 0,
  };
}

function scoreReviewInformativeness(r) {
  const text = cleanText(`${r.title || ''} ${r.text || ''}`);
  if (text.length < 30) return 0;

  const lower = text.toLowerCase();
  if (/^(?:great|good|works great|nice|love it|ok|fine|bad|terrible|junk)\.?$/i.test(cleanText(r.text || ''))) {
    return 0;
  }

  let score = Math.min(text.length / 80, 4);
  if (r.verified_purchase) score += 2;
  if (typeof r.helpful_vote === 'number' && r.helpful_vote > 0) {
    score += Math.min(Math.log10(r.helpful_vote + 1) * 3, 4);
  }
  if (/\b(?:compatib|fit|fits|model|part|usb|hdmi|bluetooth|charge|battery|cable)\b/.test(lower)) score += 4;
  if (/\b(?:broken|issue|problem|error|won't|doesn't|not working|disconnect|overheat)\b/.test(lower)) score += 4;
  if (/\b(?:fixed|solved|resolved|reset|firmware|paired|solution)\b/.test(lower)) score += 4;

  return score;
}

async function loadReviewsByAsin(reviewsPath, targetAsins, maxPerProduct) {
  const reviewsByAsin = new Map();
  const reviewStats = {
    rawReviewsScanned: 0,
    invalidOrUninformativeReviews: 0,
    duplicateReviewsSkipped: 0,
    matchedReviewsTotal: 0,
    selectedReviewsTotal: 0,
  };

  if (!reviewsPath || !fs.existsSync(reviewsPath) || maxPerProduct <= 0) {
    return { reviewsByAsin, reviewStats };
  }

  console.log(`[preprocess] Streaming reviews from ${reviewsPath}...`);
  const rl = readline.createInterface({
    input: fs.createReadStream(reviewsPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  const seenReviewKeys = new Set();
  const candidatesByAsin = new Map();

  for await (const line of rl) {
    if (!line.trim()) continue;
    reviewStats.rawReviewsScanned++;
    let r;
    try {
      r = JSON.parse(line);
    } catch {
      reviewStats.invalidOrUninformativeReviews++;
      continue;
    }

    const asin = r.parent_asin;
    if (!asin || !targetAsins.has(asin)) continue;
    reviewStats.matchedReviewsTotal++;

    const text = cleanText(r.text || '');
    const title = cleanText(r.title || '');
    const score = scoreReviewInformativeness(r);
    if (score <= 0) {
      reviewStats.invalidOrUninformativeReviews++;
      continue;
    }

    const dedupKey = `${asin}:${text.toLowerCase().slice(0, 100)}`;
    if (seenReviewKeys.has(dedupKey)) {
      reviewStats.duplicateReviewsSkipped++;
      continue;
    }
    seenReviewKeys.add(dedupKey);

    const reviewId = `REV_${asin}_${crypto.createHash('md5').update(`${r.user_id || ''}:${r.timestamp || ''}:${text.slice(0, 60)}`).digest('hex').slice(0, 10)}`;
    const entry = {
      review_id: reviewId,
      parent_asin: asin,
      asin: r.asin || asin,
      rating: r.rating ?? null,
      title,
      text: text.slice(0, 900),
      timestamp: r.timestamp ?? null,
      verified_purchase: Boolean(r.verified_purchase),
      helpful_vote: r.helpful_vote ?? 0,
      score,
    };

    const list = candidatesByAsin.get(asin) || [];
    list.push(entry);
    if (list.length > maxPerProduct * 3) {
      list.sort((a, b) => b.score - a.score);
      list.length = maxPerProduct * 2;
    }
    candidatesByAsin.set(asin, list);
  }

  for (const [asin, candidates] of candidatesByAsin.entries()) {
    candidates.sort((a, b) => b.score - a.score);
    const pos = candidates.filter(c => (c.rating ?? 5) >= 4);
    const neg = candidates.filter(c => (c.rating ?? 5) <= 3);
    const selected = [];
    const half = Math.ceil(maxPerProduct / 2);

    selected.push(...pos.slice(0, half));
    selected.push(...neg.slice(0, maxPerProduct - selected.length));
    if (selected.length < maxPerProduct) {
      const usedIds = new Set(selected.map(s => s.review_id));
      for (const c of candidates) {
        if (selected.length >= maxPerProduct) break;
        if (!usedIds.has(c.review_id)) selected.push(c);
      }
    }

    if (selected.length > 0) {
      reviewsByAsin.set(asin, selected);
      reviewStats.selectedReviewsTotal += selected.length;
    }
  }

  console.log(
    `[preprocess] Scanned ${reviewStats.rawReviewsScanned} reviews -> selected ${reviewStats.selectedReviewsTotal} across ${reviewsByAsin.size} products.`
  );
  return { reviewsByAsin, reviewStats };
}

function chunkText(text, maxLen = 450) {
  const clean = cleanText(text);
  if (clean.length <= maxLen) return [clean];
  const chunks = [];
  const sentences = clean.split(/(?<=[.!?])\s+/);
  let current = '';
  for (const s of sentences) {
    if ((current + ' ' + s).trim().length > maxLen && current) {
      chunks.push(current.trim());
      current = s;
    } else {
      current = (current + ' ' + s).trim();
    }
  }
  if (current) chunks.push(current.trim());
  return chunks;
}

export async function runPreprocessing({ force = false, maxProducts = config.maxProducts } = {}) {
  const datasetPath = config.datasetPath;
  if (!datasetPath || !fs.existsSync(datasetPath)) {
    throw new Error(`Dataset file not found at: ${datasetPath}`);
  }

  fs.mkdirSync(config.processedDir, { recursive: true });
  const manifestPath = path.join(config.processedDir, 'manifest.json');

  const metaStat = fs.statSync(datasetPath);
  const reviewsExists = Boolean(config.reviewsPath && fs.existsSync(config.reviewsPath));
  const revStat = reviewsExists ? fs.statSync(config.reviewsPath) : null;

  const checksumInput = JSON.stringify({
    datasetPath,
    metaSize: metaStat.size,
    metaMtimeMs: metaStat.mtimeMs,
    reviewsPath: reviewsExists ? config.reviewsPath : '',
    revSize: revStat?.size || 0,
    revMtimeMs: revStat?.mtimeMs || 0,
    maxProducts,
    maxReviewsPerProduct: config.maxReviewsPerProduct,
    domain: 'electronics',
    schemaVersion: 4,
  });
  const checksum = crypto.createHash('sha256').update(checksumInput).digest('hex');

  if (!force && fs.existsSync(manifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      if (existing.checksum === checksum && fs.existsSync(path.join(config.processedDir, 'products.json'))) {
        console.log(`[preprocess] Up-to-date Electronics dataset found (${existing.stats.selectedProducts} products, ${existing.stats.selectedReviews} reviews). Skipping.`);
        return existing;
      }
    } catch {
      // proceed
    }
  }

  console.log(`[preprocess] Streaming raw Electronics metadata: ${datasetPath}`);
  const rl = readline.createInterface({
    input: fs.createReadStream(datasetPath, { encoding: 'utf8' }),
    crlfDelay: Infinity,
  });

  let totalRead = 0;
  let invalidRecords = 0;
  let duplicateRecords = 0;
  const seenAsins = new Set();
  const seenTitleHashes = new Set();
  const candidateBuffer = [];
  const bufferLimit = maxProducts * 2;

  for await (const line of rl) {
    if (!line.trim()) continue;
    totalRead++;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      invalidRecords++;
      continue;
    }

    if (!rec.parent_asin || seenAsins.has(rec.parent_asin)) {
      if (rec.parent_asin) duplicateRecords++;
      else invalidRecords++;
      continue;
    }

    const quality = scoreRecordQuality(rec);
    if (quality <= 0) {
      invalidRecords++;
      continue;
    }

    const titleKey = cleanText(rec.title).toLowerCase().slice(0, 120);
    if (seenTitleHashes.has(titleKey)) {
      duplicateRecords++;
      continue;
    }

    seenAsins.add(rec.parent_asin);
    seenTitleHashes.add(titleKey);
    candidateBuffer.push({ quality, rec });

    if (candidateBuffer.length >= bufferLimit) {
      candidateBuffer.sort((a, b) => b.quality - a.quality);
      candidateBuffer.length = maxProducts;
    }
  }

  candidateBuffer.sort((a, b) => b.quality - a.quality);
  const selectedRaw = candidateBuffer.slice(0, maxProducts).map(item => item.rec);
  const selectedAsins = new Set(selectedRaw.map(r => r.parent_asin));

  const { reviewsByAsin, reviewStats } = await loadReviewsByAsin(
    config.reviewsPath,
    selectedAsins,
    config.maxReviewsPerProduct
  );

  const products = [];
  const reviewsOutput = [];
  const documents = [];
  const relationships = [];
  const seenDocTextHashes = new Set();
  const seenSubcatEdges = new Set();

  const entityRegistry = {
    products: [],
    brands: new Set(),
    categories: new Set(),
    features: new Set(),
    specifications: new Set(),
    models: new Set(),
    parts: new Set(),
    connectors: new Set(),
    protocols: new Set(),
    warranties: new Set(),
    issues: new Set(),
    solutions: new Set(),
    reviews: [],
  };

  const addDocument = doc => {
    const hash = crypto.createHash('md5').update(`${doc.parent_asin}:${doc.text.toLowerCase()}`).digest('hex');
    if (seenDocTextHashes.has(hash)) return;
    seenDocTextHashes.add(hash);
    documents.push(doc);
  };

  for (const rec of selectedRaw) {
    const asin = rec.parent_asin;
    const title = cleanText(rec.title);
    const shortName = title.length > 90 ? `${title.slice(0, 87).trim()}...` : title;
    const details = rec.details && typeof rec.details === 'object' ? rec.details : {};
    const featuresList = Array.isArray(rec.features) ? rec.features.map(cleanText).filter(Boolean) : [];
    const descList = Array.isArray(rec.description) ? rec.description.map(cleanText).filter(Boolean) : [];
    const reviews = reviewsByAsin.get(asin) || [];

    const rawBrand = details.Brand || details['Brand Name'] || details.Manufacturer || rec.store || '';
    const brand = normalizeBrand(rawBrand);
    const categoryChain = normalizeCategoryChain(rec.categories, rec.main_category);
    const leafCategory = categoryChain[categoryChain.length - 1];
    const price = parsePrice(rec.price);

    const specList = [];
    for (const key of SPEC_KEYS) {
      if (details[key]) {
        const val = cleanText(String(details[key]));
        if (val && val.length <= 100) {
          specList.push({ name: `${key}: ${val}`, key, value: val });
        }
      }
    }

    const fullText = [title, ...featuresList, ...descList, ...specList.map(s => s.name)].join(' ');
    const partNumbers = extractPartNumbers(fullText, details);
    const rawPrimaryModel = cleanText(
      String(details['Item model number'] || details['Model Name'] || details['Model Info'] || '')
    );
    const primaryModel = canonicalizeModel(rawPrimaryModel, brand, title) || normalizeIdentifier(rawPrimaryModel);
    const { compatible, incompatible } = extractCompatibility(fullText, details, brand);
    const { connectors, protocols } = extractConnectorsAndProtocols(fullText);
    const warranty = extractWarranty(details, featuresList, descList);
    const metaIssues = extractMetadataIssues(featuresList, descList);

    const productObj = {
      parent_asin: asin,
      id: asin,
      name: shortName,
      title,
      brand,
      category: leafCategory,
      categories: categoryChain,
      price,
      currency: 'USD',
      images: Array.isArray(rec.images) ? rec.images.map(im => im?.hi_res || im?.large || im?.thumb).filter(Boolean).slice(0, 4) : [],
      average_rating: rec.average_rating ?? null,
      rating_number: rec.rating_number ?? 0,
      model_number: primaryModel || null,
      part_numbers: partNumbers,
      connectors,
      protocols,
      features: specList,
      feature_bullets: featuresList.slice(0, 8),
      description: descList.slice(0, 4),
      warranty: warranty ? warranty.text : null,
      reviews_count: reviews.length,
    };
    products.push(productObj);
    entityRegistry.products.push({ parent_asin: asin, name: shortName, title, model_number: primaryModel || null });

    if (brand) {
      entityRegistry.brands.add(brand);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_BRAND',
        toLabel: 'Brand', toKey: brand,
        source_asin: asin,
        source_type: 'product_metadata_claim',
        source_review_id: null,
        evidence: `Brand/Manufacturer: ${brand}`,
        confidence: 'high',
        verified_purchase: null,
      });
    }

    if (primaryModel) {
      entityRegistry.models.add(primaryModel);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_MODEL',
        toLabel: 'ProductModel', toKey: primaryModel,
        source_asin: asin,
        source_type: 'product_metadata_claim',
        source_review_id: null,
        evidence: `Model identifier: ${primaryModel}`,
        confidence: 'high',
        verified_purchase: null,
      });
      if (brand) {
        relationships.push({
          fromLabel: 'ProductModel', fromKey: primaryModel,
          type: 'MANUFACTURED_BY',
          toLabel: 'Brand', toKey: brand,
          source_asin: asin,
          source_type: 'product_metadata_claim',
          source_review_id: null,
          evidence: `Model ${primaryModel} by ${brand}`,
          confidence: 'high',
          verified_purchase: null,
        });
      }
    }

    for (let cIdx = 0; cIdx < categoryChain.length; cIdx++) {
      entityRegistry.categories.add(categoryChain[cIdx]);
      if (cIdx > 0) {
        const subKey = `${categoryChain[cIdx]}->${categoryChain[cIdx - 1]}`;
        if (!seenSubcatEdges.has(subKey)) {
          seenSubcatEdges.add(subKey);
          relationships.push({
            fromLabel: 'Category', fromKey: categoryChain[cIdx],
            type: 'SUBCATEGORY_OF',
            toLabel: 'Category', toKey: categoryChain[cIdx - 1],
            source_asin: asin,
            source_type: 'product_metadata_claim',
            source_review_id: null,
            evidence: `Category hierarchy: ${categoryChain.join(' > ')}`,
            confidence: 'high',
            verified_purchase: null,
          });
        }
      }
    }

    relationships.push({
      fromLabel: 'Product', fromKey: asin,
      type: 'BELONGS_TO',
      toLabel: 'Category', toKey: leafCategory,
      source_asin: asin,
      source_type: 'product_metadata_claim',
      source_review_id: null,
      evidence: `Category: ${leafCategory}`,
      confidence: 'high',
      verified_purchase: null,
    });

    for (const feat of specList.slice(0, 8)) {
      entityRegistry.specifications.add(feat.name);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_SPECIFICATION',
        toLabel: 'Specification', toKey: feat.name,
        source_asin: asin,
        source_type: 'seller_specification',
        source_review_id: null,
        evidence: `${feat.key}: ${feat.value}`,
        confidence: 'high',
        verified_purchase: null,
      });
    }

    for (const bullet of featuresList.slice(0, 4)) {
      const fLabel = bullet.slice(0, 90);
      entityRegistry.features.add(fLabel);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_FEATURE',
        toLabel: 'Feature', toKey: fLabel,
        source_asin: asin,
        source_type: 'seller_specification',
        source_review_id: null,
        evidence: bullet.slice(0, 200),
        confidence: 'high',
        verified_purchase: null,
      });
    }

    for (const conn of connectors) {
      entityRegistry.connectors.add(conn);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_CONNECTOR',
        toLabel: 'Connector', toKey: conn,
        source_asin: asin,
        source_type: 'seller_specification',
        source_review_id: null,
        evidence: `Connector mentioned: ${conn}`,
        confidence: 'high',
        verified_purchase: null,
      });
    }

    for (const proto of protocols) {
      entityRegistry.protocols.add(proto);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'SUPPORTS_PROTOCOL',
        toLabel: 'Protocol', toKey: proto,
        source_asin: asin,
        source_type: 'seller_specification',
        source_review_id: null,
        evidence: `Protocol/standard mentioned: ${proto}`,
        confidence: 'high',
        verified_purchase: null,
      });
    }

    const ownPart = normalizeIdentifier(String(details['Part Number'] || ''));
    for (const part of partNumbers) {
      entityRegistry.parts.add(part);
      const isOwn = primaryModel === part || ownPart === part;
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: isOwn ? 'HAS_PART_NUMBER' : 'REPLACES',
        toLabel: 'PartNumber', toKey: part,
        source_asin: asin,
        source_type: 'product_metadata_claim',
        source_review_id: null,
        evidence: isOwn ? `Product part/model identifier ${part}` : `Replaces part ${part}`,
        confidence: 'high',
        verified_purchase: null,
      });
    }

    for (const comp of compatible) {
      const canonTarget = canonicalizeModel(comp.target, comp.targetBrand || '', `${title} ${comp.evidence}`) || comp.target;
      entityRegistry.models.add(canonTarget);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'COMPATIBLE_WITH',
        toLabel: 'ProductModel', toKey: canonTarget,
        source_asin: asin,
        source_type: 'product_metadata_claim',
        source_review_id: null,
        evidence: comp.evidence,
        confidence: 'medium',
        verified_purchase: null,
      });
      if (comp.targetBrand) {
        entityRegistry.brands.add(comp.targetBrand);
        relationships.push({
          fromLabel: 'ProductModel', fromKey: canonTarget,
          type: 'MANUFACTURED_BY',
          toLabel: 'Brand', toKey: comp.targetBrand,
          source_asin: asin,
          source_type: 'derived_evidence',
          source_review_id: null,
          evidence: `Model brand reference: ${comp.targetBrand}`,
          confidence: 'high',
          verified_purchase: null,
        });
      }
    }

    for (const incomp of incompatible) {
      const canonTarget = canonicalizeModel(incomp.target, incomp.targetBrand || '', `${title} ${incomp.evidence}`) || incomp.target;
      entityRegistry.models.add(canonTarget);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'INCOMPATIBLE_WITH',
        toLabel: 'ProductModel', toKey: canonTarget,
        source_asin: asin,
        source_type: 'product_metadata_claim',
        source_review_id: null,
        evidence: incomp.evidence,
        confidence: 'medium',
        verified_purchase: null,
      });
    }

    if (warranty) {
      entityRegistry.warranties.add(warranty.text);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_WARRANTY',
        toLabel: 'Warranty', toKey: warranty.text,
        source_asin: asin,
        source_type: 'seller_specification',
        source_review_id: null,
        evidence: warranty.evidence,
        confidence: 'high',
        verified_purchase: null,
      });
    }

    for (const iss of metaIssues) {
      entityRegistry.issues.add(iss.issue);
      entityRegistry.solutions.add(iss.solution);
      relationships.push({
        fromLabel: 'Product', fromKey: asin,
        type: 'HAS_ISSUE',
        toLabel: 'Issue', toKey: iss.issue,
        source_asin: asin,
        source_type: iss.sourceType,
        source_review_id: null,
        evidence: iss.solution.slice(0, 200),
        confidence: 'medium',
        verified_purchase: null,
      });
      relationships.push({
        fromLabel: 'Issue', fromKey: iss.issue,
        type: 'RESOLVED_BY',
        toLabel: 'Solution', toKey: iss.solution,
        source_asin: asin,
        source_type: iss.sourceType,
        source_review_id: null,
        evidence: iss.solution.slice(0, 200),
        confidence: 'medium',
        verified_purchase: null,
      });
    }

    // Metadata documents
    const specSummary = specList.map(f => `${f.key}: ${f.value}`).join('; ');
    const metaDocText = [
      `Product: ${title}`,
      brand ? `Brand: ${brand}` : '',
      `Category: ${leafCategory}`,
      primaryModel ? `Model Number: ${primaryModel}` : '',
      partNumbers.length > 0 ? `Part Numbers: ${partNumbers.join(', ')}` : '',
      connectors.length > 0 ? `Connectors: ${connectors.join(', ')}` : '',
      protocols.length > 0 ? `Protocols: ${protocols.join(', ')}` : '',
      specSummary ? `Specifications: ${specSummary}` : '',
      price !== null ? `Price: $${price}` : '',
    ].filter(Boolean).join(' | ');

    addDocument({
      id: `${asin}_meta`,
      parent_asin: asin,
      product: shortName,
      brand,
      category: leafCategory,
      source_type: 'seller_specification',
      review_id: null,
      rating: rec.average_rating ?? null,
      verified_purchase: null,
      text: metaDocText,
    });

    if (featuresList.length > 0 || descList.length > 0) {
      const detailChunks = chunkText([...featuresList, ...descList].join(' '), 550).slice(0, 2);
      detailChunks.forEach((chunk, idx) => {
        addDocument({
          id: `${asin}_desc_${idx + 1}`,
          parent_asin: asin,
          product: shortName,
          brand,
          category: leafCategory,
          source_type: 'product_metadata_claim',
          review_id: null,
          rating: null,
          verified_purchase: null,
          text: `${title} — Features & Description: ${chunk}`,
        });
      });
    }

    if (warranty) {
      addDocument({
        id: `${asin}_warranty`,
        parent_asin: asin,
        product: shortName,
        brand,
        category: leafCategory,
        source_type: 'seller_specification',
        review_id: null,
        rating: null,
        verified_purchase: null,
        text: `${title} — Warranty: ${warranty.text}`,
      });
    }

    for (const rev of reviews) {
      reviewsOutput.push(rev);
      entityRegistry.reviews.push(rev.review_id);

      relationships.push({
        fromLabel: 'Review', fromKey: rev.review_id,
        type: 'REVIEWS',
        toLabel: 'Product', toKey: asin,
        source_asin: asin,
        source_type: 'customer_reported_experience',
        source_review_id: rev.review_id,
        evidence: `${rev.title ? rev.title + ': ' : ''}${rev.text.slice(0, 180)}`,
        confidence: rev.verified_purchase ? 'high' : 'medium',
        verified_purchase: rev.verified_purchase,
      });

      const insights = extractReviewInsights(rev);
      for (const iss of insights.issues) {
        entityRegistry.issues.add(iss.issue);
        relationships.push({
          fromLabel: 'Review', fromKey: rev.review_id,
          type: 'REPORTS',
          toLabel: 'Issue', toKey: iss.issue,
          source_asin: asin,
          source_type: 'customer_reported_experience',
          source_review_id: rev.review_id,
          evidence: iss.evidence,
          confidence: rev.verified_purchase ? 'medium' : 'low',
          verified_purchase: rev.verified_purchase,
        });
        relationships.push({
          fromLabel: 'Product', fromKey: asin,
          type: 'HAS_ISSUE',
          toLabel: 'Issue', toKey: iss.issue,
          source_asin: asin,
          source_type: 'customer_reported_experience',
          source_review_id: rev.review_id,
          evidence: iss.evidence,
          confidence: rev.verified_purchase ? 'medium' : 'low',
          verified_purchase: rev.verified_purchase,
        });
      }

      for (const sol of insights.solutions) {
        entityRegistry.solutions.add(sol.solution);
        relationships.push({
          fromLabel: 'Review', fromKey: rev.review_id,
          type: 'SUGGESTS',
          toLabel: 'Solution', toKey: sol.solution,
          source_asin: asin,
          source_type: 'customer_suggested_solution',
          source_review_id: rev.review_id,
          evidence: sol.evidence,
          confidence: rev.verified_purchase ? 'medium' : 'low',
          verified_purchase: rev.verified_purchase,
        });
      }

      if (insights.hasJointIssueAndSolution) {
        const firstIssue = insights.issues[0];
        const firstSol = insights.solutions[0];
        relationships.push({
          fromLabel: 'Issue', fromKey: firstIssue.issue,
          type: 'RESOLVED_BY',
          toLabel: 'Solution', toKey: firstSol.solution,
          source_asin: asin,
          source_type: 'customer_suggested_solution',
          source_review_id: rev.review_id,
          evidence: `${firstIssue.evidence} -> ${firstSol.evidence}`.slice(0, 240),
          confidence: rev.verified_purchase ? 'medium' : 'low',
          verified_purchase: rev.verified_purchase,
        });
      }

      const reviewChunks = chunkText(rev.text, 450).slice(0, 2);
      reviewChunks.forEach((chunk, cIdx) => {
        const sourceType = insights.solutions.length > 0
          ? 'customer_suggested_solution'
          : 'customer_reported_experience';
        addDocument({
          id: `${rev.review_id}_p${cIdx + 1}`,
          parent_asin: asin,
          product: shortName,
          brand,
          category: leafCategory,
          source_type: sourceType,
          review_id: rev.review_id,
          rating: rev.rating,
          verified_purchase: rev.verified_purchase,
          text: `Customer Review for ${title} (Rating: ${rev.rating ?? 'N/A'}/5${rev.verified_purchase ? ', Verified Purchase' : ''}): ${rev.title ? rev.title + ' — ' : ''}${chunk}`,
        });
      });
    }
  }

  // Evidence-backed SIMILAR_TO: only when same leaf category AND shared part number (never solely brand/connector/category)
  const byCategory = new Map();
  for (const p of products) {
    const arr = byCategory.get(p.category) || [];
    arr.push(p);
    byCategory.set(p.category, arr);
  }

  let similarCount = 0;
  for (const [, group] of byCategory.entries()) {
    if (group.length < 2) continue;
    for (let i = 0; i < group.length; i++) {
      let linked = 0;
      for (let j = i + 1; j < group.length && linked < 3; j++) {
        const a = group[i];
        const b = group[j];
        const sharedPart = a.part_numbers.find(p => b.part_numbers.includes(p));
        if (sharedPart) {
          relationships.push({
            fromLabel: 'Product', fromKey: a.parent_asin,
            type: 'SIMILAR_TO',
            toLabel: 'Product', toKey: b.parent_asin,
            source_asin: a.parent_asin,
            source_type: 'derived_evidence',
            source_review_id: null,
            evidence: `Shared part reference (${sharedPart}) in ${a.category}`,
            confidence: 'high',
            verified_purchase: null,
          });
          linked++;
          similarCount++;
        }
      }
    }
  }

  // Dataset-wide canonical ProductModel consolidation & alias tracking
  const { nameToCanonical, canonicalToAliases } = buildModelAliasMap(Array.from(entityRegistry.models));
  const canonicalModelsSet = new Set();
  for (const r of relationships) {
    if (r.toLabel === 'ProductModel' && nameToCanonical.has(r.toKey)) {
      r.toKey = nameToCanonical.get(r.toKey);
      canonicalModelsSet.add(r.toKey);
    }
    if (r.fromLabel === 'ProductModel' && nameToCanonical.has(r.fromKey)) {
      r.fromKey = nameToCanonical.get(r.fromKey);
      canonicalModelsSet.add(r.fromKey);
    }
  }
  for (const p of products) {
    if (p.model_number && nameToCanonical.has(p.model_number)) {
      p.model_number = nameToCanonical.get(p.model_number);
    }
  }
  const modelAliasesObj = {};
  for (const [canon, aliasSet] of canonicalToAliases.entries()) {
    modelAliasesObj[canon] = Array.from(aliasSet);
  }

  const entitiesSummary = {
    products: entityRegistry.products,
    brands: Array.from(entityRegistry.brands),
    categories: Array.from(entityRegistry.categories),
    features: Array.from(entityRegistry.features),
    specifications: Array.from(entityRegistry.specifications),
    models: Array.from(canonicalModelsSet),
    modelAliases: modelAliasesObj,
    parts: Array.from(entityRegistry.parts),
    connectors: Array.from(entityRegistry.connectors),
    protocols: Array.from(entityRegistry.protocols),
    warranties: Array.from(entityRegistry.warranties),
    issues: Array.from(entityRegistry.issues),
    solutions: Array.from(entityRegistry.solutions),
    reviewsCount: entityRegistry.reviews.length,
  };

  fs.writeFileSync(path.join(config.processedDir, 'products.json'), JSON.stringify(products, null, 2));
  fs.writeFileSync(path.join(config.processedDir, 'reviews.json'), JSON.stringify(reviewsOutput, null, 2));
  fs.writeFileSync(path.join(config.processedDir, 'documents.json'), JSON.stringify(documents, null, 2));
  fs.writeFileSync(path.join(config.processedDir, 'relationships.json'), JSON.stringify(relationships, null, 2));
  fs.writeFileSync(path.join(config.processedDir, 'entities.json'), JSON.stringify(entitiesSummary, null, 2));

  const manifest = {
    checksum,
    domain: 'electronics',
    generatedAt: new Date().toISOString(),
    datasetPath,
    reviewsPath: reviewsExists ? config.reviewsPath : null,
    stats: {
      totalLinesRead: totalRead,
      invalidRecords,
      duplicateRecords,
      selectedProducts: products.length,
      rawReviewsScanned: reviewStats.rawReviewsScanned,
      matchedReviewsTotal: reviewStats.matchedReviewsTotal,
      selectedReviews: reviewsOutput.length,
      productsWithReviews: reviewsByAsin.size,
      invalidOrUninformativeReviews: reviewStats.invalidOrUninformativeReviews,
      duplicateReviewsSkipped: reviewStats.duplicateReviewsSkipped,
      documentsCount: documents.length,
      relationshipsCount: relationships.length,
      similarToCount: similarCount,
      brandsCount: entitiesSummary.brands.length,
      categoriesCount: entitiesSummary.categories.length,
      partsCount: entitiesSummary.parts.length,
      modelsCount: entitiesSummary.models.length,
      connectorsCount: entitiesSummary.connectors.length,
      protocolsCount: entitiesSummary.protocols.length,
      specificationsCount: entitiesSummary.specifications.length,
      warrantiesCount: entitiesSummary.warranties.length,
      issuesCount: entitiesSummary.issues.length,
      solutionsCount: entitiesSummary.solutions.length,
    },
  };
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  console.log('[preprocess] Electronics complete:', JSON.stringify(manifest.stats, null, 2));
  return manifest;
}

if (process.argv[1] && process.argv[1].endsWith('preprocess.js')) {
  const args = process.argv.slice(2);
  const force = args.includes('--force');
  const maxArg = args.find(a => a.startsWith('--max-products='));
  const maxProducts = maxArg ? Number.parseInt(maxArg.split('=')[1], 10) : config.maxProducts;

  runPreprocessing({ force, maxProducts }).catch(err => {
    console.error('[preprocess] Failed:', err);
    process.exit(1);
  });
}
