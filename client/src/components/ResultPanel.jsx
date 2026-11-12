import React, { useState } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import { ThumbsUp, ThumbsDown, Clock, Tag, FileText, Network, CheckCircle2 } from 'lucide-react';

const NODE_COLORS = {
  Product: '#ff9500',  // Apple Warm Orange
  Feature: '#34c759',  // Apple Emerald Green
  Issue: '#ff3b30',    // Apple Red
  Ticket: '#007aff',   // Apple Blue
  default: '#ffcc00',  // Apple Gold
};

export default function ResultPanel({ result, onFeedback, feedbackSent, loading }) {
  const [activeFeedback, setActiveFeedback] = useState(null);

  if (loading) {
    return (
      <div className="results-section">
        <div className="empty-state" style={{ minHeight: 380 }}>
          <div className="spinner" style={{ width: 44, height: 44, borderWidth: 3.5, borderColor: 'rgba(255, 149, 0, 0.2)', borderTopColor: 'var(--accent-orange)' }} />
          <h3 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.15rem', color: 'var(--text-main)', marginTop: 12 }}>
            Retrieving Knowledge Graph & Synthesizing Answer...
          </h3>
          <p style={{ fontSize: '0.86rem', color: 'var(--text-muted)', textAlign: 'center', maxWidth: 360 }}>
            Traversing Neo4j subgraphs, running hybrid document retrieval, and formulating response...
          </p>
        </div>
      </div>
    );
  }

  if (!result) {
    return (
      <div className="results-section">
        <div className="empty-state">
          <Network size={48} opacity={0.3} color="var(--accent-orange)" />
          <p>Select a method and ask a support question to inspect Graph-Enhanced RAG results.</p>
        </div>
      </div>
    );
  }

  const { answer, entities, intent, facts, documents, subgraph, timeMs, method } = result;

  // Prepare graph data for react-force-graph-2d
  const graphData = {
    nodes: (subgraph?.nodes || []).map(n => ({
      id: n.id,
      name: n.name || n.id,
      val: 6,
      color: NODE_COLORS[n.type] || NODE_COLORS.default,
      type: n.type,
    })),
    links: (subgraph?.links || []).map(l => ({
      source: l.source,
      target: l.target,
      label: l.label,
    })),
  };

  const handleRating = (ratingVal) => {
    setActiveFeedback(ratingVal);
    if (onFeedback) {
      onFeedback(ratingVal);
    }
  };

  return (
    <div className="results-section">
      {/* Answer Card */}
      <div className="answer-card">
        <div className="answer-header">
          <span className="method-tag">{method}</span>
          <span className="time-tag">
            <Clock size={14} /> {timeMs} ms
          </span>
        </div>
        <p className="answer-text">{answer}</p>

        <div className="feedback-row">
          <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>Was this answer helpful?</span>
          <button
            className={`feedback-btn up ${activeFeedback === 1 ? 'active' : ''}`}
            onClick={() => handleRating(1)}
          >
            <ThumbsUp size={14} /> Yes
          </button>
          <button
            className={`feedback-btn down ${activeFeedback === 0 ? 'active' : ''}`}
            onClick={() => handleRating(0)}
          >
            <ThumbsDown size={14} /> No
          </button>
          {feedbackSent && (
            <span style={{ fontSize: '0.8rem', color: 'var(--accent-emerald)', display: 'flex', alignItems: 'center', gap: 4 }}>
              <CheckCircle2 size={14} /> Saved
            </span>
          )}
        </div>
      </div>

      {/* Query Understanding Metadata */}
      <div className="meta-row">
        <div className="meta-box">
          <div className="meta-title">Intent Classified</div>
          <span className="intent-badge">{intent || 'general'}</span>
        </div>
        <div className="meta-box">
          <div className="meta-title">Entities Detected ({entities?.length || 0})</div>
          <div className="tags-container">
            {entities && entities.length > 0 ? (
              entities.map((e, idx) => (
                <span key={idx} className="badge">{e}</span>
              ))
            ) : (
              <span style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>None matched</span>
            )}
          </div>
        </div>
      </div>

      {/* KG Linearized Facts */}
      {facts && facts.length > 0 && (
        <div className="sub-card">
          <div className="sub-card-title">
            <Tag size={16} color="var(--accent-orange)" />
            Linearized KG Subgraph Facts ({facts.length})
          </div>
          <ul className="facts-list">
            {facts.map((fact, idx) => (
              <li key={idx} className="fact-item">{fact}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Retrieved Support Documents */}
      {documents && documents.length > 0 && (
        <div className="sub-card">
          <div className="sub-card-title">
            <FileText size={16} color="var(--accent-cyan)" />
            Retrieved Support Documents ({documents.length})
          </div>
          <div className="docs-list">
            {documents.map((doc) => (
              <div key={doc.id} className="doc-item">
                <div className="doc-header">
                  <span>Ticket [{doc.id}] - {doc.product}</span>
                  <span className="doc-score">Score: {doc.score}</span>
                </div>
                <div className="doc-text">{doc.text}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Interactive Graph Subgraph Visualization */}
      {graphData.nodes.length > 0 && (
        <div className="sub-card">
          <div className="sub-card-title">
            <Network size={16} color="var(--accent-orange-deep)" />
            Retrieved Subgraph Visualization
          </div>
          <div className="graph-container">
            <ForceGraph2D
              graphData={graphData}
              nodeAutoColorBy="type"
              nodeCanvasObject={(node, ctx, globalScale) => {
                const label = node.name;
                const fontSize = 12 / globalScale;
                ctx.font = `${fontSize}px -apple-system, BlinkMacSystemFont, Sans-Serif`;

                // Draw circle
                ctx.beginPath();
                ctx.arc(node.x, node.y, 6, 0, 2 * Math.PI, false);
                ctx.fillStyle = node.color;
                ctx.fill();

                // Draw label
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = '#1d1d1f';
                ctx.fillText(label, node.x, node.y + 10);
              }}
              linkDirectionalParticles={2}
              linkDirectionalParticleSpeed={0.005}
              linkColor={() => 'rgba(0, 0, 0, 0.15)'}
            />
          </div>
        </div>
      )}
    </div>
  );
}
