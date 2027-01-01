import React, { useState, useRef, useEffect, useMemo } from 'react';
import ForceGraph2D from 'react-force-graph-2d';
import {
  Sparkles, X, Minimize2, Maximize2, Send, ChevronDown, ChevronUp, Network, Package,
} from 'lucide-react';
import { apiFetch } from '../api.js';

const NODE_COLORS = {
  Product: '#ff9500',
  Brand: '#af52de',
  Category: '#5856d6',
  ProductModel: '#007aff',
  PartNumber: '#00c7be',
  Feature: '#34c759',
  Specification: '#10b981',
  Connector: '#0284c7',
  Protocol: '#7c3aed',
  Warranty: '#ffcc00',
  Review: '#e11d48',
  Issue: '#ff3b30',
  Solution: '#30d158',
  default: '#8e8e93',
};

function prepareGraphData(subgraph) {
  const rawNodes = (subgraph?.nodes || []).slice(0, 24);
  const allowedIds = new Set(rawNodes.map(n => String(n.id)));
  const nodes = rawNodes.map(n => ({
    id: String(n.id),
    name: n.name || n.id,
    type: n.type || 'Node',
    color: NODE_COLORS[n.type] || NODE_COLORS.default,
  }));
  const seen = new Set();
  const links = [];
  for (const l of subgraph?.links || []) {
    const source = String(l.source?.id ?? l.source);
    const target = String(l.target?.id ?? l.target);
    if (!allowedIds.has(source) || !allowedIds.has(target)) continue;
    const key = `${source}-${l.label}-${target}`;
    if (seen.has(key)) continue;
    seen.add(key);
    links.push({ source, target, label: l.label });
  }
  return { nodes, links };
}

function renderFormattedText(text, onOpenProduct) {
  const lines = String(text || '').split('\n');
  return lines.map((rawLine, lineIdx) => {
    const line = rawLine.replace(/^\s*\*\s+/, '• ');
    // Split by **bold** or ASINs like B076DKFYF9
    const parts = line.split(/(\*\*[^*]+\*\*|\bB0[A-Z0-9]{8}\b)/g);

    return (
      <div key={lineIdx} style={{ minHeight: line.trim() ? 'auto' : '8px' }}>
        {parts.map((part, i) => {
          if (part.startsWith('**') && part.endsWith('**')) {
            const inner = part.slice(2, -2);
            // Check if inner contains an ASIN
            const asinInBold = inner.match(/\bB0[A-Z0-9]{8}\b/);
            if (asinInBold) {
              return (
                <button
                  key={i}
                  type="button"
                  className="assistant-asin-link"
                  onClick={() => onOpenProduct(asinInBold[0])}
                >
                  {inner}
                </button>
              );
            }
            return <strong key={i}>{inner}</strong>;
          }
          if (/^B0[A-Z0-9]{8}$/.test(part)) {
            return (
              <button
                key={i}
                type="button"
                className="assistant-asin-link"
                onClick={() => onOpenProduct(part)}
                title={`View product ${part}`}
              >
                {part}
              </button>
            );
          }
          return <React.Fragment key={i}>{part}</React.Fragment>;
        })}
      </div>
    );
  });
}

const GUEST_SUGGESTIONS = [
  'Is B07W8ZVKR7 AC Charger compatible with Dell XPS 13?',
  'Which Samsung TVs work with BN59-01312A remote?',
  'What is the wattage of B08KSR8SKV USB-C Charger?',
];

const AUTH_SUGGESTIONS = [
  'What products have I purchased?',
  'Find a compatible charger or cable for my purchased device',
  'What problems have customers reported about my device?',
  'What warranty does my purchased product have?',
];

