import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import ForceGraph2D from 'react-force-graph-2d';
import { ThumbsUp, ThumbsDown, Clock, Tag, FileText, Network, CheckCircle2, Maximize2, Minimize2 } from 'lucide-react';

const NODE_COLORS = {
  Product: '#ff9500',        // Orange
  Brand: '#af52de',          // Purple
  Category: '#5856d6',       // Indigo
  ProductModel: '#007aff',   // Blue
  PartNumber: '#00c7be',     // Teal
  Feature: '#34c759',        // Emerald Green
  Specification: '#10b981',  // Teal Green
  Connector: '#0284c7',      // Sky Blue
  Protocol: '#7c3aed',       // Violet
  Warranty: '#ffcc00',       // Gold
  Review: '#e11d48',         // Rose
  Issue: '#ff3b30',          // Red
  Solution: '#30d158',       // Green
  Ticket: '#007aff',         // Blue
  default: '#8e8e93',        // Gray
};

function buildRelevantGraph(subgraph, entities, intent, documents) {
  const nodes = (subgraph?.nodes || []).map(node => ({
    id: String(node.id),
    name: node.name || node.id,
    val: 10,
    color: NODE_COLORS[node.type] || NODE_COLORS.default,
    type: node.type,
  }));
  const seenLinks = new Set();
  const links = (subgraph?.links || []).filter(link => {
    const source = String(link.source);
    const target = String(link.target);
    const label = String(link.label);
    const pair = [source, target].sort();
    const key = `${label}:${pair[0]}:${pair[1]}`;
    if (seenLinks.has(key)) return false;
    seenLinks.add(key);
    return true;
  }).map(link => ({
    source: String(link.source),
    target: String(link.target),
    label: link.label,
  }));
  const entityNames = new Set((entities || []).map(String));
  const matchedNodes = nodes.filter(node => entityNames.has(node.id) || entityNames.has(String(node.name)));
  const matchedIds = new Set(matchedNodes.map(node => node.id));
  let relevantLinks = [];
  const addNearbyLinks = (candidates, preferredLinks, anchorIds, limit = 3) => {
    const selected = new Map();
    const add = link => selected.set(`${link.source}:${link.label}:${link.target}`, link);
    preferredLinks.forEach(add);
    anchorIds.forEach(anchorId => {
      candidates
        .filter(link => link.source === anchorId || link.target === anchorId)
        .slice(0, limit)
        .forEach(add);
    });
    return Array.from(selected.values());
  };

  if (intent === 'compatibility') {
    const candidates = links.filter(link => {
      const relationship = String(link.label).toUpperCase();
      const isCompatibility = relationship === 'COMPATIBLE_WITH' || relationship === 'INCOMPATIBLE_WITH';
      return isCompatibility && (matchedIds.has(link.source) || matchedIds.has(link.target));
    });
    const preferred = candidates.filter(link => matchedIds.has(link.source) && matchedIds.has(link.target));
    relevantLinks = addNearbyLinks(candidates, preferred, matchedIds);
  } else if (intent === 'feature') {
    const targetDocument = (documents || []).find(document => entityNames.has(String(document.product)))
      || (documents || [])[0];
    const targetProductIds = new Set(
      nodes
        .filter(node => node.type === 'Product' && (
          matchedIds.has(node.id) || (targetDocument && node.name === targetDocument.product)
        ))
        .map(node => node.id)
    );
    const candidates = links.filter(link =>
      link.label === 'HAS_FEATURE'
      && (targetProductIds.has(link.source) || targetProductIds.has(link.target))
    );
    const preferred = candidates.filter(link =>
      (matchedIds.has(link.source) && targetProductIds.has(link.target))
      || (matchedIds.has(link.target) && targetProductIds.has(link.source))
    );
    relevantLinks = addNearbyLinks(candidates, preferred, targetProductIds, 4);
  } else {
    const relevantDocuments = (documents || []).filter(document => entityNames.has(String(document.product)));
    const targetDocuments = (relevantDocuments.length > 0 ? relevantDocuments : (documents || [])).slice(0, 2);
    const ticketIds = new Set(
      nodes
        .filter(node => node.type === 'Ticket' && targetDocuments.some(document => node.id === String(document.id)))
        .map(node => node.id)
    );
    const ticketLinks = links.filter(link => ticketIds.has(link.source) || ticketIds.has(link.target));
    const issueIds = new Set(
      ticketLinks.flatMap(link => {
        const otherId = ticketIds.has(link.source) ? link.target : link.source;
        const otherNode = nodes.find(node => node.id === otherId);
        return otherNode?.type === 'Issue' ? [otherId] : [];
      })
    );
    const issueLinks = links.filter(link =>
      (issueIds.has(link.source) && matchedIds.has(link.target))
      || (issueIds.has(link.target) && matchedIds.has(link.source))
    );
    relevantLinks = [...ticketLinks, ...issueLinks];
  }

  const relevantLinkKeys = new Set(relevantLinks.map(link => {
    const pair = [link.source, link.target].sort();
    return `${link.label}:${pair[0]}:${pair[1]}`;
  }));
  const documentIds = new Set((documents || []).map(document => String(document.id)));
  const nodesById = new Map(nodes.map(node => [node.id, node]));
  const selectedNodeIds = new Set(matchedIds);
  const selectedLinks = new Map();
  const maxVisibleNodes = 8;
  const minVisibleNodes = Math.min(5, nodes.length);

  const scoreLink = link => {
    const pair = [link.source, link.target].sort();
    const key = `${link.label}:${pair[0]}:${pair[1]}`;
    const targetNode = nodesById.get(selectedNodeIds.has(link.source) ? link.target : link.source);
    let score = relevantLinkKeys.has(key) ? 100 : 0;
    if (matchedIds.has(link.source) && matchedIds.has(link.target)) score += 50;
    if (intent === 'compatibility' && /COMPATIBLE|INCOMPATIBLE|REPLACES|HAS_PART_NUMBER|CONTAINS|MANUFACTURED_BY/.test(link.label)) score += 25;
    if (intent === 'feature' && ['HAS_FEATURE', 'HAS_PART_NUMBER', 'CONTAINS'].includes(link.label)) score += 20;
    if (intent === 'warranty' && link.label === 'HAS_WARRANTY') score += 25;
    if (intent === 'troubleshooting' && ['HAS_ISSUE', 'RESOLVED_BY', 'REPORTS', 'SUGGESTS', 'REVIEWS', 'ABOUT', 'DESCRIBES', 'RESOLVES'].includes(link.label)) score += 25;
    if (['HAS_BRAND', 'BELONGS_TO', 'SUBCATEGORY_OF'].includes(link.label)) score += 10;
    if (targetNode?.type === 'Ticket' && documentIds.has(targetNode.id)) score += 10;
    if (targetNode?.type === 'Feature' && intent === 'feature') score += 8;
    return score;
  };

  while (
    (selectedNodeIds.size < minVisibleNodes || selectedLinks.size === 0)
    && selectedNodeIds.size < maxVisibleNodes
  ) {
    const nextLink = links
      .filter(link =>
        !selectedLinks.has(`${link.source}:${link.label}:${link.target}`)
        && (selectedNodeIds.has(link.source) || selectedNodeIds.has(link.target))
      )
      .sort((a, b) => scoreLink(b) - scoreLink(a))
      .find(link => {
        const newNodes = Number(!selectedNodeIds.has(link.source)) + Number(!selectedNodeIds.has(link.target));
        return selectedNodeIds.size + newNodes <= maxVisibleNodes;
      });

    if (!nextLink) break;
    selectedLinks.set(`${nextLink.source}:${nextLink.label}:${nextLink.target}`, nextLink);
    selectedNodeIds.add(nextLink.source);
    selectedNodeIds.add(nextLink.target);
  }

  return {
    nodes: nodes.filter(node => selectedNodeIds.has(node.id)),
    links: Array.from(selectedLinks.values()),
  };
}

