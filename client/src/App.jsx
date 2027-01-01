import React, { useState, useEffect } from 'react';
import {
  Search, ShoppingCart, Package, User as UserIcon, LogOut, FlaskConical,
  Home, Grid, ArrowLeft, Star, ShieldCheck, CheckCircle2, AlertTriangle, Trash2, Zap, Layers,
} from 'lucide-react';
import { apiFetch, getStoredToken, setStoredToken } from './api.js';
import ProductCard from './components/ProductCard.jsx';
import FloatingAssistant from './components/FloatingAssistant.jsx';
import ResearchView from './components/ResearchView.jsx';

export default function App() {
  const [page, setPage] = useState('home'); // home | related | browse | product | cart | orders | auth | research
  const [user, setUser] = useState(null);
  const [toast, setToast] = useState(null);

  // Storefront data
  const [facets, setFacets] = useState({ categories: [], brands: [] });
  const [recs, setRecs] = useState(null);
  const [relatedDirectory, setRelatedDirectory] = useState([]);
  const [relatedLoading, setRelatedLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [filters, setFilters] = useState({ category: '', brand: '', minPrice: '', maxPrice: '', inStockOnly: true });
  const [browseData, setBrowseData] = useState({ items: [], total: 0, page: 1, totalPages: 1, personalized: false });
  const [browseLoading, setBrowseLoading] = useState(false);

  // Product detail
  const [selectedAsin, setSelectedAsin] = useState(null);
  const [productDetail, setProductDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  // Cart & Orders
  const [cart, setCart] = useState({ items: [], subtotal: 0, currency: 'USD' });
  const [orders, setOrders] = useState([]);
  const [buyModalProduct, setBuyModalProduct] = useState(null);
  const [purchaseBusy, setPurchaseBusy] = useState(false);

  // Auth form
  const [authMode, setAuthMode] = useState('login');
  const [authForm, setAuthForm] = useState({ name: '', email: '', password: '' });
  const [authError, setAuthError] = useState('');

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 3500);
  };

  useEffect(() => {
    loadInitial();
  }, []);

  const loadInitial = async () => {
    try {
      const f = await apiFetch('/api/facets');
      setFacets(f);
    } catch {}

    if (getStoredToken()) {
      try {
        const me = await apiFetch('/api/auth/me');
        setUser(me.user);
        await refreshUserState();
      } catch {
        setStoredToken('');
      }
    }
    await refreshRecommendations();
  };

  const refreshUserState = async () => {
    try {
      const [c, o] = await Promise.all([apiFetch('/api/cart'), apiFetch('/api/orders')]);
      setCart(c);
      setOrders(o.orders || []);
    } catch {}
  };

  const refreshRecommendations = async (asin = null) => {
    try {
      const url = asin ? `/api/recommendations?limit=8&asin=${encodeURIComponent(asin)}` : '/api/recommendations?limit=8';
      const data = await apiFetch(url);
      setRecs(data);
    } catch {}
  };

  const loadRelatedDirectory = async () => {
    setRelatedLoading(true);
    try {
      const data = await apiFetch('/api/related-items');
      setRelatedDirectory(data.items || []);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setRelatedLoading(false);
    }
  };

  const runBrowseSearch = async (targetPage = 1, overrideFilters = null, overrideQuery = null) => {
    setBrowseLoading(true);
    const f = overrideFilters || filters;
    const q = overrideQuery !== null ? overrideQuery : searchQuery;
    try {
      const params = new URLSearchParams({
        q,
        category: f.category || '',
        brand: f.brand || '',
        minPrice: f.minPrice || '',
        maxPrice: f.maxPrice || '',
        inStockOnly: String(Boolean(f.inStockOnly)),
        page: String(targetPage),
        limit: '16',
      });
      const data = await apiFetch(`/api/products?${params.toString()}`);
      setBrowseData(data);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBrowseLoading(false);
    }
  };

  const openProduct = async (asin) => {
    setSelectedAsin(asin);
    setPage('product');
    setDetailLoading(true);
    try {
      const data = await apiFetch(`/api/products/${encodeURIComponent(asin)}`);
      setProductDetail(data);
      refreshRecommendations(asin);
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setDetailLoading(false);
    }
  };

  const handleAuthSubmit = async (e) => {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = authMode === 'register' ? '/api/auth/register' : '/api/auth/login';
      const payload = authMode === 'register'
        ? authForm
        : { email: authForm.email, password: authForm.password };
      const data = await apiFetch(endpoint, { method: 'POST', body: JSON.stringify(payload) });
      setStoredToken(data.token);
      setUser(data.user);
      setAuthForm({ name: '', email: '', password: '' });
      await refreshUserState();
      await refreshRecommendations();
      showToast(`Welcome, ${data.user.name}!`);
      setPage('home');
    } catch (err) {
      setAuthError(err.message);
    }
  };

  const handleLogout = () => {
    setStoredToken('');
    setUser(null);
    setCart({ items: [], subtotal: 0, currency: 'USD' });
    setOrders([]);
    refreshRecommendations();
    setPage('home');
    showToast('Signed out.');
  };

  const handleAddToCart = async (asin) => {
    if (!user) {
      showToast('Please sign in to add items to your cart.', 'error');
      setPage('auth');
      return;
    }
    try {
      const updated = await apiFetch('/api/cart/items', {
        method: 'POST',
        body: JSON.stringify({ parent_asin: asin, quantity: 1 }),
      });
      setCart(updated);
      showToast('Added to cart.');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleUpdateCartQty = async (asin, qty) => {
    try {
      const updated = await apiFetch(`/api/cart/items/${encodeURIComponent(asin)}`, {
        method: 'PATCH',
        body: JSON.stringify({ quantity: qty }),
      });
      setCart(updated);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleRemoveCartItem = async (asin) => {
    try {
      const updated = await apiFetch(`/api/cart/items/${encodeURIComponent(asin)}`, { method: 'DELETE' });
      setCart(updated);
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  const handleBuyNowClick = (prod) => {
    if (!user) {
      showToast('Please sign in to complete a simulated purchase.', 'error');
      setPage('auth');
      return;
    }
    setBuyModalProduct(prod);
  };

  const confirmSimulatedPurchase = async ({ fromCart = false } = {}) => {
    setPurchaseBusy(true);
    try {
      const body = fromCart
        ? { fromCart: true }
        : { items: [{ parent_asin: buyModalProduct.parent_asin, quantity: 1 }] };
      await apiFetch('/api/orders', { method: 'POST', body: JSON.stringify(body) });
      setBuyModalProduct(null);
      await refreshUserState();
      await refreshRecommendations();
      showToast('Simulated purchase confirmed! Your recommendations have been updated.');
      setPage('orders');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setPurchaseBusy(false);
    }
  };

  const cartCount = cart.items.reduce((sum, i) => sum + i.quantity, 0);

  return (
    <div className="store-shell">
      {/* Top Dark Navy Navigation */}
      <header className="store-navbar">
        <div className="store-nav-inner">
          <button type="button" className="store-logo" onClick={() => setPage('home')}>
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
              <circle cx="6" cy="12" r="3" fill="#FFB762" />
              <circle cx="18" cy="6" r="3" fill="#FFFFFF" />
              <circle cx="18" cy="18" r="3" fill="#FFB762" />
              <path d="M8.7 10.6L15.3 7.4M8.7 13.4L15.3 16.6" stroke="#FFB762" strokeWidth="1.8" />
            </svg>
            <span>graph-rag</span>
          </button>

          <form
            className="store-search-bar"
            onSubmit={e => {
              e.preventDefault();
              setPage('browse');
              runBrowseSearch(1);
            }}
          >
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="Search electronics, chargers, cables, model numbers..."
            />
            <button type="submit" aria-label="Search">
              <Search size={17} />
            </button>
          </form>

          <nav className="store-nav-links">
            <button type="button" className={page === 'home' ? 'active' : ''} onClick={() => setPage('home')}>
              <Home size={15} /> Home
            </button>
            <button
              type="button"
              className={page === 'related' ? 'active' : ''}
              onClick={() => {
                setPage('related');
                if (relatedDirectory.length === 0) loadRelatedDirectory();
              }}
            >
              <Layers size={15} /> Related Items
            </button>
            <button
              type="button"
              className={page === 'browse' ? 'active' : ''}
              onClick={() => {
                setPage('browse');
                if (browseData.items.length === 0) runBrowseSearch(1);
              }}
            >
              <Grid size={15} /> Browse
            </button>
            <button type="button" className={page === 'cart' ? 'active' : ''} onClick={() => setPage('cart')}>
              <ShoppingCart size={15} /> Cart {cartCount > 0 && <span className="nav-count">{cartCount}</span>}
            </button>
            <button type="button" className={page === 'orders' ? 'active' : ''} onClick={() => setPage('orders')}>
              <Package size={15} /> Orders
            </button>
            <button type="button" className={page === 'research' ? 'active' : ''} onClick={() => setPage('research')}>
              <FlaskConical size={15} /> Research
            </button>
            <button type="button" className={page === 'auth' ? 'active' : ''} onClick={() => setPage('auth')}>
              <UserIcon size={15} /> {user ? user.name.split(' ')[0] : 'Sign In'}
            </button>
          </nav>
        </div>
      </header>

      {toast && (
        <div className={`store-toast ${toast.type}`}>{toast.msg}</div>
      )}

      <main className="store-main">
        {/* HOME PAGE */}
        {page === 'home' && (
          <div className="store-page">
            <section className="store-hero">
              <div>
                <div className="hero-kicker">Knowledge-Graph Personalized Electronics Store</div>
                <h1>Find verified electronics, chargers, and accessories tailored to what you own.</h1>
                <p>
                  Powered by Neo4j compatibility graphs, hybrid semantic search, and real-world Amazon Electronics reviews.
                  {!user && ' Sign in and simulate a purchase to see live graph-based personalization.'}
                </p>
                <div className="hero-actions">
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => {
                      setPage('browse');
                      runBrowseSearch(1);
                    }}
                  >
                    Browse 2,000 Electronics &amp; Accessories
                  </button>
                  {!user && (
                    <button type="button" className="btn-outline" onClick={() => setPage('auth')}>
                      Sign In / Create Account
                    </button>
                  )}
                </div>
              </div>
            </section>

            {recs?.featuredApplianceProducts?.length > 0 && (
              <section className="store-section">
                <div className="section-head">
                  <h2>Electronics &amp; Compatible Accessories</h2>
                  <span className="muted">Featured catalog pairs ready for simulated purchase &amp; Graph-RAG compatibility</span>
                </div>
                <div className="store-grid">
                  {recs.featuredApplianceProducts.map(p => (
                    <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                  ))}
                </div>
              </section>
            )}

            {recs?.compatibleWithPurchases?.length > 0 && (
              <section className="store-section">
                <div className="section-head">
                  <h2>Compatible With Your Purchases</h2>
                  <span className="muted">Matched via Neo4j compatibility & part relationships</span>
                </div>
                <div className="store-grid">
                  {recs.compatibleWithPurchases.map(p => (
                    <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                  ))}
                </div>
              </section>
            )}

            {recs?.replacementParts?.length > 0 && (
              <section className="store-section">
                <div className="section-head">
                  <h2>Compatible Accessories &amp; Parts for Your Devices</h2>
                </div>
                <div className="store-grid">
                  {recs.replacementParts.map(p => (
                    <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                  ))}
                </div>
              </section>
            )}

            <section className="store-section">
              <div className="section-head">
                <h2>{recs?.personalized ? 'Recommended For You' : 'Popular & Top-Rated Appliances'}</h2>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setPage('browse');
                    runBrowseSearch(1);
                  }}
                >
                  View All →
                </button>
              </div>
              <div className="store-grid">
                {(recs?.recommendedForYou || []).map(p => (
                  <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                ))}
              </div>
            </section>

            {recs?.recentlyPurchased?.length > 0 && (
              <section className="store-section">
                <div className="section-head">
                  <h2>Recently Purchased</h2>
                </div>
                <div className="store-grid">
                  {recs.recentlyPurchased.map(p => (
                    <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                  ))}
                </div>
              </section>
            )}
          </div>
        )}

        {/* RELATED ITEMS PAGE */}
        {page === 'related' && (
          <div className="store-page">
            <div className="section-head">
              <div>
                <h1>Related Items Directory</h1>
                <p className="muted">
                  Top 10 commonly used electronics categories paired with their specific compatible sub-products from the catalog. Click any product or sub-product to inspect it.
                </p>
              </div>
            </div>

            {relatedLoading ? (
              <div className="empty-state"><div className="spinner" /><p>Loading compatible product pairs...</p></div>
            ) : (
              <div className="related-table-wrap">
                <table className="related-items-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Category</th>
                      <th>Specific Product</th>
                      <th>Compatible Sub-Products</th>
                    </tr>
                  </thead>
                  <tbody>
                    {relatedDirectory.length === 0 ? (
                      <tr>
                        <td colSpan={4} style={{ textAlign: 'center', padding: '28px 16px' }}>
                          <div className="muted" style={{ marginBottom: 10 }}>
                            No items loaded from <code>/api/related-items</code>. Make sure you restarted <code>npm run server</code>.
                          </div>
                          <button type="button" className="btn-primary-sm" onClick={loadRelatedDirectory}>
                            Retry Loading
                          </button>
                        </td>
                      </tr>
                    ) : relatedDirectory.map((row, idx) => (
                      <tr key={row.product.parent_asin}>
                        <td className="muted">{idx + 1}</td>
                        <td><strong>{row.categoryLabel}</strong></td>
                        <td>
                          <button
                            type="button"
                            className="table-link-btn primary"
                            onClick={() => openProduct(row.product.parent_asin)}
                          >
                            {row.product.name}
                          </button>
                          <div className="muted" style={{ fontSize: '0.76rem' }}>
                            ASIN: {row.product.parent_asin}
                            {typeof row.product.price === 'number' ? ` · $${row.product.price.toFixed(2)}` : ''}
                          </div>
                        </td>
                        <td>
                          <div className="related-links-wrap">
                            {row.compatibleSubProducts.map(sub => (
                              <button
                                key={sub.parent_asin}
                                type="button"
                                className="table-link-pill"
                                onClick={() => openProduct(sub.parent_asin)}
                                title={`${sub.relationNote} — ${sub.name}`}
                              >
                                {sub.name.length > 42 ? `${sub.name.slice(0, 40)}...` : sub.name}
                                {typeof sub.price === 'number' ? ` ($${sub.price.toFixed(2)})` : ''}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* BROWSE / SEARCH PAGE */}
        {page === 'browse' && (
          <div className="store-browse-layout">
            <aside className="store-filters">
              <h3>Filters</h3>

              <label className="filter-label">Category</label>
              <select
                value={filters.category}
                onChange={e => {
                  const next = { ...filters, category: e.target.value };
                  setFilters(next);
                  runBrowseSearch(1, next);
                }}
              >
                <option value="">All Categories</option>
                {facets.categories.slice(0, 30).map(c => (
                  <option key={c.name} value={c.name}>{c.name} ({c.count})</option>
                ))}
              </select>

              <label className="filter-label">Brand</label>
              <select
                value={filters.brand}
                onChange={e => {
                  const next = { ...filters, brand: e.target.value };
                  setFilters(next);
                  runBrowseSearch(1, next);
                }}
              >
                <option value="">All Brands</option>
                {facets.brands.slice(0, 40).map(b => (
                  <option key={b.name} value={b.name}>{b.name} ({b.count})</option>
                ))}
              </select>

              <label className="filter-label">Price Range (USD)</label>
              <div className="price-inputs">
                <input
                  type="number"
                  placeholder="Min"
                  value={filters.minPrice}
                  onChange={e => setFilters({ ...filters, minPrice: e.target.value })}
                />
                <input
                  type="number"
                  placeholder="Max"
                  value={filters.maxPrice}
                  onChange={e => setFilters({ ...filters, maxPrice: e.target.value })}
                />
              </div>

              <label className="filter-check">
                <input
                  type="checkbox"
                  checked={filters.inStockOnly}
                  onChange={e => {
                    const next = { ...filters, inStockOnly: e.target.checked };
                    setFilters(next);
                    runBrowseSearch(1, next);
                  }}
                />
                <span>Purchasable (with price) only</span>
              </label>

              <div className="filter-actions">
                <button type="button" className="btn-primary-sm" onClick={() => runBrowseSearch(1)}>
                  Apply Filters
                </button>
                <button
                  type="button"
                  className="btn-secondary-sm"
                  onClick={() => {
                    const reset = { category: '', brand: '', minPrice: '', maxPrice: '', inStockOnly: true };
                    setFilters(reset);
                    setSearchQuery('');
                    runBrowseSearch(1, reset, '');
                  }}
                >
                  Reset
                </button>
              </div>
            </aside>

            <section className="store-browse-results">
              <div className="browse-topbar">
                <div>
                  <h2>{searchQuery ? `Results for "${searchQuery}"` : 'Browse Electronics & Accessories'}</h2>
                  <p className="muted">
                    {browseData.total} products found
                    {browseData.personalized && (
                      <span className="personalized-pill"> · Personalized using your {browseData.purchasedCount} purchased item(s)</span>
                    )}
                  </p>
                </div>
              </div>

              {browseLoading ? (
                <div className="empty-state"><div className="spinner" /><p>Searching catalog & graph...</p></div>
              ) : browseData.items.length === 0 ? (
                <div className="empty-state"><p>No matching products found. Try adjusting filters.</p></div>
              ) : (
                <>
                  <div className="store-grid">
                    {browseData.items.map(p => (
                      <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                    ))}
                  </div>
                  <div className="pagination-bar">
                    <button
                      type="button"
                      className="btn-secondary-sm"
                      disabled={browseData.page <= 1}
                      onClick={() => runBrowseSearch(browseData.page - 1)}
                    >
                      Previous
                    </button>
                    <span>Page {browseData.page} of {browseData.totalPages}</span>
                    <button
                      type="button"
                      className="btn-secondary-sm"
                      disabled={browseData.page >= browseData.totalPages}
                      onClick={() => runBrowseSearch(browseData.page + 1)}
                    >
                      Next
                    </button>
                  </div>
                </>
              )}
            </section>
          </div>
        )}

        {/* PRODUCT DETAILS PAGE */}
        {page === 'product' && (
          <div className="store-page">
            <button type="button" className="back-link" onClick={() => setPage('browse')}>
              <ArrowLeft size={15} /> Back to Catalog
            </button>

            {detailLoading || !productDetail ? (
              <div className="empty-state"><div className="spinner" /><p>Loading product details...</p></div>
            ) : (
              <>
                <div className="product-detail-card">
                  <div className="detail-gallery">
                    {productDetail.product.image ? (
                      <img src={productDetail.product.image} alt={productDetail.product.title} />
                    ) : (
                      <div className="store-product-img-fallback"><Package size={48} /></div>
                    )}
                  </div>

                  <div className="detail-info">
                    <div className="store-product-brand">
                      {productDetail.product.brand || 'Appliances'} · ASIN: {productDetail.product.parent_asin}
                    </div>
                    <h1>{productDetail.product.title}</h1>

                    {productDetail.product.average_rating != null && (
                      <div className="store-product-rating">
                        <Star size={16} fill="#FFB762" color="#FFB762" />
                        <strong>{productDetail.product.average_rating}</strong>
                        <span className="muted">({productDetail.product.rating_number} ratings)</span>
                      </div>
                    )}

                    <div className="detail-price">
                      {productDetail.product.purchasable ? (
                        <span>${productDetail.product.price.toFixed(2)} USD</span>
                      ) : (
                        <span className="price-unavailable">Price unavailable in dataset (browse only)</span>
                      )}
                    </div>

                    {productDetail.product.purchasable && (
                      <div className="detail-actions">
                        <button type="button" className="btn-primary" onClick={() => handleBuyNowClick(productDetail.product)}>
                          <Zap size={16} /> Buy Now (Simulated)
                        </button>
                        <button type="button" className="btn-outline-dark" onClick={() => handleAddToCart(productDetail.product.parent_asin)}>
                          <ShoppingCart size={16} /> Add to Cart
                        </button>
                      </div>
                    )}

                    {productDetail.product.warranty && (
                      <div className="detail-warranty">
                        <ShieldCheck size={16} color="#15803D" />
                        <span><strong>Warranty:</strong> {productDetail.product.warranty}</span>
                      </div>
                    )}

                    {productDetail.product.features?.length > 0 && (
                      <div className="detail-block">
                        <h3>Specifications</h3>
                        <div className="spec-grid">
                          {productDetail.product.features.map((f, i) => (
                            <div key={i} className="spec-item">
                              <span className="muted">{f.key}:</span> <strong>{f.value}</strong>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {productDetail.product.feature_bullets?.length > 0 && (
                      <div className="detail-block">
                        <h3>Features</h3>
                        <ul className="detail-bullets">
                          {productDetail.product.feature_bullets.map((b, i) => <li key={i}>{b}</li>)}
                        </ul>
                      </div>
                    )}

                    {(productDetail.compatibility?.compatible?.length > 0 || productDetail.compatibility?.replaces?.length > 0) && (
                      <div className="detail-block">
                        <h3>Graph Compatibility & Replacement Parts</h3>
                        <div className="compat-tags">
                          {productDetail.compatibility.compatible.map((c, i) => (
                            <span key={`c_${i}`} className="compat-pill ok"><CheckCircle2 size={13} /> Fits: {c.target}</span>
                          ))}
                          {productDetail.compatibility.replaces.map((r, i) => (
                            <span key={`r_${i}`} className="compat-pill part">Replaces: {r.part}</span>
                          ))}
                          {productDetail.compatibility.incompatible.map((inc, i) => (
                            <span key={`i_${i}`} className="compat-pill bad"><AlertTriangle size={13} /> Incompatible: {inc.target}</span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Customer Reviews */}
                <section className="store-section">
                  <h2>Customer Reviews ({productDetail.reviews?.length || 0})</h2>
                  {productDetail.reviews?.length > 0 ? (
                    <div className="reviews-list">
                      {productDetail.reviews.map(rev => (
                        <div key={rev.review_id} className="review-card">
                          <div className="review-head">
                            <strong>{rev.title || 'Customer Review'}</strong>
                            <div className="review-badges">
                              {rev.rating != null && <span className="rating-pill">★ {rev.rating}/5</span>}
                              {rev.verified_purchase && <span className="verified-pill">Verified Purchase</span>}
                            </div>
                          </div>
                          <p>{rev.text}</p>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="muted">No customer reviews recorded for this product in the current subset.</p>
                  )}
                </section>

                {recs?.relatedProducts?.length > 0 && (
                  <section className="store-section">
                    <h2>Related Products</h2>
                    <div className="store-grid">
                      {recs.relatedProducts.slice(0, 4).map(p => (
                        <ProductCard key={p.parent_asin} product={p} onSelect={openProduct} onAddToCart={handleAddToCart} onBuyNow={handleBuyNowClick} />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )}
          </div>
        )}

        {/* CART PAGE */}
        {page === 'cart' && (
          <div className="store-page">
            <h1>Shopping Cart</h1>
            {!user ? (
              <div className="empty-card">
                <p>Please sign in to manage your cart and simulate purchases.</p>
                <button type="button" className="btn-primary" onClick={() => setPage('auth')}>Sign In</button>
              </div>
            ) : cart.items.length === 0 ? (
              <div className="empty-card">
                <p>Your cart is empty.</p>
                <button type="button" className="btn-primary" onClick={() => setPage('browse')}>Browse Products</button>
              </div>
            ) : (
              <div className="cart-layout">
                <div className="cart-items">
                  {cart.items.map(item => (
                    <div key={item.parent_asin} className="cart-row">
                      <img src={item.image} alt={item.name} className="cart-thumb" />
                      <div className="cart-row-info">
                        <h3 onClick={() => openProduct(item.parent_asin)}>{item.name}</h3>
                        <div className="muted">{item.brand} · ASIN: {item.parent_asin}</div>
                        <div className="cart-price">${item.price.toFixed(2)}</div>
                      </div>
                      <div className="cart-qty">
                        <button type="button" onClick={() => item.quantity > 1 && handleUpdateCartQty(item.parent_asin, item.quantity - 1)}>-</button>
                        <span>{item.quantity}</span>
                        <button type="button" onClick={() => handleUpdateCartQty(item.parent_asin, item.quantity + 1)}>+</button>
                      </div>
                      <button type="button" className="icon-danger" onClick={() => handleRemoveCartItem(item.parent_asin)}>
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
                <div className="cart-summary">
                  <h3>Simulated Order Summary</h3>
                  <div className="summary-line">
                    <span>Subtotal ({cartCount} items)</span>
                    <strong>${cart.subtotal.toFixed(2)} USD</strong>
                  </div>
                  <p className="muted" style={{ fontSize: '0.8rem', margin: '10px 0 16px' }}>
                    This is a simulated e-commerce purchase. No payment or shipping details are collected.
                  </p>
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ width: '100%' }}
                    disabled={purchaseBusy}
                    onClick={() => confirmSimulatedPurchase({ fromCart: true })}
                  >
                    {purchaseBusy ? 'Processing...' : 'Confirm Simulated Purchase'}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ORDERS PAGE */}
        {page === 'orders' && (
          <div className="store-page">
            <h1>My Simulated Orders</h1>
            {!user ? (
              <div className="empty-card">
                <p>Sign in to view your simulated order history.</p>
                <button type="button" className="btn-primary" onClick={() => setPage('auth')}>Sign In</button>
              </div>
            ) : orders.length === 0 ? (
              <div className="empty-card">
                <p>You haven't placed any simulated orders yet.</p>
                <button type="button" className="btn-primary" onClick={() => setPage('browse')}>Browse Products</button>
              </div>
            ) : (
              <div className="orders-list">
                {orders.map(ord => (
                  <div key={ord._id} className="order-card">
                    <div className="order-head">
                      <div>
                        <strong>Order #{String(ord._id).slice(-8).toUpperCase()}</strong>
                        <span className="muted"> · {new Date(ord.createdAt).toLocaleString()}</span>
                      </div>
                      <div className="order-meta">
                        <span className="sim-badge">Simulated Purchase</span>
                        <strong>${ord.totalAmount.toFixed(2)} {ord.currency}</strong>
                      </div>
                    </div>
                    <div className="order-items">
                      {ord.items.map((it, idx) => (
                        <div key={idx} className="order-item-row" onClick={() => openProduct(it.parent_asin)}>
                          {it.image && <img src={it.image} alt={it.name} />}
                          <div>
                            <div className="order-item-name">{it.name}</div>
                            <div className="muted">Qty: {it.quantity} · ${it.priceAtPurchase.toFixed(2)} · ASIN: {it.parent_asin}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* AUTH / PROFILE PAGE */}
        {page === 'auth' && (
          <div className="store-page auth-page">
            {user ? (
              <div className="auth-card">
                <h2>Customer Profile</h2>
                <div className="profile-info">
                  <div><span className="muted">Name:</span> <strong>{user.name}</strong></div>
                  <div><span className="muted">Email:</span> <strong>{user.email}</strong></div>
                  <div><span className="muted">Simulated Orders:</span> <strong>{orders.length}</strong></div>
                </div>
                <button type="button" className="btn-outline-dark" onClick={handleLogout}>
                  <LogOut size={15} /> Log Out
                </button>
              </div>
            ) : (
              <div className="auth-card">
                <div className="auth-tabs">
                  <button type="button" className={authMode === 'login' ? 'active' : ''} onClick={() => setAuthMode('login')}>
                    Sign In
                  </button>
                  <button type="button" className={authMode === 'register' ? 'active' : ''} onClick={() => setAuthMode('register')}>
                    Create Account
                  </button>
                </div>

                <form onSubmit={handleAuthSubmit} className="auth-form">
                  {authMode === 'register' && (
                    <input
                      type="text"
                      placeholder="Full Name"
                      required
                      value={authForm.name}
                      onChange={e => setAuthForm({ ...authForm, name: e.target.value })}
                    />
                  )}
                  <input
                    type="email"
                    placeholder="Email Address"
                    required
                    value={authForm.email}
                    onChange={e => setAuthForm({ ...authForm, email: e.target.value })}
                  />
                  <input
                    type="password"
                    placeholder="Password (min 6 characters)"
                    required
                    minLength={6}
                    value={authForm.password}
                    onChange={e => setAuthForm({ ...authForm, password: e.target.value })}
                  />
                  {authError && <div className="auth-error">{authError}</div>}
                  <button type="submit" className="btn-primary">
                    {authMode === 'register' ? 'Sign Up' : 'Sign In'}
                  </button>
                </form>
              </div>
            )}
          </div>
        )}

        {/* RESEARCH & EVALUATION PAGE */}
        {page === 'research' && <ResearchView />}
      </main>

      {/* SIMULATED BUY NOW MODAL */}
      {buyModalProduct && (
        <div className="modal-backdrop">
          <div className="modal-card">
            <h3>Confirm Simulated Purchase</h3>
            <p className="muted" style={{ marginBottom: 12 }}>
              This is a simulated purchase for personalization testing. No real payment or shipping occurs.
            </p>
            <div className="modal-product">
              {buyModalProduct.image && <img src={buyModalProduct.image} alt={buyModalProduct.name} />}
              <div>
                <strong>{buyModalProduct.name}</strong>
                <div className="muted">${buyModalProduct.price.toFixed(2)} USD · ASIN: {buyModalProduct.parent_asin}</div>
              </div>
            </div>
            <div className="modal-actions">
              <button type="button" className="btn-secondary-sm" onClick={() => setBuyModalProduct(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={purchaseBusy}
                onClick={() => confirmSimulatedPurchase({ fromCart: false })}
              >
                {purchaseBusy ? 'Confirming...' : 'Confirm Simulated Purchase'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FLOATING ASK GRAPH AI ASSISTANT */}
      <FloatingAssistant user={user} onOpenProduct={openProduct} />
    </div>
  );
}
