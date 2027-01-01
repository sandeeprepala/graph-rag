import React from 'react';
import { Send, HelpCircle } from 'lucide-react';

const EXAMPLES = [
  'Is B07W8ZVKR7 AC Charger compatible with Dell XPS 13 9365?',
  'Which Samsung TV models work with BN59-01312A Voice Replacement Remote?',
  'What are the specifications and wattage of B08KSR8SKV USB-C Charger?',
  'How do customers fix Bluetooth disconnecting or pairing issues?',
  'What warranty coverage is provided for B082YB9888 Lightning Cable?',
  'Which brand manufactures B00634PLTW Portable Wireless Router?',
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
          <option value="ours">🏆 Ours (Graph-Enhanced RAG — KG + Hybrid)</option>
          <option value="llm_only">🤖 LLM Only (No Retrieval)</option>
          <option value="standard_rag">📄 Standard RAG (Dense Semantic Retrieval)</option>
          <option value="kg_only">🕸️ KG Only (Graph Subgraph Only)</option>
          <option value="hybrid">⚡ Hybrid Retrieval (BM25 + Dense, No KG)</option>
        </select>
      </div>

      <div className="input-group">
        <label className="section-label">Ask Customer Support Question</label>
        <textarea
          className="question-textarea"
          placeholder="e.g. Is B07W8ZVKR7 compatible with Dell XPS 13?"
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
          <HelpCircle size={14} /> Example Questions (Amazon Electronics Dataset)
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
