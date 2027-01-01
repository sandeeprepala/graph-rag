import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';
import { config } from './config.js';

let localEmbedderPromise = null;
let activeEmbeddingInfo = {
  provider: config.embedding.provider,
  model: config.embedding.model,
  isGenuineSemantic: config.embedding.provider !== 'tfidf_demo',
};

export function isLLMConfigured() {
  const { provider, geminiKey, openaiKey } = config.llm;
  if (provider === 'gemini') {
    return Boolean(geminiKey && !geminiKey.includes('your_gemini'));
  }
  if (provider === 'openai') {
    return Boolean(openaiKey && !openaiKey.includes('your_openai'));
  }
  return false;
}

export function getLLMStatus() {
  return {
    provider: config.llm.provider,
    model: config.llm.provider === 'openai' ? config.llm.openaiModel : config.llm.geminiModel,
    configured: isLLMConfigured(),
  };
}

export function getActiveEmbeddingInfo() {
  return { ...activeEmbeddingInfo };
}

/**
 * Single LLM wrapper module.
 * Supports Gemini or OpenAI based on LLM_PROVIDER, with consistent generation parameters
 * across all benchmark methods for fair experimental comparison.
 */
export async function generateText(systemInstruction, prompt, options = {}) {
  const provider = config.llm.provider;
  const geminiKey = config.llm.geminiKey;
  const geminiModelName = config.llm.geminiModel;
  const openaiKey = config.llm.openaiKey;
  const openaiModelName = config.llm.openaiModel;

  const temperature = options.temperature ?? 0.3;
  const maxOutputTokens = options.maxTokens ?? 512;
  const topP = options.topP ?? 0.9;

  try {
    if (provider === 'gemini' && geminiKey && !geminiKey.includes('your_gemini')) {
      const genAI = new GoogleGenerativeAI(geminiKey);
      const model = genAI.getGenerativeModel({
        model: geminiModelName,
        generationConfig: {
          temperature,
          maxOutputTokens,
          topP,
        },
      });

      const fullPrompt = `${systemInstruction ? systemInstruction + '\n\n' : ''}${prompt}`;
      const result = await model.generateContent(fullPrompt);
      return result.response.text();
    }

    if (provider === 'openai' && openaiKey && !openaiKey.includes('your_openai')) {
      const openai = new OpenAI({ apiKey: openaiKey });
      const response = await openai.chat.completions.create({
        model: openaiModelName,
        messages: [
          ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
          { role: 'user', content: prompt },
        ],
        temperature,
        max_tokens: maxOutputTokens,
        top_p: topP,
      });
      return response.choices[0]?.message?.content || '';
    }
  } catch (err) {
    console.error(`[LLM ${provider}] Error:`, err.message);

    const errStr = err.message ? err.message.toLowerCase() : '';
    if (provider === 'gemini' && errStr.includes('reported as leaked')) {
      return '⚠️ Gemini rejected this API key because it was reported as leaked. Revoke it in Google AI Studio, create a new key, and update GEMINI_API_KEY in your .env file.';
    }

    if (
      errStr.includes('429') ||
      errStr.includes('resource_exhausted') ||
      errStr.includes('quota') ||
      errStr.includes('rate limit')
    ) {
      return `⚠️ LLM Rate Limit Exceeded: The API quota or rate limit was reached for ${provider}. Falling back to structured synthesis: ${fallbackSynthesize(systemInstruction, prompt)}`;
    }

    return `⚠️ LLM API Error (${err.message}). Falling back to structured synthesis: ${fallbackSynthesize(systemInstruction, prompt)}`;
  }

  return fallbackSynthesize(systemInstruction, prompt);
}

function fallbackSynthesize(systemInstruction, prompt) {
  const factsMatch = prompt.match(/Knowledge Graph Facts(?: \(Ground Truth\))?:\n([\s\S]*?)(?=\n\nSupport Documents:|\n\nQuestion:|$)/);
  const docsMatch = prompt.match(/Support Documents(?: & Evidence)?:\n([\s\S]*?)(?=\n\nQuestion:|$)/);
  const questionMatch = prompt.match(/Question:\s*(.*)/i);

  const facts = factsMatch ? factsMatch[1].trim() : '';
  const docs = docsMatch ? docsMatch[1].trim() : '';
  const question = questionMatch ? questionMatch[1].trim() : prompt;
  const qLower = question.toLowerCase();

  if (facts.includes('INCOMPATIBLE_WITH') || facts.toLowerCase().includes('incompatible')) {
    if (qLower.includes('compatib') || qLower.includes('work with') || qLower.includes('fit')) {
      return `No — according to verified Knowledge Graph records, there is an incompatibility. ${facts.split('\n')[0]}`;
    }
  }

  if (facts.includes('COMPATIBLE_WITH') || facts.includes('REPLACES')) {
    if (qLower.includes('compatib') || qLower.includes('work with') || qLower.includes('fit') || qLower.includes('replace')) {
      const relevant = facts
        .split('\n')
        .filter(l => l.includes('COMPATIBLE_WITH') || l.includes('REPLACES'))
        .slice(0, 3)
        .join('; ');
      return `Yes, based on verified Knowledge Graph facts: ${relevant}.`;
    }
  }

  if (facts) {
    const firstFacts = facts.split('\n').filter(Boolean).slice(0, 4).join('; ');
    const docSnippet = docs ? ` Supporting evidence: ${docs.split('\n').filter(Boolean)[0].slice(0, 220)}` : '';
    return `Based on verified Knowledge Graph facts: ${firstFacts}.${docSnippet}`;
  }

  if (docs) {
    const snippet = docs.split('\n').filter(line => line.trim().length > 15)[0] || docs.slice(0, 240);
    return `Based on retrieved product documentation: ${snippet.slice(0, 320)}`;
  }

  return `Insufficient evidence in the Knowledge Graph and product documentation to answer "${question}" reliably without guessing.`;
}

