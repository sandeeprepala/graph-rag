import React, { useState, useEffect, useMemo } from 'react';
import ChatBox from './ChatBox.jsx';
import ResultPanel from './ResultPanel.jsx';
import { MessageSquare, RefreshCw, Target, Download, ChevronDown, ChevronUp } from 'lucide-react';
import { apiFetch } from '../api.js';

export default function ResearchView() {
  const [subTab, setSubTab] = useState('retrieval'); // 'retrieval' | 'qa'
  const [question, setQuestion] = useState('Is B07W8ZVKR7 AC Charger compatible with Dell XPS 13 9365?');
  const [method, setMethod] = useState('ours');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [feedbackSent, setFeedbackSent] = useState(false);

  // 1,000-Question Retrieval-Only Evaluation state
  const [retSampleSize, setRetSampleSize] = useState(1000);
  const [retStatus, setRetStatus] = useState({ running: false, completed: 0, total: 0, elapsedMs: 0 });
  const [retReport, setRetReport] = useState(null);
  const [retSearch, setRetSearch] = useState('');
  const [retFilterStatus, setRetFilterStatus] = useState('all'); // all | pass | fail | error
  const [retPage, setRetPage] = useState(1);
  const [expandedRowId, setExpandedRowId] = useState(null);

  const handleSend = async () => {
    if (!question.trim() || loading) return;
    setLoading(true);
    setFeedbackSent(false);
    try {
      const data = await apiFetch('/api/ask', {
        method: 'POST',
        body: JSON.stringify({ question, method }),
      });
      setResult(data);
    } catch (err) {
      alert(`Error querying API: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleFeedback = async (ratingVal) => {
    try {
      await apiFetch('/api/feedback', {
        method: 'POST',
        body: JSON.stringify({ question, method, rating: ratingVal }),
      });
      setFeedbackSent(true);
    } catch (e) {
      console.warn('Feedback error:', e);
    }
  };

  const fetchRetrievalEval = async () => {
    try {
      const data = await apiFetch('/api/evaluate/retrieval');
      if (data.status) setRetStatus(data.status);
      if (data.report) setRetReport(data.report);
    } catch {}
  };

  const startRetrievalEval = async () => {
    try {
      await apiFetch('/api/evaluate/retrieval/run', {
        method: 'POST',
        body: JSON.stringify({ sampleSize: Number(retSampleSize) || 1000, concurrency: 4, force: true }),
      });
      setRetStatus({ running: true, completed: 0, total: Number(retSampleSize) || 1000, elapsedMs: 0 });
    } catch (err) {
      alert(err.message);
    }
  };

  useEffect(() => {
    if (subTab === 'retrieval') fetchRetrievalEval();
  }, [subTab]);

  useEffect(() => {
    if (!retStatus.running) return undefined;
    const timer = setInterval(async () => {
      try {
        const st = await apiFetch('/api/evaluate/retrieval/status');
        setRetStatus(st);
        if (!st.running) {
          clearInterval(timer);
          fetchRetrievalEval();
        }
      } catch {}
    }, 1500);
    return () => clearInterval(timer);
  }, [retStatus.running]);

  const filteredRetResults = useMemo(() => {
    const list = retReport?.results || [];
    const q = retSearch.trim().toLowerCase();
    return list.filter(r => {
      if (retFilterStatus !== 'all' && r.status !== retFilterStatus) return false;
      if (q && !`${r.id} ${r.question} ${r.category}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [retReport, retSearch, retFilterStatus]);

  const PAGE_SIZE = 15;
  const totalRetPages = Math.max(1, Math.ceil(filteredRetResults.length / PAGE_SIZE));
  const pagedRetResults = filteredRetResults.slice((retPage - 1) * PAGE_SIZE, retPage * PAGE_SIZE);

  return (
    <div className="research-container">
      <div className="research-header">
        <div>
          <h2>Graph-RAG Research &amp; Evaluation Lab</h2>
          <p className="muted">
            Deterministic 1,000-question Retrieval Accuracy evaluation and Neo4j subgraph inspector.
          </p>
        </div>
        <div className="research-tabs">
          <button
            type="button"
            className={`research-tab-btn ${subTab === 'retrieval' ? 'active' : ''}`}
            onClick={() => setSubTab('retrieval')}
          >
            <Target size={15} /> Retrieval Accuracy (1,000 Qs)
          </button>
          <button
            type="button"
            className={`research-tab-btn ${subTab === 'qa' ? 'active' : ''}`}
            onClick={() => setSubTab('qa')}
          >
            <MessageSquare size={15} /> QA &amp; Subgraph Inspector
          </button>
        </div>
      </div>

      {/* TAB 1: RETRIEVAL ACCURACY (1,000 QUESTIONS, 0 LLM CALLS) */}
      {subTab === 'retrieval' && (
        <div className="eval-container">
          <div className="eval-top-bar">
            <div>
              <h3>Graph RAG Retrieval Accuracy Evaluation</h3>
              <p className="muted">
                Measures Neo4j KG + Hybrid Document retrieval completeness against independent Electronics ground truth.
                {retReport?.generatedAt && ` Last run: ${new Date(retReport.generatedAt).toLocaleString()}`}
                {retReport?.graphRetrievalSources?.length > 0 && ` | Source: ${retReport.graphRetrievalSources.join(', ')}`}
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <label style={{ fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: 6 }}>
                Sample:
                <input
                  type="number"
                  min={10}
                  max={1000}
                  value={retSampleSize}
                  onChange={e => setRetSampleSize(e.target.value)}
                  disabled={retStatus.running}
                  style={{ width: 78, padding: '6px 8px', border: '1px solid var(--color-border)', borderRadius: 6 }}
                />
              </label>
              <button type="button" className="btn-primary-sm" onClick={startRetrievalEval} disabled={retStatus.running}>
                <RefreshCw size={14} className={retStatus.running ? 'spin' : ''} />
                {retStatus.running ? 'Evaluating...' : 'Run Evaluation'}
              </button>
              {retReport && (
                <>
                  <a href="/api/evaluate/retrieval/export?format=csv" className="btn-secondary-sm" style={{ textDecoration: 'none' }}>
                    <Download size={14} /> CSV
                  </a>
                  <a href="/api/evaluate/retrieval/export?format=json" className="btn-secondary-sm" style={{ textDecoration: 'none' }}>
                    <Download size={14} /> JSON
                  </a>
                </>
              )}
            </div>
          </div>

          {retStatus.running && (
            <div className="ret-progress-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.85rem', marginBottom: 6 }}>
                <span>Evaluating queries... {retStatus.completed} / {retStatus.total}</span>
                <span>Elapsed: {(retStatus.elapsedMs / 1000).toFixed(1)}s</span>
              </div>
              <div className="ret-progress-track">
                <div
                  className="ret-progress-fill"
                  style={{ width: `${retStatus.total ? (retStatus.completed / retStatus.total) * 100 : 0}%` }}
                />
              </div>
            </div>
          )}

          {retReport ? (
            <>
              <div className="ret-kpi-grid">
                <div className="ret-kpi highlight">
                  <div className="ret-kpi-label">Graph RAG Retrieval Accuracy</div>
                  <div className="ret-kpi-val">{retReport.combinedAccuracy}%</div>
                  <div className="ret-kpi-sub">{retReport.successfulRetrievals} / {retReport.evaluatedQuestions} queries passed</div>
                </div>
                <div className="ret-kpi">
                  <div className="ret-kpi-label">Required-Fact Recall</div>
                  <div className="ret-kpi-val">{(retReport.requiredFactRecall * 100).toFixed(1)}%</div>
                  <div className="ret-kpi-sub">{retReport.matchedRequiredFacts} / {retReport.totalRequiredFacts} facts</div>
                </div>
                <div className="ret-kpi">
                  <div className="ret-kpi-label">Failed / Infra Errors</div>
                  <div className="ret-kpi-val">{retReport.failedRetrievals} / {retReport.infrastructureErrors}</div>
                  <div className="ret-kpi-sub">Total benchmark: {retReport.totalBenchmarkQuestions}</div>
                </div>
                <div className="ret-kpi">
                  <div className="ret-kpi-label">Retrieval Latency (Avg / Med / P95)</div>
                  <div className="ret-kpi-val">{retReport.avgLatencyMs} ms</div>
                  <div className="ret-kpi-sub">Med: {retReport.medianLatencyMs} ms · P95: {retReport.p95LatencyMs} ms</div>
                </div>
              </div>

              <div className="ret-split-grid">
                <div className="ret-panel">
                  <h4>Retrieval Component Contribution</h4>
                  <div className="ret-bars">
                    {[
                      { label: 'Knowledge Graph Only', val: retReport.kgAccuracy },
                      { label: 'Hybrid Documents Only', val: retReport.docAccuracy },
                      { label: 'Combined Graph RAG', val: retReport.combinedAccuracy, ours: true },
                    ].map(row => (
                      <div key={row.label} className="ret-bar-row">
                        <span>{row.label}</span>
                        <div className="ret-bar-track">
                          <div className={`ret-bar-fill ${row.ours ? 'ours' : ''}`} style={{ width: `${Math.max(2, row.val)}%` }} />
                        </div>
                        <strong>{row.val}%</strong>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="ret-panel">
                  <h4>Category-Wise Retrieval Accuracy</h4>
                  <table className="eval-table">
                    <thead>
                      <tr>
                        <th>Category</th>
                        <th>Passed / Total</th>
                        <th>Accuracy</th>
                        <th>Fact Recall</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(retReport.categoryStats || []).map(c => (
                        <tr key={c.category}>
                          <td style={{ textTransform: 'capitalize' }}>{c.category}</td>
                          <td>{c.passed} / {c.total}</td>
                          <td><strong>{c.accuracy}%</strong></td>
                          <td>{(c.factRecall * 100).toFixed(1)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="ret-panel">
                <div className="eval-top-bar" style={{ marginBottom: 12 }}>
                  <h4>Detailed Question Results ({filteredRetResults.length})</h4>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input
                      type="text"
                      placeholder="Filter by ID or question..."
                      value={retSearch}
                      onChange={e => { setRetSearch(e.target.value); setRetPage(1); }}
                      style={{ padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: '0.84rem' }}
                    />
                    <select
                      value={retFilterStatus}
                      onChange={e => { setRetFilterStatus(e.target.value); setRetPage(1); }}
                      style={{ padding: '6px 10px', border: '1px solid var(--color-border)', borderRadius: 6, fontSize: '0.84rem' }}
                    >
                      <option value="all">All Statuses</option>
                      <option value="pass">Passed</option>
                      <option value="fail">Failed</option>
                      <option value="error">Errors</option>
                    </select>
                  </div>
                </div>

                <table className="eval-table">
                  <thead>
                    <tr>
                      <th>ID</th>
                      <th>Category</th>
                      <th>Question</th>
                      <th>Source</th>
                      <th>Status</th>
                      <th>Latency</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedRetResults.map(r => (
                      <React.Fragment key={r.id}>
                        <tr>
                          <td><strong>{r.id}</strong></td>
                          <td style={{ textTransform: 'capitalize' }}>{r.category}</td>
                          <td style={{ maxWidth: 420 }}>{r.question}</td>
                          <td>{r.retrievalSource}</td>
                          <td>
                            <span className={`ret-status-pill ${r.status}`}>{r.status.toUpperCase()}</span>
                          </td>
                          <td>{r.latencyMs} ms</td>
                          <td>
                            <button
                              type="button"
                              className="btn-secondary-sm"
                              onClick={() => setExpandedRowId(expandedRowId === r.id ? null : r.id)}
                            >
                              {expandedRowId === r.id ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                            </button>
                          </td>
                        </tr>
                        {expandedRowId === r.id && (
                          <tr>
                            <td colSpan={7} className="ret-expanded-cell">
                              <div><strong>Expected Facts:</strong> {(r.expectedFacts || []).join(' | ')}</div>
                              {r.missingFacts?.length > 0 && (
                                <div style={{ color: '#B91C1C' }}><strong>Missing Facts:</strong> {r.missingFacts.join(' | ')}</div>
                              )}
                              {r.contradictoryFacts?.length > 0 && (
                                <div style={{ color: '#B91C1C' }}><strong>Contradictory Facts:</strong> {r.contradictoryFacts.join(' | ')}</div>
                              )}
                              <div><strong>Retrieved KG Facts ({r.subgraphNodesCount} nodes):</strong> {(r.retrievedFacts || []).slice(0, 4).join(' ; ') || 'None'}</div>
                              {r.topDocs?.length > 0 && (
                                <div><strong>Top Retrieved Doc:</strong> [{r.topDocs[0].asin} | score {r.topDocs[0].score}] {r.topDocs[0].text}</div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    ))}
                  </tbody>
                </table>

                <div className="pagination-bar" style={{ marginTop: 14 }}>
                  <button type="button" className="btn-secondary-sm" disabled={retPage <= 1} onClick={() => setRetPage(retPage - 1)}>
                    Previous
                  </button>
                  <span>Page {retPage} of {totalRetPages}</span>
                  <button type="button" className="btn-secondary-sm" disabled={retPage >= totalRetPages} onClick={() => setRetPage(retPage + 1)}>
                    Next
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="empty-state">
              <p>Click "Run Evaluation" to evaluate the 1,000-question retrieval benchmark.</p>
            </div>
          )}
        </div>
      )}

      {subTab === 'qa' && (
        <div className="main-layout">
          <ChatBox
            question={question}
            setQuestion={setQuestion}
            method={method}
            setMethod={setMethod}
            onSend={handleSend}
            loading={loading}
          />
          <ResultPanel
            result={result}
            onFeedback={handleFeedback}
            feedbackSent={feedbackSent}
            loading={loading}
          />
        </div>
      )}
    </div>
  );
}
