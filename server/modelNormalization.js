const BRAND_PREFIXES = [
  'Apple', 'Samsung', 'Dell', 'HP', 'Lenovo', 'ASUS', 'Acer', 'Sony',
  'Garmin', 'LG', 'Microsoft', 'Google', 'Canon', 'Nikon', 'GoPro',
  'Bose', 'Logitech', 'Fitbit', 'Toshiba', 'Panasonic', 'Razer',
];

const FAMILY_TO_BRAND = [
  { family: 'Latitude', brand: 'Dell' },
  { family: 'Inspiron', brand: 'Dell' },
  { family: 'XPS', brand: 'Dell' },
  { family: 'Precision', brand: 'Dell' },
  { family: 'OptiPlex', brand: 'Dell' },
  { family: 'Vostro', brand: 'Dell' },
  { family: 'Galaxy Tab', brand: 'Samsung' },
  { family: 'Galaxy Book', brand: 'Samsung' },
  { family: 'Galaxy Note', brand: 'Samsung' },
  { family: 'Galaxy S', brand: 'Samsung' },
  { family: 'Galaxy', brand: 'Samsung' },
  { family: 'MacBook Pro', brand: 'Apple' },
  { family: 'MacBook Air', brand: 'Apple' },
  { family: 'MacBook', brand: 'Apple' },
  { family: 'iPad Pro', brand: 'Apple' },
  { family: 'iPad Air', brand: 'Apple' },
  { family: 'iPad Mini', brand: 'Apple' },
  { family: 'iPad', brand: 'Apple' },
  { family: 'iPhone', brand: 'Apple' },
  { family: 'ThinkPad', brand: 'Lenovo' },
  { family: 'IdeaPad', brand: 'Lenovo' },
  { family: 'Yoga', brand: 'Lenovo' },
  { family: 'Pavilion', brand: 'HP' },
  { family: 'EliteBook', brand: 'HP' },
  { family: 'ProBook', brand: 'HP' },
  { family: 'Envy', brand: 'HP' },
  { family: 'Spectre', brand: 'HP' },
  { family: 'Vivoactive', brand: 'Garmin' },
  { family: 'Vivofit', brand: 'Garmin' },
  { family: 'Forerunner', brand: 'Garmin' },
  { family: 'Fenix', brand: 'Garmin' },
  { family: 'Surface Pro', brand: 'Microsoft' },
  { family: 'Surface Laptop', brand: 'Microsoft' },
  { family: 'Surface', brand: 'Microsoft' },
  { family: 'Pixel', brand: 'Google' },
  { family: 'PlayStation', brand: 'Sony' },
];

function escapeRx(s) {
  return s.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&');
}

export function cleanModelSpacing(raw) {
  let s = String(raw || '')
    .replace(/[_]+/g, ' ')
    .replace(/([A-Za-z])[-]([A-Za-z0-9])/g, '$1 $2');

  // 1. Split glued family prefixes FIRST: "LATITUDEE7450" -> "LATITUDE E7450", "GALAXYS7" -> "GALAXY S7"
  for (const { family } of FAMILY_TO_BRAND) {
    if (family.includes(' ')) continue;
    s = s.replace(new RegExp(`\\b(${escapeRx(family)})([A-Za-z0-9])`, 'ig'), '$1 $2');
  }

  // 2. Collapse single-letter prefix separated from 3+ digits (e.g. "E 7450" -> "E7450")
  s = s.replace(/\b([A-Za-z])\s+(\d{3,})\b/g, '$1$2');

  // 3. Split 3+ letter words glued to 2+ digits (e.g. "Note3" or "XPS15")
  s = s.replace(/([a-zA-Z]{3,})(\d{2,})/g, '$1 $2');

  return s.replace(/\s+/g, ' ').trim();
}

