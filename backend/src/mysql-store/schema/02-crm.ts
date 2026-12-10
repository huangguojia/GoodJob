// 建表：客户/线索/商机/待办/计划
import { ensureCheckConstraint, ensureColumn, ensureDatetimePrecision, ensureIndex, ensureUniqueIndex, replaceCheckConstraint } from "./helpers.js";
import mysql from "mysql2/promise";

export async function ensureSchemaPart2(pool: mysql.Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS deal_recommendations (
      id VARCHAR(90) PRIMARY KEY,
      signal_id VARCHAR(90) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      prospect_candidate_id VARCHAR(64) NOT NULL,
      tenant_prospect_id VARCHAR(90) DEFAULT '',
      organization_id VARCHAR(90) DEFAULT '',
      lead_id VARCHAR(64) DEFAULT '',
      customer_id VARCHAR(64) DEFAULT '',
      suggested_title VARCHAR(200) NOT NULL,
      suggested_product VARCHAR(500) NOT NULL,
      suggested_quantity INT DEFAULT 0,
      suggested_unit_price DECIMAL(14,2) DEFAULT 0,
      suggested_amount DECIMAL(14,2) DEFAULT 0,
      currency VARCHAR(12) DEFAULT 'USD',
      initial_stage VARCHAR(40) DEFAULT '询盘',
      next_action VARCHAR(200) DEFAULT '',
      next_action_at VARCHAR(40) DEFAULT '',
      expected_close_at VARCHAR(40) DEFAULT '',
      reason_codes_json JSON,
      missing_fields_json JSON,
      evidence_refs_json JSON,
      recommendation_score INT DEFAULT 0,
      duplicate_deal_ids_json JSON,
      recommendation_status VARCHAR(40) NOT NULL,
      reviewed_by VARCHAR(64) DEFAULT '',
      reviewed_at DATETIME NULL,
      review_reason VARCHAR(500) DEFAULT '',
      linked_deal_id VARCHAR(64) DEFAULT '',
      expires_at DATETIME NOT NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      UNIQUE KEY uniq_deal_recommendation_signal(
        team_id,owner_id,signal_id
      ),
      INDEX idx_deal_recommendations_candidate(
        team_id,owner_id,prospect_candidate_id,recommendation_status
      ),
      INDEX idx_deal_recommendations_lead(lead_id),
      INDEX idx_deal_recommendations_customer(customer_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS acquisition_outcome_feedback (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      deal_id VARCHAR(64) NOT NULL,
      customer_id VARCHAR(64) NOT NULL,
      lead_id VARCHAR(64) DEFAULT '',
      prospect_candidate_id VARCHAR(64) DEFAULT '',
      tenant_prospect_id VARCHAR(90) DEFAULT '',
      organization_id VARCHAR(90) DEFAULT '',
      campaign_id VARCHAR(90) DEFAULT '',
      campaign_version INT DEFAULT 0,
      strategy_id VARCHAR(90) DEFAULT '',
      run_id VARCHAR(90) DEFAULT '',
      provider_codes_json JSON,
      icp_assessment_id VARCHAR(90) DEFAULT '',
      icp_policy_id VARCHAR(90) DEFAULT '',
      outcome VARCHAR(12) NOT NULL,
      amount DECIMAL(14,2) DEFAULT 0,
      currency VARCHAR(12) DEFAULT 'USD',
      reason_category VARCHAR(80) DEFAULT '',
      reason_text TEXT,
      closed_at DATETIME NOT NULL,
      attribution_confidence INT NOT NULL,
      attribution_reason_codes_json JSON,
      payload_hash CHAR(64) NOT NULL,
      created_at DATETIME NOT NULL,
      UNIQUE KEY uniq_acquisition_outcome_deal(team_id,owner_id,deal_id),
      INDEX idx_acquisition_outcome_scope(
        team_id,owner_id,campaign_id,strategy_id,closed_at
      ),
      INDEX idx_acquisition_outcome_provider(team_id,owner_id,outcome)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_strategy_suggestions (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(90) NOT NULL,
      campaign_version INT DEFAULT 0,
      strategy_id VARCHAR(90) NOT NULL,
      suggestion_type VARCHAR(60) NOT NULL,
      sample_metrics_json JSON,
      proposed_adjustments_json JSON,
      rationale TEXT,
      reason_codes_json JSON,
      sample_from DATETIME NULL,
      sample_to DATETIME NULL,
      payload_hash CHAR(64) NOT NULL,
      suggestion_status VARCHAR(20) NOT NULL,
      reviewed_by VARCHAR(64) DEFAULT '',
      reviewed_at DATETIME NULL,
      review_note VARCHAR(500) DEFAULT '',
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      UNIQUE KEY uniq_prospect_strategy_suggestion_payload(
        team_id,owner_id,payload_hash
      ),
      INDEX idx_prospect_strategy_suggestion_scope(
        team_id,owner_id,suggestion_status,created_at
      ),
      INDEX idx_prospect_strategy_suggestion_strategy(
        team_id,owner_id,campaign_id,strategy_id
      )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ai_model_configs (
      id VARCHAR(64) PRIMARY KEY,
      provider VARCHAR(40) NOT NULL DEFAULT 'openai',
      protocol VARCHAR(40) NOT NULL DEFAULT 'openai-compatible',
      name VARCHAR(120) NOT NULL,
      base_url VARCHAR(255) NOT NULL,
      model VARCHAR(120) NOT NULL,
      api_key TEXT,
      enabled BOOLEAN DEFAULT FALSE,
      temperature DECIMAL(4,2) DEFAULT 0.10,
      use_lead_finder BOOLEAN DEFAULT TRUE,
      use_website_parse BOOLEAN DEFAULT TRUE,
      use_scoring BOOLEAN DEFAULT TRUE,
      use_email_draft BOOLEAN DEFAULT TRUE,
      use_exam BOOLEAN DEFAULT FALSE,
      last_test_at DATETIME NULL,
      last_test_status VARCHAR(20) DEFAULT 'untested',
      last_test_message VARCHAR(255) DEFAULT '',
      web_search_status VARCHAR(20) DEFAULT 'untested',
      web_search_test_at DATETIME NULL,
      web_search_test_message VARCHAR(500) DEFAULT '',
      web_search_citation_count INT DEFAULT 0,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_ai_model_owner(owner_id)
    )`);
  await ensureColumn(pool, "ai_model_configs", "protocol", "VARCHAR(40) NOT NULL DEFAULT 'openai-compatible'");
  await ensureColumn(pool, "ai_model_configs", "temperature", "DECIMAL(4,2) DEFAULT 0.10");
  await ensureColumn(pool, "ai_model_configs", "use_lead_finder", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "ai_model_configs", "use_website_parse", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "ai_model_configs", "use_scoring", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "ai_model_configs", "use_email_draft", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "ai_model_configs", "use_exam", "BOOLEAN DEFAULT FALSE");
  await ensureColumn(pool, "ai_model_configs", "last_test_at", "DATETIME NULL");
  await ensureColumn(pool, "ai_model_configs", "last_test_status", "VARCHAR(20) DEFAULT 'untested'");
  await ensureColumn(pool, "ai_model_configs", "last_test_message", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "ai_model_configs", "web_search_status", "VARCHAR(20) DEFAULT 'untested'");
  await ensureColumn(pool, "ai_model_configs", "web_search_test_at", "DATETIME NULL");
  await ensureColumn(pool, "ai_model_configs", "web_search_test_message", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "ai_model_configs", "web_search_citation_count", "INT DEFAULT 0");
  await pool.query(`CREATE TABLE IF NOT EXISTS products (
      id VARCHAR(64) PRIMARY KEY,
      name_zh VARCHAR(200) NOT NULL DEFAULT '',
      name_en VARCHAR(200) NOT NULL DEFAULT '',
      model VARCHAR(200) NOT NULL DEFAULT '',
      category VARCHAR(80) NOT NULL DEFAULT '',
      unit VARCHAR(20) NOT NULL DEFAULT 'pcs',
      price DECIMAL(18,4) NOT NULL DEFAULT 0,
      currency VARCHAR(10) NOT NULL DEFAULT 'USD',
      hs_code VARCHAR(40) NOT NULL DEFAULT '',
      description_zh TEXT,
      description_en TEXT,
      tags JSON,
      image_url VARCHAR(512) NOT NULL DEFAULT '',
      sku VARCHAR(64) NOT NULL DEFAULT '',
      material VARCHAR(120) NOT NULL DEFAULT '',
      color VARCHAR(120) NOT NULL DEFAULT '',
      size_spec VARCHAR(200) NOT NULL DEFAULT '',
      net_weight DECIMAL(12,3) NULL,
      pack_weight DECIMAL(12,3) NULL,
      pack_length DECIMAL(10,2) NULL,
      pack_width DECIMAL(10,2) NULL,
      pack_height DECIMAL(10,2) NULL,
      units_per_carton INT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_products_owner(owner_id),
      INDEX idx_products_category(category)
    )`);
  await ensureColumn(pool, "products", "sku", "VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "products", "material", "VARCHAR(120) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "products", "color", "VARCHAR(120) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "products", "size_spec", "VARCHAR(200) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "products", "net_weight", "DECIMAL(12,3) NULL");
  await ensureColumn(pool, "products", "pack_weight", "DECIMAL(12,3) NULL");
  await ensureColumn(pool, "products", "pack_length", "DECIMAL(10,2) NULL");
  await ensureColumn(pool, "products", "pack_width", "DECIMAL(10,2) NULL");
  await ensureColumn(pool, "products", "pack_height", "DECIMAL(10,2) NULL");
  await ensureColumn(pool, "products", "units_per_carton", "INT NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS shipments (
      id VARCHAR(64) PRIMARY KEY,
      shipment_no VARCHAR(80) NOT NULL DEFAULT '',
      deal_id VARCHAR(64) NOT NULL DEFAULT '',
      deal_title VARCHAR(200) NOT NULL DEFAULT '',
      customer_name VARCHAR(200) NOT NULL DEFAULT '',
      destination_country VARCHAR(120) NOT NULL DEFAULT '',
      destination_port VARCHAR(160) NOT NULL DEFAULT '',
      destination_address TEXT,
      courier VARCHAR(40) NOT NULL DEFAULT '',
      tracking_code VARCHAR(120) NOT NULL DEFAULT '',
      tracking_image_url VARCHAR(512) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT 'draft',
      status_source VARCHAR(20) NOT NULL DEFAULT 'local',
      last_synced_at VARCHAR(40) NOT NULL DEFAULT '',
      sync_error VARCHAR(500) NOT NULL DEFAULT '',
      tracking_events JSON,
      shipped_at VARCHAR(40) NOT NULL DEFAULT '',
      estimated_arrival VARCHAR(40) NOT NULL DEFAULT '',
      note TEXT,
      items JSON,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_shipments_owner(owner_id),
      INDEX idx_shipments_deal(deal_id)
    )`);
  await ensureColumn(pool, "shipments", "destination_country", "VARCHAR(120) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "shipments", "destination_port", "VARCHAR(160) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "shipments", "destination_address", "TEXT NULL");
  await ensureColumn(pool, "shipments", "status_source", "VARCHAR(20) NOT NULL DEFAULT 'local'");
  await ensureColumn(pool, "shipments", "last_synced_at", "VARCHAR(40) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "shipments", "sync_error", "VARCHAR(500) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "shipments", "tracking_events", "JSON NULL");
  await ensureColumn(pool, "shipments", "order_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS orders (
      id VARCHAR(64) PRIMARY KEY,
      order_no VARCHAR(40) NOT NULL,
      company_order_no VARCHAR(80) NOT NULL DEFAULT '',
      deal_id VARCHAR(64) NULL,
      split_seq INT NOT NULL DEFAULT 1,
      customer_id VARCHAR(64) NOT NULL DEFAULT '',
      customer_name VARCHAR(200) NOT NULL DEFAULT '',
      order_status VARCHAR(24) NOT NULL DEFAULT 'pending',
      currency VARCHAR(12) NOT NULL DEFAULT 'USD',
      amount DECIMAL(14,2) NOT NULL DEFAULT 0,
      incoterm VARCHAR(80) NOT NULL DEFAULT '',
      payment_term VARCHAR(255) NOT NULL DEFAULT '',
      port_loading VARCHAR(120) NOT NULL DEFAULT '',
      port_discharge VARCHAR(120) NOT NULL DEFAULT '',
      buyer_po_no VARCHAR(80) NOT NULL DEFAULT '',
      production_required TINYINT NOT NULL DEFAULT 0,
      expected_ship_at DATE NULL,
      confirmed_at DATETIME NULL,
      shipped_at DATETIME NULL,
      delivered_at DATETIME NULL,
      completed_at DATETIME NULL,
      cancelled_at DATETIME NULL,
      cancel_reason VARCHAR(500) NOT NULL DEFAULT '',
      erp_order_no VARCHAR(80) NOT NULL DEFAULT '',
      erp_sync_status VARCHAR(20) NOT NULL DEFAULT 'none',
      order_source VARCHAR(20) NOT NULL DEFAULT 'manual',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      remark TEXT,
      created_by VARCHAR(64) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      UNIQUE KEY uk_orders_no (order_no),
      UNIQUE KEY uk_orders_deal_split (deal_id, split_seq),
      INDEX idx_orders_team_status (team_id, order_status),
      INDEX idx_orders_customer (customer_id),
      INDEX idx_orders_owner (owner_id, order_status),
      INDEX idx_orders_expected (expected_ship_at)
    )`);
  await pool.query("ALTER TABLE orders MODIFY COLUMN deal_id VARCHAR(64) NULL");
  await pool.query("UPDATE orders SET deal_id = NULL WHERE deal_id = ''");
  await ensureColumn(pool, "orders", "company_order_no", "VARCHAR(80) NOT NULL DEFAULT ''");
  await ensureIndex(pool, "orders", "idx_orders_company_no", "(team_id, company_order_no)");
  await pool.query(`CREATE TABLE IF NOT EXISTS order_items (
      id VARCHAR(64) PRIMARY KEY,
      order_id VARCHAR(64) NOT NULL,
      line_no INT NOT NULL DEFAULT 10,
      product VARCHAR(200) NOT NULL DEFAULT '',
      spec VARCHAR(200) NOT NULL DEFAULT '',
      qty DECIMAL(14,3) NOT NULL DEFAULT 0,
      unit VARCHAR(20) NOT NULL DEFAULT '',
      unit_price DECIMAL(14,4) NOT NULL DEFAULT 0,
      amount DECIMAL(14,2) NOT NULL DEFAULT 0,
      shipped_qty DECIMAL(14,3) NOT NULL DEFAULT 0,
      remark VARCHAR(500) NOT NULL DEFAULT '',
      UNIQUE KEY uk_order_items_line (order_id, line_no),
      INDEX idx_order_items_order (order_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_events (
      id VARCHAR(64) PRIMARY KEY,
      order_id VARCHAR(64) NOT NULL,
      event_type VARCHAR(24) NOT NULL DEFAULT 'note',
      from_status VARCHAR(24) NOT NULL DEFAULT '',
      to_status VARCHAR(24) NOT NULL DEFAULT '',
      content VARCHAR(2000) NOT NULL DEFAULT '',
      operator_id VARCHAR(64) NOT NULL DEFAULT '',
      ref_type VARCHAR(32) NOT NULL DEFAULT '',
      ref_id VARCHAR(64) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      INDEX idx_order_events_order (order_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS order_files (
      id VARCHAR(64) PRIMARY KEY,
      order_id VARCHAR(64) NOT NULL,
      asset_id VARCHAR(64) NOT NULL,
      file_kind VARCHAR(20) NOT NULL DEFAULT 'other',
      note VARCHAR(200) NOT NULL DEFAULT '',
      created_by VARCHAR(64) NOT NULL DEFAULT '',
      created_at DATETIME NOT NULL,
      UNIQUE KEY uk_order_files (order_id, asset_id),
      INDEX idx_order_files_order (order_id)
    )`);
  await ensureColumn(pool, "order_files", "superseded_by_file_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "deals", "order_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "deals", "packaging_plan_id", "VARCHAR(80) NOT NULL DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS logs (
      id VARCHAR(64) PRIMARY KEY,
      level VARCHAR(12) NOT NULL DEFAULT 'info',
      category VARCHAR(20) NOT NULL DEFAULT 'system',
      action VARCHAR(60) NOT NULL DEFAULT '',
      message VARCHAR(800) NOT NULL DEFAULT '',
      actor_id VARCHAR(64) NOT NULL DEFAULT '',
      actor_name VARCHAR(120) NOT NULL DEFAULT '',
      meta JSON,
      created_at VARCHAR(40) NOT NULL DEFAULT '',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_logs_owner(owner_id),
      INDEX idx_logs_created(created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS lead_source_configs (
      id VARCHAR(64) PRIMARY KEY,
      provider VARCHAR(40) NOT NULL,
      scope VARCHAR(20) NOT NULL DEFAULT 'personal',
      api_key TEXT,
      base_url VARCHAR(255) DEFAULT '',
      enabled BOOLEAN DEFAULT FALSE,
      last_test_at DATETIME NULL,
      last_test_status VARCHAR(20) DEFAULT 'untested',
      last_test_message VARCHAR(255) DEFAULT '',
      usage_json TEXT,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_lead_source_owner(owner_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS provider_catalog (
      id VARCHAR(64) PRIMARY KEY,
      code VARCHAR(64) NOT NULL UNIQUE,
      name VARCHAR(160) NOT NULL,
      category VARCHAR(40) NOT NULL,
      source_level VARCHAR(40) NOT NULL,
      access_mode VARCHAR(40) NOT NULL,
      base_url VARCHAR(255) DEFAULT '',
      official_docs_url VARCHAR(255) DEFAULT '',
      capability_json JSON NOT NULL,
      allowed_fields_json JSON NOT NULL,
      license_policy_json JSON NOT NULL,
      default_rate_policy_json JSON NOT NULL,
      retention_policy_json JSON NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      version VARCHAR(40) NOT NULL DEFAULT '1.0',
      reviewed_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      INDEX idx_provider_catalog_status(status)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS provider_connections (
      id VARCHAR(64) PRIMARY KEY,
      provider_id VARCHAR(64) NOT NULL,
      scope VARCHAR(20) NOT NULL DEFAULT 'personal',
      credential_ref VARCHAR(80) NOT NULL UNIQUE,
      configuration_encrypted TEXT NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'disabled',
      quota_policy_json JSON NOT NULL,
      budget_policy_json JSON NOT NULL,
      last_health_at DATETIME NULL,
      last_health_status VARCHAR(20) NOT NULL DEFAULT 'untested',
      last_error_code VARCHAR(80) DEFAULT '',
      last_health_message VARCHAR(255) DEFAULT '',
      usage_text TEXT,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      UNIQUE KEY uk_provider_connection_owner(provider_id, owner_id),
      INDEX idx_provider_connection_team(team_id),
      INDEX idx_provider_connection_status(status)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS provider_request_logs (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      provider_id VARCHAR(64) NOT NULL,
      connection_id VARCHAR(64) DEFAULT '',
      run_id VARCHAR(80) NOT NULL,
      run_shard_id VARCHAR(120) NOT NULL,
      request_fingerprint CHAR(64) NOT NULL,
      endpoint_code VARCHAR(80) NOT NULL,
      http_status INT NOT NULL DEFAULT 0,
      attempt INT NOT NULL DEFAULT 1,
      quota_units DECIMAL(12,4) NOT NULL DEFAULT 0,
      cost_amount DECIMAL(16,6) NOT NULL DEFAULT 0,
      currency VARCHAR(12) DEFAULT '',
      duration_ms INT NOT NULL DEFAULT 0,
      response_size BIGINT NOT NULL DEFAULT 0,
      error_code VARCHAR(80) DEFAULT '',
      requested_at DATETIME(3) NOT NULL,
      INDEX idx_provider_request_team_time(team_id, requested_at),
      INDEX idx_provider_request_owner_time(owner_id, requested_at),
      INDEX idx_provider_request_run(run_id),
      INDEX idx_provider_request_provider(provider_id, requested_at)
    )`);
  await ensureDatetimePrecision(
      pool,
      "provider_request_logs",
      "requested_at",
      false
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS provider_response_cache (
      id VARCHAR(80) PRIMARY KEY,
      provider_id VARCHAR(64) NOT NULL,
      provider_version VARCHAR(40) NOT NULL,
      request_fingerprint CHAR(64) NOT NULL,
      payload_encrypted MEDIUMTEXT NOT NULL,
      payload_hash CHAR(64) NOT NULL,
      fetched_at DATETIME NOT NULL,
      expires_at DATETIME NOT NULL,
      license_scope VARCHAR(80) NOT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      UNIQUE KEY uk_provider_response_cache(provider_id, provider_version, request_fingerprint, license_scope),
      INDEX idx_provider_response_cache_expiry(status, expires_at)
    )`);
  await ensureUniqueIndex(pool, "provider_response_cache", "uk_provider_response_cache", [
      "provider_id",
      "provider_version",
      "request_fingerprint",
      "license_scope"
    ]);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_campaigns (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      name VARCHAR(160) NOT NULL,
      status VARCHAR(20) NOT NULL,
      current_version INT NOT NULL,
      revision_no INT NOT NULL,
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      archived_at DATETIME(3) NULL,
      UNIQUE KEY uk_prospect_campaign_team_id(team_id, id),
      INDEX idx_prospect_campaign_owner_status(team_id, owner_id, status),
      INDEX idx_prospect_campaign_updated(team_id, updated_at),
      CONSTRAINT chk_prospect_campaign_status
        CHECK (status IN ('draft','active','paused','completed','archived')),
      CONSTRAINT chk_prospect_campaign_versions
        CHECK (current_version >= 1 AND revision_no >= 1)
    )`);
  await ensureUniqueIndex(
      pool,
      "prospect_campaigns",
      "uk_prospect_campaign_team_id",
      ["team_id", "id"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_campaign_versions (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      version_no INT NOT NULL,
      snapshot_json JSON NOT NULL,
      content_hash CHAR(64) NOT NULL,
      change_summary VARCHAR(500) DEFAULT '',
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_campaign_version(team_id, campaign_id, version_no),
      INDEX idx_prospect_campaign_version_time(team_id, campaign_id, created_at),
      CONSTRAINT fk_prospect_campaign_version_campaign
        FOREIGN KEY (team_id, campaign_id)
        REFERENCES prospect_campaigns(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_campaign_version_no CHECK (version_no >= 1)
    )`);
  await ensureUniqueIndex(
      pool,
      "prospect_campaign_versions",
      "uk_prospect_campaign_version",
      ["team_id", "campaign_id", "version_no"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_campaign_events (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      event_type VARCHAR(40) NOT NULL,
      actor_id VARCHAR(64) NOT NULL,
      request_id VARCHAR(100) NOT NULL,
      from_status VARCHAR(20) DEFAULT '',
      to_status VARCHAR(20) DEFAULT '',
      from_owner_id VARCHAR(64) DEFAULT '',
      to_owner_id VARCHAR(64) DEFAULT '',
      from_version INT NOT NULL DEFAULT 0,
      to_version INT NOT NULL DEFAULT 0,
      revision_no INT NOT NULL,
      reason VARCHAR(500) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      INDEX idx_prospect_campaign_event_time(team_id, campaign_id, created_at),
      CONSTRAINT fk_prospect_campaign_event_campaign
        FOREIGN KEY (team_id, campaign_id)
        REFERENCES prospect_campaigns(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_campaign_event_revision CHECK (revision_no >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_strategies (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      campaign_version INT NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      name VARCHAR(160) NOT NULL,
      status VARCHAR(20) NOT NULL,
      revision_no INT NOT NULL,
      execution_epoch INT NOT NULL DEFAULT 1,
      query_json JSON NOT NULL,
      provider_plan_json JSON NOT NULL,
      query_fingerprint CHAR(64) NOT NULL,
      fingerprint_version VARCHAR(20) NOT NULL,
      created_by VARCHAR(64) NOT NULL,
      approved_by VARCHAR(64) DEFAULT '',
      approved_at DATETIME(3) NULL,
      disabled_by VARCHAR(64) DEFAULT '',
      disabled_at DATETIME(3) NULL,
      disable_reason VARCHAR(500) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_strategy_team_id(team_id, id),
      INDEX idx_prospect_strategy_campaign_status(
        team_id,
        campaign_id,
        campaign_version,
        status
      ),
      INDEX idx_prospect_strategy_owner_status(team_id, owner_id, status),
      INDEX idx_prospect_strategy_fingerprint(
        team_id,
        campaign_id,
        campaign_version,
        query_fingerprint
      ),
      CONSTRAINT fk_prospect_strategy_campaign_version
        FOREIGN KEY (team_id, campaign_id, campaign_version)
        REFERENCES prospect_campaign_versions(team_id, campaign_id, version_no)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_strategy_status
        CHECK (status IN ('draft','approved','disabled')),
      CONSTRAINT chk_prospect_strategy_revision CHECK (revision_no >= 1)
    )`);
  await ensureUniqueIndex(
      pool,
      "prospect_strategies",
      "uk_prospect_strategy_team_id",
      ["team_id", "id"]
    );
  await ensureUniqueIndex(
      pool,
      "prospect_strategies",
      "uk_prospect_strategy_run_ref",
      ["team_id", "campaign_id", "campaign_version", "id"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_strategy_events (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      strategy_id VARCHAR(80) NOT NULL,
      event_type VARCHAR(40) NOT NULL,
      actor_id VARCHAR(64) NOT NULL,
      request_id VARCHAR(100) NOT NULL,
      from_status VARCHAR(20) DEFAULT '',
      to_status VARCHAR(20) NOT NULL,
      from_revision INT NOT NULL,
      to_revision INT NOT NULL,
      reason VARCHAR(500) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      INDEX idx_prospect_strategy_event_time(
        team_id,
        strategy_id,
        created_at
      ),
      CONSTRAINT fk_prospect_strategy_event_strategy
        FOREIGN KEY (team_id, strategy_id)
        REFERENCES prospect_strategies(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_strategy_event_revision
        CHECK (from_revision >= 0 AND to_revision >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_schedules (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      campaign_version INT NOT NULL,
      strategy_id VARCHAR(80) NOT NULL,
      frequency VARCHAR(20) NOT NULL,
      status VARCHAR(20) NOT NULL,
      timezone VARCHAR(100) NOT NULL,
      next_run_at DATETIME(3) NOT NULL,
      last_run_at DATETIME(3) NULL,
      last_run_id VARCHAR(80) DEFAULT '',
      last_planned_at DATETIME(3) NULL,
      last_failure_code VARCHAR(100) DEFAULT '',
      last_failure_reason VARCHAR(500) DEFAULT '',
      recurring_cost_approved BOOLEAN NOT NULL DEFAULT FALSE,
      revision_no INT NOT NULL,
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_schedule_team_id(team_id, id),
      INDEX idx_prospect_schedule_due(team_id, status, next_run_at),
      INDEX idx_prospect_schedule_owner(team_id, owner_id, status),
      INDEX idx_prospect_schedule_strategy(team_id, strategy_id),
      CONSTRAINT fk_prospect_schedule_campaign_version
        FOREIGN KEY (team_id, campaign_id, campaign_version)
        REFERENCES prospect_campaign_versions(team_id, campaign_id, version_no)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_schedule_strategy
        FOREIGN KEY (team_id, campaign_id, campaign_version, strategy_id)
        REFERENCES prospect_strategies(
          team_id, campaign_id, campaign_version, id
        )
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_schedule_frequency
        CHECK (frequency IN ('daily','weekly','monthly')),
      CONSTRAINT chk_prospect_schedule_status
        CHECK (status IN ('active','paused')),
      CONSTRAINT chk_prospect_schedule_revision CHECK (revision_no >= 1)
    )`);
  await ensureUniqueIndex(
      pool,
      "prospect_schedules",
      "uk_prospect_schedule_team_id",
      ["team_id", "id"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_super_search_missions (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      strategy_id VARCHAR(80) NOT NULL,
      mission_status VARCHAR(30) NOT NULL,
      revision_no INT NOT NULL,
      mission_json JSON NOT NULL,
      rounds_json JSON NOT NULL,
      events_json JSON NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_super_search_owner(team_id, owner_id, mission_status),
      INDEX idx_super_search_strategy(team_id, strategy_id, mission_status),
      CONSTRAINT chk_super_search_status CHECK (
        mission_status IN ('queued','running','paused','cancelled','succeeded','partial_success','failed')
      ),
      CONSTRAINT chk_super_search_revision CHECK (revision_no >= 1)
    ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_search_runs (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      campaign_version INT NOT NULL,
      strategy_id VARCHAR(80) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      status VARCHAR(20) NOT NULL,
      revision_no INT NOT NULL,
      operation_code VARCHAR(40) NOT NULL,
      idempotency_key_hash CHAR(64) NOT NULL,
      request_hash CHAR(64) NOT NULL,
      query_fingerprint CHAR(64) NOT NULL,
      execution_snapshot_json JSON NOT NULL,
      execution_snapshot_hash CHAR(64) NOT NULL,
      queue_bridge_version VARCHAR(10) NULL,
      parent_run_id VARCHAR(80) DEFAULT '',
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      paused_at DATETIME(3) NULL,
      cancelled_at DATETIME(3) NULL,
      active_team_id VARCHAR(64)
        GENERATED ALWAYS AS (
          CASE
            WHEN status IN (
              'queued','running','pause_requested','paused','cancel_requested'
            ) THEN team_id
            ELSE NULL
          END
        ) STORED,
      active_owner_id VARCHAR(64)
        GENERATED ALWAYS AS (
          CASE
            WHEN status IN (
              'queued','running','pause_requested','paused','cancel_requested'
            ) THEN owner_id
            ELSE NULL
          END
        ) STORED,
      active_query_fingerprint CHAR(64)
        GENERATED ALWAYS AS (
          CASE
            WHEN status IN (
              'queued','running','pause_requested','paused','cancel_requested'
            ) THEN query_fingerprint
            ELSE NULL
          END
        ) STORED,
      UNIQUE KEY uk_prospect_run_team_id(team_id, id),
      UNIQUE KEY uk_prospect_run_idempotency(
        team_id,
        created_by,
        operation_code,
        idempotency_key_hash
      ),
      UNIQUE KEY uk_prospect_run_active_fingerprint(
        active_team_id,
        active_owner_id,
        active_query_fingerprint
      ),
      INDEX idx_prospect_run_campaign(
        team_id,
        campaign_id,
        campaign_version,
        created_at
      ),
      INDEX idx_prospect_run_strategy(team_id, strategy_id, created_at),
      INDEX idx_prospect_run_owner_status(team_id, owner_id, status, created_at),
      CONSTRAINT fk_prospect_run_campaign_version
        FOREIGN KEY (team_id, campaign_id, campaign_version)
        REFERENCES prospect_campaign_versions(team_id, campaign_id, version_no)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_run_strategy
        FOREIGN KEY (
          team_id,
          campaign_id,
          campaign_version,
          strategy_id
        )
        REFERENCES prospect_strategies(
          team_id,
          campaign_id,
          campaign_version,
          id
        )
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_run_status
        CHECK (status IN (
          'queued','running','pause_requested','paused','cancel_requested',
          'cancelled','succeeded','succeeded_empty','partial_success','failed'
        )),
      CONSTRAINT chk_prospect_run_revision CHECK (revision_no >= 1),
      CONSTRAINT chk_prospect_run_operation
        CHECK (operation_code = 'create_search_run_v1'),
      CONSTRAINT chk_prospect_run_queue_bridge_version
        CHECK (
          queue_bridge_version IS NULL
          OR queue_bridge_version = 'v1'
        )
    )`);
  await ensureColumn(
      pool,
      "prospect_search_runs",
      "queue_bridge_version",
      "VARCHAR(10) NULL"
    );
  await ensureColumn(
      pool,
      "prospect_search_runs",
      "execution_epoch",
      "INT NOT NULL DEFAULT 1"
    );
  await replaceCheckConstraint(
      pool,
      "prospect_search_runs",
      "chk_prospect_run_status",
      `status IN (
        'queued','running','pause_requested','paused','cancel_requested',
        'cancelled','succeeded','succeeded_empty','partial_success','failed'
      )`
    );
  await pool.query(`ALTER TABLE prospect_search_runs
      MODIFY COLUMN active_team_id VARCHAR(64)
        GENERATED ALWAYS AS (
          CASE
            WHEN status IN (
              'queued','running','pause_requested','paused','cancel_requested'
            ) THEN team_id
            ELSE NULL
          END
        ) STORED,
      MODIFY COLUMN active_owner_id VARCHAR(64)
        GENERATED ALWAYS AS (
          CASE
            WHEN status IN (
              'queued','running','pause_requested','paused','cancel_requested'
            ) THEN owner_id
            ELSE NULL
          END
        ) STORED,
      MODIFY COLUMN active_query_fingerprint CHAR(64)
        GENERATED ALWAYS AS (
          CASE
            WHEN status IN (
              'queued','running','pause_requested','paused','cancel_requested'
            ) THEN query_fingerprint
            ELSE NULL
          END
        ) STORED`);
  await ensureCheckConstraint(
      pool,
      "prospect_search_runs",
      "chk_prospect_run_queue_bridge_version",
      "queue_bridge_version IS NULL OR queue_bridge_version = 'v1'"
    );
  await ensureUniqueIndex(
      pool,
      "prospect_search_runs",
      "uk_prospect_run_team_id",
      ["team_id", "id"]
    );
  await ensureUniqueIndex(
      pool,
      "prospect_search_runs",
      "uk_prospect_run_idempotency",
      ["team_id", "created_by", "operation_code", "idempotency_key_hash"]
    );
  await ensureUniqueIndex(
      pool,
      "prospect_search_runs",
      "uk_prospect_run_active_fingerprint",
      ["active_team_id", "active_owner_id", "active_query_fingerprint"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_run_shards (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      position_no INT NOT NULL,
      status VARCHAR(20) NOT NULL,
      page_limit INT NOT NULL,
      result_limit INT NOT NULL,
      budget_limit VARCHAR(64) NULL,
      currency VARCHAR(3) DEFAULT '',
      adapter_version VARCHAR(80) NOT NULL,
      contract_version VARCHAR(80) NOT NULL,
      catalog_version VARCHAR(80) NOT NULL,
      capabilities_json JSON NOT NULL,
      access_mode VARCHAR(30) NOT NULL,
      has_cursor BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_run_shard_provider(
        team_id,
        run_id,
        provider_code
      ),
      INDEX idx_prospect_run_shard_position(team_id, run_id, position_no),
      CONSTRAINT fk_prospect_run_shard_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_run_shard_status
        CHECK (status IN (
          'queued','running','retry_scheduled','pause_requested','paused',
          'cancel_requested','cancelled','succeeded','succeeded_empty',
          'partial_success','failed'
        )),
      CONSTRAINT chk_prospect_run_shard_limits
        CHECK (
          position_no >= 1
          AND page_limit >= 1
          AND result_limit >= 1
        ),
      CONSTRAINT chk_prospect_run_shard_cursor
        CHECK (has_cursor = FALSE)
    )`);
  await replaceCheckConstraint(
      pool,
      "prospect_run_shards",
      "chk_prospect_run_shard_status",
      `status IN (
        'queued','running','retry_scheduled','pause_requested','paused',
        'cancel_requested','cancelled','succeeded','succeeded_empty',
        'partial_success','failed'
      )`
    );
  await ensureUniqueIndex(
      pool,
      "prospect_run_shards",
      "uk_prospect_run_shard_team_run_id",
      ["team_id", "run_id", "id"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_run_events (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      sequence_no INT NOT NULL,
      event_type VARCHAR(20) NOT NULL,
      actor_id VARCHAR(64) NOT NULL,
      request_id VARCHAR(100) NOT NULL,
      from_status VARCHAR(20) DEFAULT '',
      to_status VARCHAR(20) NOT NULL,
      from_revision INT NOT NULL,
      to_revision INT NOT NULL,
      reason VARCHAR(500) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_run_event_sequence(team_id, run_id, sequence_no),
      INDEX idx_prospect_run_event_time(team_id, run_id, created_at, id),
      CONSTRAINT fk_prospect_run_event_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_run_event_type
        CHECK (event_type IN ('created','paused','resumed','cancelled')),
      CONSTRAINT chk_prospect_run_event_revision
        CHECK (
          sequence_no >= 1
          AND from_revision >= 0
          AND to_revision = from_revision + 1
        )
    )`);
  await replaceCheckConstraint(
      pool,
      "prospect_run_events",
      "chk_prospect_run_event_type",
      `event_type IN (
        'created','started','pause_requested','paused','resumed',
        'cancel_requested','cancelled','completed','failed'
      )`
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_run_feed_events (
      offset_no BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      event_key VARCHAR(255) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      event_type VARCHAR(80) NOT NULL,
      stage VARCHAR(80) NOT NULL,
      entity_type VARCHAR(80) NOT NULL,
      entity_id VARCHAR(255) NOT NULL,
      event_status VARCHAR(80) NOT NULL,
      progress SMALLINT NULL,
      metrics_json JSON NOT NULL,
      failure_code VARCHAR(100) NOT NULL DEFAULT '',
      retryable BOOLEAN NOT NULL DEFAULT FALSE,
      message TEXT NOT NULL,
      occurred_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_run_feed_event_key(event_key),
      INDEX idx_prospect_run_feed_cursor(team_id, run_id, offset_no),
      CONSTRAINT fk_prospect_run_feed_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_run_feed_progress
        CHECK (progress IS NULL OR (progress >= 0 AND progress <= 100))
    )`);
}