async function getLocalEmbedder() {
  if (!localEmbedderPromise) {
    localEmbedderPromise = (async () => {
      const { pipeline } = await import('@huggingface/transformers');
      console.log(`[embeddings] Loading local Sentence Transformer (${config.embedding.model})...`);
      const extractor = await pipeline('feature-extraction', config.embedding.model, {
        dtype: 'q8',
      });
      console.log(`[embeddings] Local model ${config.embedding.model} ready.`);
      return extractor;
    })();
  }
  return localEmbedderPromise;
}

export function computeTfidfPseudoEmbedding(text) {
  const vec = new Array(128).fill(0);
  const clean = String(text || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ');
  const words = clean.split(/\s+/).filter(Boolean);
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    for (let j = 0; j < word.length; j++) {
      const charCode = word.charCodeAt(j);
      const idx = (charCode * (j + 1) + i * 13) % 128;
      vec[idx] += 1;
    }
  }
  const norm = Math.sqrt(vec.reduce((sum, val) => sum + val * val, 0)) || 1;
  return vec.map(v => v / norm);
}

/**
 * Generates an embedding vector for text using the configured provider:
 * 'local' (Xenova/all-MiniLM-L6-v2), 'gemini' (text-embedding-004),
 * 'openai' (text-embedding-3-small), or 'tfidf_demo' fallback.
 */
export async function getEmbedding(text) {
  const input = String(text || '').slice(0, 2000);
  const provider = config.embedding.provider;

  if (provider === 'local') {
    try {
      const extractor = await getLocalEmbedder();
      const output = await extractor(input, { pooling: 'mean', normalize: true });
      activeEmbeddingInfo = {
        provider: 'local',
        model: config.embedding.model,
        isGenuineSemantic: true,
      };
      return Array.from(output.data);
    } catch (err) {
      console.warn(`[embeddings] Local transformer unavailable (${err.message}); falling back to tfidf_demo.`);
      activeEmbeddingInfo = {
        provider: 'tfidf_demo',
        model: 'char-tfidf-128d',
        isGenuineSemantic: false,
      };
      return computeTfidfPseudoEmbedding(input);
    }
  }

  if (provider === 'gemini' && config.llm.geminiKey && !config.llm.geminiKey.includes('your_gemini')) {
    try {
      const genAI = new GoogleGenerativeAI(config.llm.geminiKey);
      const model = genAI.getGenerativeModel({ model: 'text-embedding-004' });
      const res = await model.embedContent(input);
      activeEmbeddingInfo = {
        provider: 'gemini',
        model: 'text-embedding-004',
        isGenuineSemantic: true,
      };
      return res.embedding.values;
    } catch (err) {
      console.warn(`[embeddings] Gemini embedding failed (${err.message}); falling back to tfidf_demo.`);
    }
  }

  if (provider === 'openai' && config.llm.openaiKey && !config.llm.openaiKey.includes('your_openai')) {
    try {
      const openai = new OpenAI({ apiKey: config.llm.openaiKey });
      const res = await openai.embeddings.create({
        model: 'text-embedding-3-small',
        input,
      });
      activeEmbeddingInfo = {
        provider: 'openai',
        model: 'text-embedding-3-small',
        isGenuineSemantic: true,
      };
      return res.data[0].embedding;
    } catch (err) {
      console.warn(`[embeddings] OpenAI embedding failed (${err.message}); falling back to tfidf_demo.`);
    }
  }

  activeEmbeddingInfo = {
    provider: 'tfidf_demo',
    model: 'char-tfidf-128d',
    isGenuineSemantic: false,
  };
  return computeTfidfPseudoEmbedding(input);
}

export async function getEmbeddingsBatch(texts, batchSize = 32) {
  const results = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const slice = texts.slice(i, i + batchSize);
    if (config.embedding.provider === 'local') {
      try {
        const extractor = await getLocalEmbedder();
        const output = await extractor(slice.map(t => String(t || '').slice(0, 1500)), {
          pooling: 'mean',
          normalize: true,
        });
        const dim = output.dims[output.dims.length - 1];
        for (let row = 0; row < slice.length; row++) {
          results.push(Array.from(output.data.slice(row * dim, (row + 1) * dim)));
        }
        activeEmbeddingInfo = {
          provider: 'local',
          model: config.embedding.model,
          isGenuineSemantic: true,
        };
        continue;
      } catch (err) {
        console.warn(`[embeddings] Batch local embedding failed (${err.message}); falling back per-item.`);
      }
    }
    for (const item of slice) {
      results.push(await getEmbedding(item));
    }
  }
  return results;
}
