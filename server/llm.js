import { GoogleGenerativeAI } from '@google/generative-ai';
import OpenAI from 'openai';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '.env') });
dotenv.config({ path: path.join(__dirname, '..', '.env') });

/**
 * Single LLM wrapper module.
 * Supports Gemini or OpenAI based on LLM_PROVIDER.
 * Param defaults: temp 0.7, max_tokens 512, top_p 0.9.
 */
export async function generateText(systemInstruction, prompt) {
  const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  const geminiKey = process.env.GEMINI_API_KEY;
  const geminiModelName = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const openaiKey = process.env.OPENAI_API_KEY;

  try {
    if (provider === 'gemini' && geminiKey && geminiKey.trim() !== '' && !geminiKey.includes('your_gemini')) {
      const genAI = new GoogleGenerativeAI(geminiKey);
      const model = genAI.getGenerativeModel({
        model: geminiModelName,
        generationConfig: {
          temperature: 0.7,
          maxOutputTokens: 512,
          topP: 0.9,
        },
      });

      const fullPrompt = `${systemInstruction ? systemInstruction + '\n\n' : ''}${prompt}`;
      const result = await model.generateContent(fullPrompt);
      return result.response.text();
    } else if (provider === 'openai' && openaiKey && openaiKey.trim() !== '' && !openaiKey.includes('your_openai')) {
      const openai = new OpenAI({ apiKey: openaiKey });
      const response = await openai.chat.completions.create({
        model: 'gpt-3.5-turbo',
        messages: [
          ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
          { role: 'user', content: prompt }
        ],
        temperature: 0.7,
        max_tokens: 512,
        top_p: 0.9,
      });
      return response.choices[0]?.message?.content || '';
    }
  } catch (err) {
    console.error(`[LLM ${provider}] Error:`, err.message);

    // Specific error handling for rate limits, token exhaustion, or 429 errors
    const errStr = err.message ? err.message.toLowerCase() : '';
    if (provider === 'gemini' && errStr.includes('reported as leaked')) {
      return '⚠️ Gemini rejected this API key because it was reported as leaked. Revoke it in Google AI Studio, create a new key, and update GEMINI_API_KEY in your .env file.';
    }

    if (errStr.includes('429') || errStr.includes('resource_exhausted') || errStr.includes('quota') || errStr.includes('rate limit') || errStr.includes('token')) {
      return `⚠️ LLM Rate Limit Exceeded: The API quota or token limit has been completed for this provider. Please upgrade your LLM tier or try again later.`;
    }
    
    // Return explicit error message if model name or API key fails
    return `⚠️ LLM API Error (${err.message}). Falling back to rule-based analysis: ${fallbackSynthesize(systemInstruction, prompt)}`;
  }

  // Fallback intelligent synthesizer if no API key is configured
  return fallbackSynthesize(systemInstruction, prompt);
}

function fallbackSynthesize(systemInstruction, prompt) {
  const factsMatch = prompt.match(/Knowledge Graph Facts:\n([\s\S]*?)(?=\n\n|\nSupport Documents:|$)/);
  const docsMatch = prompt.match(/Support Documents:\n([\s\S]*?)(?=\n\n|Question:|$)/);
  const questionMatch = prompt.match(/Question:\s*(.*)/i);

  const facts = factsMatch ? factsMatch[1].trim() : '';
  const docs = docsMatch ? docsMatch[1].trim() : '';
  const question = questionMatch ? questionMatch[1].trim() : prompt;

  if (facts.includes('INCOMPATIBLE_WITH') || facts.includes('incompatible') || docs.toLowerCase().includes('incompatible')) {
    if (question.toLowerCase().includes('compatible') || question.toLowerCase().includes('work with') || question.toLowerCase().includes('pair')) {
      return `No, according to verified support records and specifications, they are incompatible. ${facts ? 'KG Fact: ' + facts.split('\n')[0] : ''}`;
    }
  }

  if (facts.includes('COMPATIBLE_WITH') || facts.includes('compatible')) {
    if (question.toLowerCase().includes('compatible') || question.toLowerCase().includes('work with') || question.toLowerCase().includes('pair')) {
      return `Yes, they are fully compatible. ${facts ? 'KG Fact: ' + facts.split('\n')[0] : ''}`;
    }
  }

  if (facts) {
    const firstFacts = facts.split('\n').filter(Boolean).slice(0, 3).join('. ');
    return `Based on verified specs: ${firstFacts}. ${docs ? 'Support Notes: ' + docs.slice(0, 200) + '...' : ''}`;
  }

  if (docs) {
    const snippet = docs.split('\n').filter(line => line.length > 10)[0] || docs.slice(0, 200);
    return `According to support logs: ${snippet}`;
  }

  return `I reviewed our product Knowledge Graph and tickets for "${question}". Please refer to standard warranty and product spec guidelines for more details.`;
}

/**
 * Simple embedding fallback generator using character n-gram TF-IDF vector or API.
 */
export async function getEmbedding(text) {
  const provider = (process.env.LLM_PROVIDER || 'gemini').toLowerCase();
  const openaiKey = process.env.OPENAI_API_KEY;

  if (provider === 'openai' && openaiKey && !openaiKey.includes('your_openai')) {
    try {
      const openai = new OpenAI({ apiKey: openaiKey });
      const res = await openai.embeddings.create({
        model: 'text-embedding-3-small',
        input: text,
      });
      return res.data[0].embedding;
    } catch (e) {
      // fallback to tfidf vector
    }
  }

  // Fast Deterministic Character TF-IDF pseudo-embedding vector (dim 128)
  const vec = new Array(128).fill(0);
  const clean = text.toLowerCase().replace(/[^a-z0-9 ]/g, '');
  const words = clean.split(/\s+/);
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