export default function FloatingAssistant({ user, onOpenProduct }) {
  const [open, setOpen] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [expandedTech, setExpandedTech] = useState({});
  const [activeGraphMsgId, setActiveGraphMsgId] = useState(null);
  const [showGraphPane, setShowGraphPane] = useState(true);
  const [messages, setMessages] = useState([
    {
      id: 'welcome',
      role: 'assistant',
      text: 'Hi! I am your graph-rag shopping & support assistant. Ask me about product compatibility, replacement parts, specifications, customer reviews, or your purchased appliances.',
    },
  ]);

  const listRef = useRef(null);

  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [messages, open]);

  const sendMessage = async (textOverride) => {
    const q = (textOverride ?? input).trim();
    if (!q || loading) return;

    const userMsg = { id: `u_${Date.now()}`, role: 'user', text: q };
    setMessages(prev => [...prev, userMsg]);
    if (!textOverride) setInput('');
    setLoading(true);

    try {
      const data = await apiFetch('/api/ask', {
        method: 'POST',
        body: JSON.stringify({ question: q, method: 'ours' }),
      });

      const assistantMsg = {
        id: `a_${Date.now()}`,
        role: 'assistant',
        text: data.answer,
        recommendedProducts: data.recommendedProducts || [],
        meta: {
          intent: data.intent,
          entities: data.entities || [],
          facts: data.facts || [],
          documents: data.documents || [],
          subgraph: data.subgraph || { nodes: [], links: [] },
          timeMs: data.timeMs,
          personalized: data.personalized,
        },
      };
      setMessages(prev => [...prev, assistantMsg]);
      setActiveGraphMsgId(assistantMsg.id);
    } catch (err) {
      setMessages(prev => [
        ...prev,
        { id: `e_${Date.now()}`, role: 'assistant', text: `Error: ${err.message}`, isError: true },
      ]);
    } finally {
      setLoading(false);
    }
  };

  const suggestions = user ? AUTH_SUGGESTIONS : GUEST_SUGGESTIONS;

  const activeGraphMsg = useMemo(() => {
    const assistantMsgs = messages.filter(m => m.role === 'assistant' && m.meta);
    if (assistantMsgs.length === 0) return null;
    return assistantMsgs.find(m => m.id === activeGraphMsgId) || assistantMsgs[assistantMsgs.length - 1];
  }, [messages, activeGraphMsgId]);

  const activeGraphData = useMemo(
    () => prepareGraphData(activeGraphMsg?.meta?.subgraph),
    [activeGraphMsg]
  );

  if (!open) {
    return (
      <button
        type="button"
        className="ask-graph-pill"
        onClick={() => setOpen(true)}
        aria-label="Open Ask Graph AI Assistant"
      >
        <Sparkles size={17} />
        <span>Ask Graph AI</span>
      </button>
    );
  }

  return (
    <div className={`assistant-dock ${fullscreen ? 'fullscreen' : ''} ${showGraphPane && activeGraphMsg ? 'with-graph' : ''}`}>
      {showGraphPane && activeGraphMsg && (
        <div className="assistant-graph-pane">
          <div className="assistant-graph-header">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <Network size={15} color="#FFB762" />
              <span>Retrieved Subgraph</span>
            </div>
            <span className="assistant-graph-counts">
              {activeGraphData.nodes.length} nodes · {activeGraphData.links.length} links
            </span>
          </div>
          <div className="assistant-graph-canvas">
            {activeGraphData.nodes.length > 0 ? (
              <ForceGraph2D
                graphData={activeGraphData}
                width={fullscreen ? 520 : 340}
                height={fullscreen ? 620 : 500}
                warmupTicks={80}
                cooldownTicks={1}
                d3AlphaDecay={0.08}
                nodeCanvasObject={(node, ctx, globalScale) => {
                  const label = String(node.name || '').slice(0, 22);
                  const fontSize = 11 / globalScale;
                  ctx.font = `${fontSize}px Inter, sans-serif`;
                  ctx.beginPath();
                  ctx.arc(node.x, node.y, 6, 0, 2 * Math.PI, false);
                  ctx.fillStyle = node.color;
                  ctx.fill();
                  ctx.lineWidth = 1.5 / globalScale;
                  ctx.strokeStyle = '#ffffff';
                  ctx.stroke();

                  ctx.textAlign = 'center';
                  ctx.textBaseline = 'middle';
                  ctx.lineWidth = 2.5 / globalScale;
                  ctx.strokeStyle = '#ffffff';
                  ctx.strokeText(label, node.x, node.y + 13);
                  ctx.fillStyle = '#111827';
                  ctx.fillText(label, node.x, node.y + 13);
                }}
                linkLabel={link => link.label}
                linkWidth={1.5}
                linkDirectionalArrowLength={4}
                linkColor={() => 'rgba(51, 65, 85, 0.65)'}
              />
            ) : (
              <div className="assistant-graph-empty">
                No Knowledge Graph nodes matched this turn.
              </div>
            )}
          </div>
        </div>
      )}

      <div className="assistant-panel-inner">
        <div className="assistant-header">
          <div className="assistant-brand">
            <Sparkles size={16} color="#FFB762" />
            <div>
              <div className="assistant-title">Ask Graph AI</div>
              <div className="assistant-sub">
                {user ? `Personalized for ${user.name}` : 'Graph-RAG Shopping Assistant'}
              </div>
            </div>
          </div>
          <div className="assistant-controls">
            {activeGraphMsg && (
              <button
                type="button"
                className="assistant-icon-btn"
                onClick={() => setShowGraphPane(!showGraphPane)}
                title={showGraphPane ? 'Hide subgraph' : 'Show subgraph'}
              >
                <Network size={15} />
              </button>
            )}
            <button
              type="button"
              className="assistant-icon-btn"
              onClick={() => setFullscreen(!fullscreen)}
              title={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            >
              {fullscreen ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
            </button>
            <button
              type="button"
              className="assistant-icon-btn"
              onClick={() => {
                setFullscreen(false);
                setOpen(false);
              }}
              title="Minimize"
            >
              <X size={16} />
            </button>
          </div>
        </div>

      <div className="assistant-messages" ref={listRef}>
        {messages.map(msg => (
          <div key={msg.id} className={`assistant-msg ${msg.role} ${msg.isError ? 'error' : ''}`}>
            <div className="assistant-bubble">
              {msg.role === 'assistant' ? renderFormattedText(msg.text, onOpenProduct) : msg.text}
            </div>

            {msg.recommendedProducts && msg.recommendedProducts.length > 0 && (
              <div className="assistant-recs">
                {msg.recommendedProducts.slice(0, 3).map(prod => (
                  <button
                    key={prod.parent_asin}
                    type="button"
                    className="assistant-rec-card"
                    onClick={() => {
                      onOpenProduct(prod.parent_asin);
                      if (fullscreen) setFullscreen(false);
                    }}
                  >
                    {prod.image ? (
                      <img src={prod.image} alt={prod.name} className="assistant-rec-img" />
                    ) : (
                      <div className="assistant-rec-img fallback"><Package size={16} /></div>
                    )}
                    <div className="assistant-rec-info">
                      <div className="assistant-rec-title">{prod.name}</div>
                      <div className="assistant-rec-meta">
                        {typeof prod.price === 'number' ? `$${prod.price.toFixed(2)}` : 'Browse only'}
                        {prod.brand ? ` · ${prod.brand}` : ''}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {msg.meta && (msg.meta.facts.length > 0 || msg.meta.documents.length > 0 || (msg.meta.subgraph?.nodes?.length || 0) > 0) && (
              <div className="assistant-tech">
                <button
                  type="button"
                  className="assistant-tech-toggle"
                  onClick={() => {
                    setActiveGraphMsgId(msg.id);
                    setShowGraphPane(true);
                    setExpandedTech(prev => ({ ...prev, [msg.id]: !prev[msg.id] }));
                  }}
                >
                  <Network size={13} />
                  <span>
                    Technical Evidence ({msg.meta.facts.length} KG facts, {msg.meta.documents.length} docs · {msg.meta.timeMs} ms)
                  </span>
                  {expandedTech[msg.id] ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {expandedTech[msg.id] && (
                  <div className="assistant-tech-body">
                    <div><strong>Intent:</strong> {msg.meta.intent} | <strong>Entities:</strong> {msg.meta.entities.join(', ') || 'None'}</div>
                    {msg.meta.facts.slice(0, 5).map((f, idx) => (
                      <div key={idx} className="tech-fact-line">• {f}</div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="assistant-msg assistant">
            <div className="assistant-bubble loading">Searching Knowledge Graph & reviews...</div>
          </div>
        )}
      </div>

      <div className="assistant-suggestions">
        {suggestions.map((s, idx) => (
          <button
            key={idx}
            type="button"
            className="assistant-chip"
            onClick={() => sendMessage(s)}
            disabled={loading}
          >
            {s}
          </button>
        ))}
      </div>

      <div className="assistant-composer">
        <input
          type="text"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') sendMessage();
          }}
          placeholder="Ask about compatibility, parts, or your orders..."
          disabled={loading}
        />
        <button
          type="button"
          className="assistant-send-btn"
          onClick={() => sendMessage()}
          disabled={loading || !input.trim()}
        >
          <Send size={15} />
        </button>
      </div>
      </div>
    </div>
  );
}
