import React, { useState, useEffect } from 'react';
import ChatBox from './components/ChatBox.jsx';
import ResultPanel from './components/ResultPanel.jsx';
import { Network, BarChart3, MessageSquare, Award, RefreshCw } from 'lucide-react';

export default function App() {
  const [activeTab, setActiveTab] = useState('chat'); // 'chat' | 'eval'
  const [question, setQuestion] = useState('Is AcmeWidget Pro compatible with AcmePhone 12?');
  const [method, setMethod] = useState('ours');
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [satisfaction, setSatisfaction] = useState(100);
  const [feedbackSent, setFeedbackSent] = useState(false);

  // Evaluation state
  const [evalLoading, setEvalLoading] = useState(false);
  const [evalData, setEvalData] = useState(null);

  useEffect(() => {
    fetchStats();
  }, []);

  const fetchStats = async () => {
    try {
      const res = await fetch('/api/stats');
      if (res.ok) {
        const data = await res.json();
        setSatisfaction(data.satisfactionPercent);
      }
    } catch (e) {
      console.warn('Failed to fetch stats:', e);
    }
  };

  const handleSend = async () => {
    if (!question.trim() || loading) return;
    setLoading(true);
    setFeedbackSent(false);

    try {
      const res = await fetch('/api/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, method }),
      });

      if (!res.ok) {
        throw new Error(`Server returned ${res.status}`);
      }

      const data = await res.json();
      setResult(data);
    } catch (err) {
      alert(`Error querying API: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleFeedback = async (ratingVal) => {
    try {
      const res = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question, method, rating: ratingVal }),
      });
      if (res.ok) {
        setFeedbackSent(true);
        fetchStats();
      }
    } catch (e) {
      console.warn('Feedback error:', e);
    }
  };

  const runEvaluation = async () => {
    setEvalLoading(true);
    try {
      const res = await fetch('/api/evaluate');
      if (!res.ok) throw new Error(`Server returned ${res.status}`);
      const data = await res.json();
      setEvalData(data);
    } catch (err) {
      alert(`Evaluation failed: ${err.message}`);
    } finally {
      setEvalLoading(false);
    }
  };

  return (
    <div className="app-container">
      {/* App Header */}
      <header className="app-header">
        <div className="brand-section">
          <div className="brand-icon">
            <Network size={24} />
          </div>
          <div>
            <h1 className="brand-title">KG-RAG Support</h1>
            <p className="brand-subtitle">Graph-Enhanced RAG for E-Commerce QA</p>
          </div>
        </div>

        <div className="header-controls">
          <div className="satisfaction-badge">
            <Award size={16} /> Satisfaction: {satisfaction}%
          </div>

          <button
            className={`nav-btn ${activeTab === 'chat' ? 'active' : ''}`}
            onClick={() => setActiveTab('chat')}
          >
            <MessageSquare size={16} /> Chat QA
          </button>
          <button
            className={`nav-btn ${activeTab === 'eval' ? 'active' : ''}`}
            onClick={() => {
              setActiveTab('eval');
              if (!evalData) runEvaluation();
            }}
          >
            <BarChart3 size={16} /> Benchmark Evaluation
          </button>
        </div>
      </header>

      {/* Main Content Area */}
      {activeTab === 'chat' ? (
        <main className="main-layout">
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
        </main>
      ) : (
        <div className="eval-container">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h2 style={{ fontFamily: 'var(--font-heading)', fontSize: '1.4rem' }}>
                System Benchmark Evaluation
              </h2>
              <p style={{ color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                Comparative assessment across 20 benchmark test questions (Accuracy, BLEU-4, ROUGE-L, Time).
              </p>
            </div>
            <button className="nav-btn active" onClick={runEvaluation} disabled={evalLoading}>
              <RefreshCw size={16} className={evalLoading ? 'spin' : ''} />
              {evalLoading ? 'Running Benchmark...' : 'Re-run Benchmark'}
            </button>
          </div>

          {evalLoading ? (
            <div className="empty-state" style={{ minHeight: 300 }}>
              <div className="spinner" style={{ width: 40, height: 40 }} />
              <p>Evaluating 20 test questions across 5 methods (Ours, LLM Only, Standard RAG, KG Only, Hybrid)...</p>
            </div>
          ) : evalData ? (
            <table className="eval-table">
              <thead>
                <tr>
                  <th>Method</th>
                  <th>Accuracy (%)</th>
                  <th>BLEU-4</th>
                  <th>ROUGE-L</th>
                  <th>Avg Time (ms)</th>
                </tr>
              </thead>
              <tbody>
                {evalData.map((row, idx) => (
                  <tr key={idx} className={row.Method === 'ours' ? 'highlight-ours' : ''}>
                    <td>
                      {row.Method === 'ours' ? '🏆 Ours (Graph RAG)' : row.Method}
                    </td>
                    <td>{row['Accuracy (%)']}%</td>
                    <td>{row['BLEU-4']}</td>
                    <td>{row['ROUGE-L']}</td>
                    <td>{row['Time (ms)']} ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="empty-state">
              <p>Click "Re-run Benchmark" to perform benchmark evaluation.</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