export function parseModelComponents(rawModel, contextBrand = '', contextText = '') {
  const original = String(rawModel || '').trim();
  if (!original) return null;

  const cleaned = cleanModelSpacing(original);
  const combinedContext = `${cleaned} ${cleanModelSpacing(contextText)}`;

  let brand = '';
  for (const b of BRAND_PREFIXES) {
    if (new RegExp(`\\b${escapeRx(b)}\\b`, 'i').test(cleaned)) {
      brand = b;
      break;
    }
  }

  let family = '';
  let familyBrand = '';
  for (const entry of FAMILY_TO_BRAND) {
    if (new RegExp(`\\b${escapeRx(entry.family)}\\b`, 'i').test(cleaned)) {
      family = entry.family;
      familyBrand = entry.brand;
      break;
    }
  }

  // If rawModel is a bare code (e.g. "E7450"), check contextText for family/brand evidence
  if (!family && contextText) {
    for (const entry of FAMILY_TO_BRAND) {
      if (new RegExp(`\\b${escapeRx(entry.family)}\\b`, 'i').test(combinedContext)) {
        family = entry.family;
        familyBrand = entry.brand;
        break;
      }
    }
  }

  if (!brand) {
    if (familyBrand) {
      brand = familyBrand;
    } else if (contextBrand) {
      const matchedBrand = BRAND_PREFIXES.find(b => b.toLowerCase() === contextBrand.trim().toLowerCase());
      brand = matchedBrand || '';
    } else if (contextText) {
      for (const b of BRAND_PREFIXES) {
        if (new RegExp(`\\b${escapeRx(b)}\\b`, 'i').test(contextText)) {
          brand = b;
          break;
        }
      }
    }
  }

  // Extract remaining model code after stripping brand and family
  let remainder = cleaned;
  if (brand) remainder = remainder.replace(new RegExp(`\\b${escapeRx(brand)}\\b`, 'ig'), ' ');
  if (family) remainder = remainder.replace(new RegExp(`\\b${escapeRx(family)}\\b`, 'ig'), ' ');
  remainder = remainder.replace(/^[-:\s]+|[-:\s]+$/g, '').replace(/\s+/g, ' ').trim();

  // Normalize alphanumeric codes to uppercase (e.g. e7450 -> E7450, s7 -> S7, a2141 -> A2141)
  const code = remainder
    .split(' ')
    .filter(Boolean)
    .map(tok => (/^[a-zA-Z0-9-]+$/.test(tok) && /\d/.test(tok) ? tok.toUpperCase() : tok))
    .join(' ');

  return {
    original,
    brand,
    family,
    code,
  };
}

export function canonicalizeModel(rawModel, contextBrand = '', contextText = '') {
  const parsed = parseModelComponents(rawModel, contextBrand, contextText);
  if (!parsed) return '';

  const parts = [];
  if (parsed.brand) parts.push(parsed.brand);
  if (parsed.family) parts.push(parsed.family);
  if (parsed.code) parts.push(parsed.code);

  if (parts.length === 0) return parsed.original.trim();
  const canonical = parts.join(' ').replace(/\s+/g, ' ').trim();
  return canonical;
}

/**
 * Builds a dataset-wide canonicalization & alias map over a list of ProductModel names.
 * Only merges a bare code (e.g. "E7450") into "Dell Latitude E7450" when there is
 * a single unambiguous (brand, family) for that code across the catalog.
 */
export function buildModelAliasMap(modelNames) {
  const codeToCanonicals = new Map();
  const initialParsed = new Map();

  for (const name of modelNames) {
    const p = parseModelComponents(name);
    if (!p) continue;
    initialParsed.set(name, p);
    if (p.family && p.code && p.code.length >= 4) {
      const codeKey = p.code.toUpperCase();
      const can = canonicalizeModel(name);
      const set = codeToCanonicals.get(codeKey) || new Set();
      set.add(can);
      codeToCanonicals.set(codeKey, set);
    }
  }

  const nameToCanonical = new Map();
  const canonicalToAliases = new Map();

  for (const name of modelNames) {
    const p = initialParsed.get(name);
    if (!p) continue;
    let canonical = canonicalizeModel(name);

    // If bare code without brand/family, check if it maps unambiguously to a single Brand+Family+Code
    if (!p.brand && !p.family && p.code && p.code.length >= 4) {
      const candidates = codeToCanonicals.get(p.code.toUpperCase());
      if (candidates && candidates.size === 1) {
        canonical = Array.from(candidates)[0];
      }
    }

    nameToCanonical.set(name, canonical);
    const aliasSet = canonicalToAliases.get(canonical) || new Set();
    aliasSet.add(name);
    canonicalToAliases.set(canonical, aliasSet);
  }

  return { nameToCanonical, canonicalToAliases };
}
