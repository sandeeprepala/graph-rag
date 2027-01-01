import React, { useState } from 'react';
import { Star, ShoppingCart, Zap, CheckCircle2, AlertTriangle, Package } from 'lucide-react';

export default function ProductCard({ product, onSelect, onAddToCart, onBuyNow }) {
  const [imgError, setImgError] = useState(false);

  const hasImage = product.image && !imgError;
  const purchasable = product.purchasable && typeof product.price === 'number';
  const explanation = product.explanations && product.explanations[0];

  return (
    <div className="store-product-card">
      <div className="store-product-img-wrap" onClick={() => onSelect(product.parent_asin)}>
        {hasImage ? (
          <img
            src={product.image}
            alt={product.name}
            className="store-product-img"
            loading="lazy"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="store-product-img-fallback">
            <Package size={36} strokeWidth={1.4} />
            <span>No Image</span>
          </div>
        )}
      </div>

      <div className="store-product-body">
        <div className="store-product-brand">{product.brand || product.category}</div>
        <h3
          className="store-product-title"
          onClick={() => onSelect(product.parent_asin)}
          title={product.title || product.name}
        >
          {product.name}
        </h3>

        {product.average_rating != null && (
          <div className="store-product-rating">
            <Star size={14} fill="#FFB762" color="#FFB762" />
            <span>{product.average_rating}</span>
            <span className="muted">({product.rating_number || 0})</span>
          </div>
        )}

        {explanation && (
          <div
            className={`store-compat-note ${
              product.compatibilityState === 'incompatible' ? 'incompatible' : 'compatible'
            }`}
          >
            {product.compatibilityState === 'incompatible' ? (
              <AlertTriangle size={13} />
            ) : (
              <CheckCircle2 size={13} />
            )}
            <span>{explanation}</span>
          </div>
        )}

        <div className="store-product-footer">
          <div className="store-product-price">
            {purchasable ? (
              <span>${product.price.toFixed(2)}</span>
            ) : (
              <span className="price-unavailable">Price unavailable</span>
            )}
          </div>

          {purchasable ? (
            <div className="store-card-actions">
              <button
                type="button"
                className="btn-secondary-sm"
                onClick={() => onAddToCart(product.parent_asin)}
                title="Add to Cart"
              >
                <ShoppingCart size={14} />
              </button>
              <button
                type="button"
                className="btn-primary-sm"
                onClick={() => onBuyNow(product)}
              >
                <Zap size={13} /> Buy Now
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="btn-secondary-sm"
              onClick={() => onSelect(product.parent_asin)}
            >
              Details
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