export default function ResultPanel({ result, onFeedback, feedbackSent, loading }) {
  const [activeFeedback, setActiveFeedback] = useState(null);
  const [isGraphFullscreen, setIsGraphFullscreen] = useState(false);
  const graphData = useMemo(
    () => buildRelevantGraph(result?.subgraph, result?.entities, result?.intent, result?.documents),
    [result]
  );

  useEffect(() => {
    if (loading) setIsGraphFullscreen(false);
  }, [loading]);

  useEffect(() => {
    if (!isGraphFullscreen || loading) return undefined;

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = event => {
      if (event.key === 'Escape') setIsGraphFullscreen(false);
    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isGraphFullscreen, loading]);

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

  const handleRating = (ratingVal) => {
    setActiveFeedback(ratingVal);
    if (onFeedback) {
      onFeedback(ratingVal);
    }
  };

  const graphPanel = (
    <div className={`sub-card graph-card${isGraphFullscreen ? ' graph-card-fullscreen' : ''}`}>
      <div className="graph-heading">
        <div className="sub-card-title">
          <Network size={16} color="var(--accent-orange-deep)" />
          Retrieved Subgraph ({graphData.nodes.length} nodes, {graphData.links.length} relationships)
        </div>
        {graphData.nodes.length > 0 && (
          <button
            type="button"
            className="graph-expand-btn"
            onClick={() => setIsGraphFullscreen(!isGraphFullscreen)}
            aria-label={isGraphFullscreen ? 'Exit fullscreen subgraph' : 'View subgraph fullscreen'}
            title={isGraphFullscreen ? 'Exit fullscreen (Esc)' : 'View fullscreen'}
          >
            {isGraphFullscreen ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
            {isGraphFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          </button>
        )}
      </div>
      {graphData.nodes.length > 0 ? (
        <div className="graph-container">
          <ForceGraph2D
            graphData={graphData}
            nodeAutoColorBy="type"
            warmupTicks={100}
            cooldownTicks={1}
            d3AlphaDecay={0.08}
            nodeCanvasObject={(node, ctx, globalScale) => {
              const label = node.name;
              const fontSize = 14 / globalScale;
              ctx.font = `${fontSize}px -apple-system, BlinkMacSystemFont, Sans-Serif`;

              ctx.beginPath();
              ctx.arc(node.x, node.y, 8, 0, 2 * Math.PI, false);
              ctx.fillStyle = node.color;
              ctx.fill();
              ctx.lineWidth = 2 / globalScale;
              ctx.strokeStyle = '#ffffff';
              ctx.stroke();

              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.lineWidth = 3 / globalScale;
              ctx.strokeStyle = '#ffffff';
              ctx.strokeText(label, node.x, node.y + 18);
              ctx.fillStyle = '#111827';
              ctx.fillText(label, node.x, node.y + 18);
            }}
            linkLabel={link => link.label}
            linkWidth={2}
            linkDirectionalArrowLength={5}
            linkColor={() => 'rgba(51, 65, 85, 0.75)'}
          />
        </div>
      ) : (
        <p className="graph-empty-state">No matching knowledge-graph subgraph was retrieved for this query.</p>
      )}
    </div>
  );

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

      {/* Interactive Graph Subgraph Visualization */}
      {isGraphFullscreen
        ? createPortal(<div className="graph-fullscreen-overlay">{graphPanel}</div>, document.body)
        : graphPanel}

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
                  <span>
                    {doc.parent_asin ? `ASIN: ${doc.parent_asin}` : `Doc [${doc.id}]`} — {doc.product}
                    {doc.source_type && <span className="doc-source-pill">{doc.source_type}</span>}
                    {doc.rating != null && <span className="doc-source-pill">★ {doc.rating}/5</span>}
                    {doc.verified_purchase && <span className="doc-source-pill">Verified</span>}
                  </span>
                  <span className="doc-score">Score: {doc.score}</span>
                </div>
                <div className="doc-text">{doc.text}</div>
              </div>
            ))}
          </div>
        </div>
      )}

    </div>
  );
}
