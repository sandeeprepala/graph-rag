import React from 'react';
import { Send, Sparkles, HelpCircle } from 'lucide-react';

const EXAMPLES = [
  'Is AcmeWidget Pro compatible with AcmePhone 12?',
  'Does AcmeWidget Pro work with AcmePhone 11?',
  'What battery capacity does AcmePhone 12 have?',
  'How do I fix Bluetooth disconnecting on AcmePhone 12?',
  'What is covered under the warranty for AcmePhone 13?',
  'Can I bring Stellar PowerBank on an airplane?'
];

export default function ChatBox({ question, setQuestion, method, setMethod, onSend, loading }) {
  return (
    <div className="chat-section">
      <div className="method-select-group">
        <label className="section-label">Retrieval & Synthesis Method</label>
        <select
          className="method-select"
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          disabled={loading}
        >
          <option value="ours">🏆 Ours (Graph-Enhanced RAG - Full Algorithm 1)</option>
          <option value="llm_only">🤖 LLM Only (No Retrieval)</option>
          <option value="standard_rag">📄 Standard RAG (Doc Retrieval Only)</option>
          <option value="kg_only">🕸️ KG Only (Graph Triples Only)</option>
          <option value="hybrid">⚡ Hybrid Search (Expanded Doc Retrieval)</option>
        </select>
      </div>

      <div className="input-group">
        <label className="section-label">Ask Customer Support Question</label>
        <textarea
          className="question-textarea"
          placeholder="e.g. Is AcmeWidget Pro compatible with AcmePhone 12?"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              onSend();
            }
          }}
          disabled={loading}
        />
        <button className="send-btn" onClick={onSend} disabled={loading || !question.trim()}>
          {loading ? (
            <>
              <div className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
              Querying KG & LLM...
            </>
          ) : (
            <>
              <Send size={18} />
              Run Query
            </>
          )}
        </button>
      </div>

      <div className="examples-group">
        <div className="section-label" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <HelpCircle size={14} /> Example Questions
        </div>
        <div className="example-chips">
          {EXAMPLES.map((ex, idx) => (
            <button
              key={idx}
              className="chip"
              onClick={() => {
                setQuestion(ex);
              }}
              disabled={loading}
            >
              {ex}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
