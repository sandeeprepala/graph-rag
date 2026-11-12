import { extractEntities, classifyIntent } from './queryUnderstanding.js';
import { parallelRetrieve, retrieveDocuments, retrieveSubgraph } from './retrieval.js';
import { generateText } from './llm.js';

/**
 * Executes QA pipeline for method: "ours" | "llm_only" | "standard_rag" | "kg_only" | "hybrid"
 */
export async function processQuestion(question, method = 'ours') {
  const startTime = Date.now();

  // Step 1: Query Understanding
  const entities = extractEntities(question);
  const intent = classifyIntent(question);

  let facts = [];
  let documents = [];
  let subgraph = { nodes: [], links: [] };

  // System instruction enforcing ground truth from KG
  const systemInstruction = `You are an expert e-commerce customer support AI.
Strict Rules:
1. Treat Knowledge Graph Facts as absolute ground truth and NEVER contradict them.
2. Use Support Documents for additional procedural and troubleshooting context.
3. Answer conversationally, directly, and concisely.
4. If information is missing or incompatible, explicitly state so.`;

  let answer = '';

  switch (method) {
    case 'llm_only': {
      // Baseline 1: Question -> LLM
      const prompt = `Question: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'standard_rag': {
      // Baseline 2: Document retrieval only (top 3) -> LLM
      documents = await retrieveDocuments(question, 3);
      const context = documents.map(d => d.text).join('\n\n');
      const prompt = `Support Documents:\n${context}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'kg_only': {
      // Baseline 3: Subgraph retrieval facts only -> LLM
      const sgResult = await retrieveSubgraph(entities, 2);
      subgraph = { nodes: sgResult.nodes, links: sgResult.links };
      facts = sgResult.triples;
      const factsText = facts.join('\n');
      const prompt = `Knowledge Graph Facts:\n${factsText}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'hybrid': {
      // Baseline 4: Hybrid doc retrieval with expanded context (top 5) -> LLM
      documents = await retrieveDocuments(question, 5);
      const context = documents.map(d => d.text).join('\n\n');
      const prompt = `Support Documents:\n${context}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }

    case 'ours':
    default: {
      // Algorithm 1: Graph-Enhanced RAG (Parallel Retrieval of KG + Docs)
      const retrieved = await parallelRetrieve(question, entities, 3);
      subgraph = { nodes: retrieved.subgraph.nodes, links: retrieved.subgraph.links };
      facts = retrieved.subgraph.triples;
      documents = retrieved.documents;

      const factsText = facts.length > 0 ? facts.join('\n') : 'No direct graph facts found.';
      const contextText = documents.map(d => d.text).join('\n\n');

      const prompt = `Knowledge Graph Facts (Ground Truth):\n${factsText}\n\nSupport Documents:\n${contextText}\n\nQuestion: ${question}`;
      answer = await generateText(systemInstruction, prompt);
      break;
    }
  }

  const timeMs = Date.now() - startTime;

  return {
    answer,
    entities,
    intent,
    facts,
    documents,
    subgraph,
    timeMs,
    method,
  };
}
