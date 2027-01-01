import { analyzeQuery } from './queryUnderstanding.js';
import {
  parallelRetrieve,
  retrieveDense,
  retrieveHybrid,
  retrieveSubgraph,
} from './retrieval.js';
import { generateText, getLLMStatus } from './llm.js';
import { getCustomerPurchaseContext, personalizedProductSearch } from './personalization.js';
import { summarizeProductCard, getProductByAsin, getProductCompatibility } from './catalogStore.js';

const QUERY_STOP_WORDS = new Set([
  'about', 'after', 'are', 'can', 'could', 'does', 'for', 'from', 'have', 'help',
  'how', 'is', 'it', 'me', 'my', 'of', 'please', 'the', 'this', 'to', 'what',
  'when', 'where', 'which', 'who', 'why', 'with', 'would',
]);

function findRelevantDocuments(question, documents) {
  const queryTerms = new Set(
    (question.toLowerCase().match(/[a-z0-9-]+/g) || [])
      .filter(term => term.length > 2 && !QUERY_STOP_WORDS.has(term))
  );

  if (queryTerms.size === 0) return [];

  return documents.filter(document => {
    const documentTerms = new Set(document.text.toLowerCase().match(/[a-z0-9-]+/g) || []);
    return Array.from(queryTerms).some(term => documentTerms.has(term));
  });
}

function noKnowledgeMatchAnswer() {
  return 'This query does not match information in the knowledge graph, and I could not find related support records. I can help with catalog product compatibility, features, warranties, or troubleshooting. Try asking about a specific product, model number, or part number.';
}

function formatDocumentContext(documents) {
  return documents
    .map((d, idx) => {
      const meta = [
        `Doc ${idx + 1}`,
        `ASIN: ${d.parent_asin || d.id}`,
        `Source: ${d.source_type || 'metadata'}`,
        d.review_id ? `ReviewID: ${d.review_id}` : null,
        d.rating != null ? `Rating: ${d.rating}/5` : null,
        d.verified_purchase ? 'Verified Purchase' : null,
        `Score: ${d.score}`,
      ].filter(Boolean).join(' | ');
      return `[${meta}]\n${d.text}`;
    })
    .join('\n\n');
}

/**
 * Executes QA pipeline for method:
 * "ours" | "llm_only" | "standard_rag" | "kg_only" | "hybrid"
 */
