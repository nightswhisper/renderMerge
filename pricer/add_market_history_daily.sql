USE tf2items;

-- Compact per-item daily trusted-market summaries used for trend detection.
-- One row per SKU/date; repeated scans update that day's running cluster average.
-- This table does not replace or delete listing_history.
CREATE TABLE IF NOT EXISTS market_history_daily (
  sku                 VARCHAR(64) NOT NULL,
  history_date        DATE NOT NULL,
  buy_cluster_ref     DECIMAL(12,2) NOT NULL DEFAULT 0,
  buy_best_ref        DECIMAL(12,2) NOT NULL DEFAULT 0,
  buy_listing_count   INT NOT NULL DEFAULT 0,
  buy_trader_count    INT NOT NULL DEFAULT 0,
  buy_samples         INT NOT NULL DEFAULT 0,
  sell_cluster_ref    DECIMAL(12,2) NOT NULL DEFAULT 0,
  sell_best_ref       DECIMAL(12,2) NOT NULL DEFAULT 0,
  sell_listing_count  INT NOT NULL DEFAULT 0,
  sell_trader_count   INT NOT NULL DEFAULT 0,
  sell_samples        INT NOT NULL DEFAULT 0,
  updated_at          TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (sku, history_date),
  KEY idx_market_history_date (history_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