export async function processQuestion(question, method = 'ours', options = {}) {
  const startTime = Date.now();
  const userId = options.userId || null;

  // Step 0: Optional Authenticated Purchase History Context
  const purchaseContext = userId ? await getCustomerPurchaseContext(userId) : null;
  const qLower = question.toLowerCase();
  const mentionsOwned = /\b(?:i purchased|i bought|i own|my order|my purchase|my device|my product|my laptop|my tv|my television|my camera|my headphones|my watch|my smartwatch|my router|my tablet|my monitor|my charger|my cable)\b/i.test(qLower);

  // Direct purchase-history listing query
  if (/\b(?:what|which|list|show)\b.*\b(?:purchased|bought|orders|products i own)\b/i.test(qLower)) {
    if (!userId) {
      return {
        answer: 'Please log in to view your purchased products and get personalized recommendations.',
        entities: [],
        entityDetails: [],
        intent: 'general',
        facts: [],
        documents: [],
        subgraph: { nodes: [], links: [] },
        recommendedProducts: [],
        personalized: false,
        timeMs: Date.now() - startTime,
        method,
      };
    }
    if (!purchaseContext?.hasHistory) {
      return {
        answer: 'You have not completed any simulated purchases yet. Browse the storefront and click "Buy Now" to build your purchase history!',
        entities: [],
        entityDetails: [],
        intent: 'general',
        facts: [],
        documents: [],
        subgraph: { nodes: [], links: [] },
        recommendedProducts: [],
        personalized: true,
        timeMs: Date.now() - startTime,
        method,
      };
    }
    const listText = purchaseContext.purchasedProducts
      .map((p, i) => `${i + 1}. ${p.name} (ASIN: ${p.parent_asin}${p.brand ? `, Brand: ${p.brand}` : ''}${p.model_number ? `, Model: ${p.model_number}` : ''})`)
      .join('\n');
    return {
      answer: `Here are the products in your simulated purchase history:\n${listText}`,
      entities: purchaseContext.purchasedProducts.map(p => p.name),
      entityDetails: [],
      intent: 'general',
      facts: [],
      documents: [],
      subgraph: { nodes: [], links: [] },
      recommendedProducts: purchaseContext.purchasedProducts.slice(0, 4).map(summarizeProductCard),
      personalized: true,
      timeMs: Date.now() - startTime,
      method,
    };
  }

  // Step 1: Query Understanding (spaCy NER + Fine-Tuned BERT with rule fallback)
  const qAnalysis = await analyzeQuery(question);
  const entityDetails = qAnalysis.entityDetails;
  const entities = [...qAnalysis.entities];
  const intent = qAnalysis.intent;
  const intentConfidence = qAnalysis.intentConfidence;
  const nlpSource = qAnalysis.nlpSource;

  let customerContextText = '';
  let resolvedOwnedProducts = [];

  if (purchaseContext?.hasHistory) {
    // Match specific electronics device type if mentioned (e.g., "my laptop", "my camera")
    const typeKeywords = ['laptop', 'tv', 'television', 'camera', 'headphone', 'watch', 'smartwatch', 'router', 'tablet', 'monitor', 'speaker', 'mouse', 'keyboard', 'charger', 'cable'];
    const mentionedType = typeKeywords.find(tk => qLower.includes(tk));
    const candidates = mentionedType
      ? purchaseContext.purchasedProducts.filter(p => `${p.title} ${p.category}`.toLowerCase().includes(mentionedType))
      : purchaseContext.purchasedProducts;

    const matchedOwned = candidates.length > 0 ? candidates : purchaseContext.purchasedProducts;

    if (mentionsOwned && entities.length === 0 && matchedOwned.length > 1) {
      const optionsText = matchedOwned
        .slice(0, 4)
        .map(p => `- ${p.name} (${p.parent_asin})`)
        .join('\n');
      return {
        answer: `You have multiple products in your purchase history that could apply:\n${optionsText}\n\nWhich product would you like me to check?`,
        entities: matchedOwned.slice(0, 4).map(p => p.name),
        entityDetails: [],
        intent,
        facts: [],
        documents: [],
        subgraph: { nodes: [], links: [] },
        recommendedProducts: matchedOwned.slice(0, 4).map(summarizeProductCard),
        personalized: true,
        needsClarification: true,
        timeMs: Date.now() - startTime,
        method,
      };
    }

    resolvedOwnedProducts = matchedOwned.slice(0, 3);
    for (const owned of resolvedOwnedProducts) {
      if (!entities.includes(owned.name)) entities.push(owned.name);
      if (owned.model_number && !entities.includes(owned.model_number)) entities.push(owned.model_number);
    }

    customerContextText = resolvedOwnedProducts
      .map(p => `- Owned Product: ${p.name} | ASIN: ${p.parent_asin} | Brand: ${p.brand || 'Unknown'} | Model/Part: ${p.model_number || p.part_numbers?.[0] || 'N/A'}`)
      .join('\n');
  }

  let facts = [];
  let documents = [];
  let subgraph = { nodes: [], links: [] };
  let kgSource = 'none';

  const systemInstruction = `You are an expert e-commerce customer support AI.
Strict Rules:
1. Treat Knowledge Graph Facts as structured ground truth when sourced from seller_specification or product_metadata_claim.
2. When "Personalized Graph-Verified Recommendations" are provided, ALWAYS prioritize model-specific compatible products first and ensure your textual answer aligns with those recommended products (citing their exact names and ASINs).
3. Clearly distinguish:
   - Seller-claimed model-specific compatibility (e.g., COMPATIBLE_WITH specific model)
   - Brand-only match (compatible with brand in general; model unverified)
   - Unknown compatibility (no explicit compatibility record found)
   - Customer-reported experiences and suggestions (never present reviews as guaranteed technical facts)
4. NEVER present unrelated products or products with unknown compatibility as guaranteed compatible.
5. Include source references (ASINs like B073WB8WJB and Review IDs where available) when citing evidence.
6. Write in clean plain text without markdown asterisks (** or *). Use simple numbered or dash (-) lists if listing products.
7. If information is missing, uncertain, or incompatible, explicitly state so rather than inventing details.`;

  let recommendedProducts = [];
  const shouldRecommend =
    intent === 'compatibility' ||
    intent === 'general' ||
    /\b(?:recommend|compatible|replacement|part|accessory|accessories|suggest|find|buy|need|want|looking for|show me|best|charger|cable|adapter|battery|remote|case|band|mouse|keyboard|headphone|speaker|router)\b/i.test(qLower);

  if (method === 'ours' && shouldRecommend) {
    try {
      const searchRes = await personalizedProductSearch({
        query: question,
        userId,
        limit: 4,
        personalize: Boolean(userId),
      });
      recommendedProducts = searchRes.items || [];
    } catch {
      recommendedProducts = [];
    }
  }

  let answer = '';
  const TOP_K_DOCS = 4;

  switch (method) {
    case 'llm_only': {
      // Method 1: Query -> LLM -> Answer (No external retrieval)
      const prompt = `Question: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'standard_rag': {
      // Method 2: Query -> Dense Semantic Document Retrieval -> LLM -> Answer
      documents = await retrieveDense(question, TOP_K_DOCS);
      if (documents.length === 0) {
        answer = noKnowledgeMatchAnswer();
        break;
      }
      const context = formatDocumentContext(documents);
      const prompt = `Support Documents:\n${context}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'kg_only': {
      // Method 3: Query -> Entity Extraction -> KG Subgraph Retrieval -> LLM -> Answer
      const sgResult = await retrieveSubgraph(entities, { intent });
      subgraph = { nodes: sgResult.nodes, links: sgResult.links };
      facts = sgResult.triples;
      kgSource = sgResult.source;

      if (facts.length === 0) {
        answer = noKnowledgeMatchAnswer();
        break;
      }

      const factsText = facts.join('\n');
      const prompt = `Detected Entities: ${entities.join(', ')}\nClassified Intent: ${intent}\n\nKnowledge Graph Facts:\n${factsText}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'hybrid': {
      // Method 4: Query -> BM25 + Dense Hybrid Document Retrieval -> LLM -> Answer (No KG)
      documents = await retrieveHybrid(question, TOP_K_DOCS, intent);
      if (documents.length === 0) {
        answer = noKnowledgeMatchAnswer();
        break;
      }
      const context = formatDocumentContext(documents);
      const prompt = `Support Documents:\n${context}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'ours':
    default: {
      // Method 5: Proposed Graph-Enhanced RAG (Parallel KG + Hybrid Document Retrieval)
      const retrieved = await parallelRetrieve(question, entities, {
        topKDocs: TOP_K_DOCS,
        intent,
      });

      subgraph = { nodes: retrieved.subgraph.nodes, links: retrieved.subgraph.links };
      facts = retrieved.subgraph.triples;
      kgSource = retrieved.subgraph.source;
      documents = retrieved.documents;

      if (facts.length === 0) {
        const relevantDocuments = findRelevantDocuments(question, documents);
        if (relevantDocuments.length === 0) {
          answer = noKnowledgeMatchAnswer();
          break;
        }

        const fallbackInstruction = `${systemInstruction}
No matching knowledge-graph facts were found. Clearly state that no direct KG match was found, and answer strictly from the retrieved support documents without inventing missing product facts.`;
        const contextText = formatDocumentContext(relevantDocuments);
        const prompt = `Detected Entities: ${entities.join(', ') || 'None'}\nClassified Intent: ${intent}\n\nSupport Documents:\n${contextText}\n\nQuestion: ${question}`;
        const supportAnswer = await generateText(fallbackInstruction, prompt);
        answer = `No direct knowledge-graph match was found. Based on retrieved product documentation: ${supportAnswer}`;
        break;
      }

      // Enrich facts & documents with model-specific compatible recommendations so LLM context aligns with UI cards
      let recommendationsContext = '';
      if (recommendedProducts.length > 0) {
        const recLines = [];
        for (const rec of recommendedProducts) {
          const compatLabel =
            rec.compatibilityState === 'compatible'
              ? 'MODEL-SPECIFIC COMPATIBLE (seller-claimed metadata)'
              : rec.compatibilityState === 'brand_model_match'
              ? 'BRAND-LEVEL MATCH ONLY (exact model unverified)'
              : rec.compatibilityState === 'incompatible'
              ? 'EXPLICITLY INCOMPATIBLE'
              : 'COMPATIBILITY UNKNOWN';

          const prodFull = getProductByAsin(rec.parent_asin);
          const compatInfo = getProductCompatibility(rec.parent_asin);
          const evidenceNotes = [
            ...(rec.explanations || []),
            ...(compatInfo.compatible || []).slice(0, 2).map(c => c.evidence),
          ].filter(Boolean).slice(0, 2).join(' | ');

          recLines.push(
            `- ${rec.name} (ASIN: ${rec.parent_asin}${typeof rec.price === 'number' ? `, Price: $${rec.price.toFixed(2)}` : ''}) | Status: ${compatLabel}${evidenceNotes ? ` | Evidence: ${evidenceNotes}` : ''}`
          );

          // Prepend matching compatible product facts so they are never truncated
          if (rec.compatibilityState === 'compatible' || rec.compatibilityState === 'brand_model_match') {
            const factLine = `${rec.name} — compatible_with — ${resolvedOwnedProducts[0]?.model_number || resolvedOwnedProducts[0]?.name || 'purchased device'} [ASIN: ${rec.parent_asin} | seller-claimed metadata]`;
            if (!facts.includes(factLine)) facts.unshift(factLine);

            // Ensure supporting metadata document is included in documents context
            if (prodFull && !documents.some(d => d.parent_asin === rec.parent_asin)) {
              documents.unshift({
                id: `${rec.parent_asin}_compat_meta`,
                parent_asin: rec.parent_asin,
                product: rec.name,
                brand: rec.brand || '',
                category: rec.category || '',
                source_type: 'product_metadata_claim',
                text: `${prodFull.title} — Compatibility & Specs: ${(prodFull.feature_bullets || []).slice(0, 2).join(' ')} ${evidenceNotes}`.trim(),
                score: 1.0,
                retrievalType: 'graph_personalized',
              });
            }
          }
        }
        recommendationsContext = `Personalized Graph-Verified Recommendations (Aligned with Displayed Product Cards):\n${recLines.join('\n')}\n\n`;
        documents = documents.slice(0, 6);
      }

      const factsText = facts.slice(0, 40).join('\n');
      const contextText = formatDocumentContext(documents);
      const prompt = `${customerContextText ? `Authenticated Customer Purchase History (Verified):\n${customerContextText}\n\n` : ''}${recommendationsContext}Detected Entities: ${entities.join(', ') || 'None'}
Classified Intent: ${intent}

Knowledge Graph Facts (Ground Truth):
${factsText}

Support Documents:
${contextText}

Question: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }
  }

  const timeMs = Date.now() - startTime;
  const llmStatus = getLLMStatus();

  return {
    answer,
    entities,
    entityDetails,
    intent,
    intentConfidence,
    nlpSource,
    facts,
    documents,
    subgraph,
    recommendedProducts,
    personalized: Boolean(purchaseContext?.hasHistory),
    kgSource,
    llmConfigured: llmStatus.configured,
    llmProvider: llmStatus.provider,
    timeMs,
    method,
  };
}
