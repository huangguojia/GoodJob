// 建表：搜客/执行/agent/市场
import { ensureColumn, ensurePeersTable, ensureUniqueIndex } from "./helpers.js";
import mysql from "mysql2/promise";

export async function ensureSchemaPart4(pool: mysql.Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_provider_request_dispatches (
      id VARCHAR(90) PRIMARY KEY,
      ledger_id VARCHAR(90) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      attempt_id VARCHAR(90) NOT NULL,
      dispatch_no INT NOT NULL,
      operation VARCHAR(50) NOT NULL,
      status VARCHAR(30) NOT NULL,
      idempotency_key CHAR(64) NOT NULL,
      request_hash CHAR(64) NOT NULL,
      replayed BOOLEAN NOT NULL DEFAULT FALSE,
      provider_executed BOOLEAN NOT NULL DEFAULT FALSE,
      external_request_id VARCHAR(200) DEFAULT '',
      response_hash CHAR(64) DEFAULT '',
      error_code VARCHAR(100) DEFAULT '',
      started_at DATETIME(3) NOT NULL,
      confirmed_at DATETIME(3) NULL,
      finished_at DATETIME(3) NULL,
      version_no BIGINT NOT NULL,
      UNIQUE KEY uk_provider_request_dispatch_id(team_id, id),
      UNIQUE KEY uk_provider_request_dispatch_no(
        team_id, ledger_id, dispatch_no
      ),
      CONSTRAINT fk_provider_request_dispatch_ledger
        FOREIGN KEY (team_id, ledger_id)
        REFERENCES prospect_provider_request_ledgers(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_dispatch_attempt
        FOREIGN KEY (team_id, attempt_id)
        REFERENCES prospect_execution_attempts(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_provider_request_dispatch_operation
        CHECK (operation IN (
          'dispatch','query_by_idempotency_key','query_by_external_request_id'
        )),
      CONSTRAINT chk_provider_request_dispatch_status
        CHECK (status IN (
          'started','confirmed','response_received','outcome_unknown','rejected'
        )),
      CONSTRAINT chk_provider_request_dispatch_numbers
        CHECK (dispatch_no >= 1 AND version_no >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_provider_request_attempt_bindings (
      id VARCHAR(90) PRIMARY KEY,
      ledger_id VARCHAR(90) NOT NULL,
      attempt_id VARCHAR(90) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      binding_no INT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_provider_request_binding_ledger_attempt(
        team_id, ledger_id, attempt_id
      ),
      UNIQUE KEY uk_provider_request_binding_no(
        team_id, ledger_id, binding_no
      ),
      CONSTRAINT fk_provider_request_binding_ledger
        FOREIGN KEY (team_id, ledger_id)
        REFERENCES prospect_provider_request_ledgers(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_binding_attempt
        FOREIGN KEY (team_id, attempt_id)
        REFERENCES prospect_execution_attempts(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_provider_request_binding_no
        CHECK (binding_no >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_provider_request_events (
      id VARCHAR(90) PRIMARY KEY,
      ledger_id VARCHAR(90) NOT NULL,
      dispatch_id VARCHAR(90) NULL,
      attempt_id VARCHAR(90) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      sequence_no INT NOT NULL,
      event_type VARCHAR(30) NOT NULL,
      from_status VARCHAR(30) DEFAULT '',
      to_status VARCHAR(30) NOT NULL,
      detail_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_provider_request_event_sequence(
        team_id, ledger_id, sequence_no
      ),
      CONSTRAINT fk_provider_request_event_ledger
        FOREIGN KEY (team_id, ledger_id)
        REFERENCES prospect_provider_request_ledgers(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_event_dispatch
        FOREIGN KEY (team_id, dispatch_id)
        REFERENCES prospect_provider_request_dispatches(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_event_attempt
        FOREIGN KEY (team_id, attempt_id)
        REFERENCES prospect_execution_attempts(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_provider_request_event_status
        CHECK (
          event_type IN (
            'prepared','dispatch_started','dispatch_confirmed',
            'response_received','outcome_unknown','settled','cancelled_late'
          )
          AND to_status = event_type
          AND sequence_no >= 1
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_provider_request_accounting_evidence (
      id VARCHAR(90) PRIMARY KEY,
      ledger_id VARCHAR(90) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      sequence_no INT NOT NULL,
      provenance VARCHAR(30) NOT NULL,
      usage_json JSON NULL,
      cost_amount DECIMAL(18,6) NULL,
      currency VARCHAR(3) DEFAULT '',
      evidence_ref VARCHAR(500) DEFAULT '',
      evidence_hash CHAR(64) NOT NULL,
      estimation_method_version VARCHAR(100) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_provider_request_accounting_sequence(
        team_id, ledger_id, sequence_no
      ),
      CONSTRAINT fk_provider_request_accounting_ledger
        FOREIGN KEY (team_id, ledger_id)
        REFERENCES prospect_provider_request_ledgers(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_provider_request_accounting_provenance
        CHECK (provenance IN (
          'unknown','estimated','provider_reported',
          'portal_export','invoice_confirmed'
        )),
      CONSTRAINT chk_provider_request_accounting_values
        CHECK (
          sequence_no >= 1
          AND (cost_amount IS NULL OR cost_amount >= 0)
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_execution_pages (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      attempt_id VARCHAR(90) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      checkpoint_no INT NOT NULL,
      page_sequence INT NOT NULL,
      payload_hash CHAR(64) NOT NULL,
      accepted_count INT NOT NULL,
      raw_count INT NOT NULL,
      invalid_count INT NOT NULL,
      duplicate_count INT NOT NULL,
      partial BOOLEAN NOT NULL DEFAULT FALSE,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_execution_page_sequence(
        team_id, run_id, shard_id, page_sequence
      ),
      UNIQUE KEY uk_prospect_execution_page_id(team_id, id),
      CONSTRAINT fk_prospect_execution_page_attempt
        FOREIGN KEY (team_id, attempt_id)
        REFERENCES prospect_execution_attempts(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_execution_page_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_execution_page_counts
        CHECK (
          checkpoint_no >= 1
          AND page_sequence >= 1
          AND accepted_count >= 0
          AND raw_count >= 0
          AND invalid_count >= 0
          AND duplicate_count >= 0
        )
    )`);
  await ensureUniqueIndex(
      pool,
      "prospect_execution_pages",
      "uk_prospect_execution_page_id",
      ["team_id", "id"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_strategy_source_positions (
      id VARCHAR(90) PRIMARY KEY,
      identity_hash CHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      campaign_version INT NOT NULL,
      strategy_id VARCHAR(80) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      query_fingerprint CHAR(64) NOT NULL,
      connection_id VARCHAR(100) NOT NULL,
      endpoint_code VARCHAR(100) NOT NULL,
      adapter_version VARCHAR(100) NOT NULL,
      contract_version VARCHAR(100) NOT NULL,
      catalog_version VARCHAR(100) NOT NULL,
      time_window_mode VARCHAR(10) NOT NULL,
      time_window_from VARCHAR(10) NOT NULL DEFAULT '',
      time_window_to VARCHAR(10) NOT NULL DEFAULT '',
      status VARCHAR(20) NOT NULL,
      encrypted_cursor MEDIUMTEXT NOT NULL,
      cursor_hash CHAR(64) NOT NULL DEFAULT '',
      source_run_id VARCHAR(80) NOT NULL,
      source_shard_id VARCHAR(90) NOT NULL,
      source_page_id VARCHAR(90) NOT NULL,
      source_checkpoint_no INT NOT NULL,
      source_page_sequence INT NOT NULL,
      version_no BIGINT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_strategy_source_position_scope(
        team_id, owner_id, identity_hash
      ),
      UNIQUE KEY uk_prospect_strategy_source_position_id(team_id, id),
      INDEX idx_prospect_strategy_source_position_strategy(
        team_id, owner_id, campaign_id, strategy_id, provider_code
      ),
      CONSTRAINT fk_prospect_strategy_source_position_run
        FOREIGN KEY (team_id, source_run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_strategy_source_position_shard
        FOREIGN KEY (team_id, source_run_id, source_shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_strategy_source_position_page
        FOREIGN KEY (team_id, source_page_id)
        REFERENCES prospect_execution_pages(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_strategy_source_position_status
        CHECK (status IN ('continuable','exhausted')),
      CONSTRAINT chk_prospect_strategy_source_position_cursor
        CHECK (
          (status = 'continuable'
            AND encrypted_cursor <> ''
            AND cursor_hash <> '')
          OR
          (status = 'exhausted'
            AND encrypted_cursor = ''
            AND cursor_hash = '')
        ),
      CONSTRAINT chk_prospect_strategy_source_position_values
        CHECK (
          campaign_version >= 1
          AND source_checkpoint_no >= 1
          AND source_page_sequence >= 1
          AND version_no >= 1
          AND time_window_mode IN ('all','fixed')
        )
    )`);
  await ensureUniqueIndex(
      pool,
      "prospect_strategy_source_positions",
      "uk_prospect_strategy_source_position_scope",
      ["team_id", "owner_id", "identity_hash"]
    );
  await ensureUniqueIndex(
      pool,
      "prospect_strategy_source_positions",
      "uk_prospect_strategy_source_position_id",
      ["team_id", "id"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_source_raw_records (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      connection_id VARCHAR(100) NOT NULL,
      endpoint_code VARCHAR(100) NOT NULL,
      source_identity_hash CHAR(64) NOT NULL,
      artifact_hash CHAR(64) NOT NULL,
      envelope_version VARCHAR(40) NOT NULL,
      encrypted_envelope MEDIUMTEXT NOT NULL,
      envelope_hash CHAR(64) NOT NULL,
      first_observed_at DATETIME(3) NOT NULL,
      record_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_ps_raw_record_team_id(team_id, id),
      UNIQUE KEY uk_ps_raw_record_team_owner_id(team_id, owner_id, id),
      UNIQUE KEY uk_ps_raw_record_version(
        team_id, owner_id, provider_code, connection_id, endpoint_code,
        source_identity_hash, artifact_hash
      ),
      CONSTRAINT chk_ps_raw_record_envelope_version
        CHECK (envelope_version = 'provider-raw-v1')
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_source_raw_batches (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      attempt_id VARCHAR(90) NOT NULL,
      ledger_id VARCHAR(90) NOT NULL,
      page_id VARCHAR(90) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      connection_id VARCHAR(100) NOT NULL,
      endpoint_code VARCHAR(100) NOT NULL,
      adapter_version VARCHAR(100) NOT NULL,
      response_schema_version VARCHAR(100) NOT NULL,
      response_hash CHAR(64) NOT NULL,
      settlement_hash CHAR(64) NOT NULL,
      raw_artifact_hash CHAR(64) NOT NULL,
      record_count INT NOT NULL,
      license_policy VARCHAR(200) NOT NULL,
      retention_policy VARCHAR(200) NOT NULL,
      retention_days INT NOT NULL,
      retention_until DATETIME(3) NOT NULL,
      batch_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_ps_raw_batch_team_id(team_id, id),
      UNIQUE KEY uk_ps_raw_batch_team_owner_id(team_id, owner_id, id),
      UNIQUE KEY uk_ps_raw_batch_ledger(team_id, ledger_id),
      UNIQUE KEY uk_ps_raw_batch_page(team_id, page_id),
      CONSTRAINT fk_ps_raw_batch_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_ps_raw_batch_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_ps_raw_batch_job
        FOREIGN KEY (team_id, owner_id, job_id)
        REFERENCES agent_jobs(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_ps_raw_batch_attempt
        FOREIGN KEY (team_id, attempt_id)
        REFERENCES prospect_execution_attempts(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_ps_raw_batch_ledger
        FOREIGN KEY (team_id, ledger_id)
        REFERENCES prospect_provider_request_ledgers(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_ps_raw_batch_page
        FOREIGN KEY (team_id, page_id)
        REFERENCES prospect_execution_pages(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_ps_raw_batch_schema
        CHECK (
          response_schema_version = 'fake-provider-source-records-v1'
        ),
      CONSTRAINT chk_ps_raw_batch_retention
        CHECK (
          record_count >= 0
          AND retention_days BETWEEN 1 AND 3650
          AND retention_until >= created_at
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_source_raw_hits (
      id VARCHAR(90) PRIMARY KEY,
      batch_id VARCHAR(90) NOT NULL,
      record_id VARCHAR(90) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      attempt_id VARCHAR(90) NOT NULL,
      ledger_id VARCHAR(90) NOT NULL,
      page_id VARCHAR(90) NOT NULL,
      ordinal INT NOT NULL,
      fetched_at DATETIME(3) NOT NULL,
      hit_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_ps_raw_hit_team_id(team_id, id),
      UNIQUE KEY uk_ps_raw_hit_team_owner_id(team_id, owner_id, id),
      UNIQUE KEY uk_ps_raw_hit_ordinal(team_id, batch_id, ordinal),
      INDEX idx_ps_raw_hit_record(team_id, owner_id, record_id),
      CONSTRAINT fk_ps_raw_hit_batch
        FOREIGN KEY (team_id, owner_id, batch_id)
        REFERENCES prospect_source_raw_batches(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_ps_raw_hit_record
        FOREIGN KEY (team_id, owner_id, record_id)
        REFERENCES prospect_source_raw_records(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_ps_raw_hit_ordinal CHECK (ordinal >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_candidate_processing (
      hit_id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      ledger_id VARCHAR(90) NOT NULL,
      processing_status VARCHAR(20) NOT NULL,
      failure_code VARCHAR(100) NOT NULL DEFAULT '',
      candidate_id VARCHAR(90) DEFAULT NULL,
      source_record_id VARCHAR(255) NOT NULL DEFAULT '',
      source_company VARCHAR(200) NOT NULL DEFAULT '',
      source_country VARCHAR(120) NOT NULL DEFAULT '',
      source_domain VARCHAR(255) NOT NULL DEFAULT '',
      processed_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_pcp_team_owner_hit(team_id, owner_id, hit_id),
      INDEX idx_pcp_scope_status(
        team_id, owner_id, processing_status, processed_at
      ),
      CONSTRAINT fk_pcp_raw_hit
        FOREIGN KEY (team_id, owner_id, hit_id)
        REFERENCES prospect_source_raw_hits(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_pcp_status
        CHECK (processing_status IN ('completed', 'rejected'))
    )`);
  await ensureColumn(pool, "prospect_candidate_processing", "source_record_id", "VARCHAR(255) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "prospect_candidate_processing", "source_company", "VARCHAR(200) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "prospect_candidate_processing", "source_country", "VARCHAR(120) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "prospect_candidate_processing", "source_domain", "VARCHAR(255) NOT NULL DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_execution_events (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) DEFAULT '',
      job_id VARCHAR(80) DEFAULT '',
      event_type VARCHAR(40) NOT NULL,
      kernel_epoch BIGINT NOT NULL,
      run_epoch BIGINT NOT NULL,
      fence_token BIGINT NOT NULL,
      detail_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      INDEX idx_prospect_execution_event_run(
        team_id, run_id, created_at, id
      ),
      CONSTRAINT fk_prospect_execution_event_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_execution_event_numbers
        CHECK (
          kernel_epoch >= 1
          AND run_epoch >= 1
          AND fence_token >= 0
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_execution_throttles (
      id CHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      connection_id VARCHAR(100) NOT NULL,
      available_at DATETIME(3) NOT NULL,
      version_no BIGINT NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_execution_throttle_scope(
        team_id, provider_code, connection_id
      ),
      CONSTRAINT chk_prospect_execution_throttle_version
        CHECK (version_no >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS import_export_jobs (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(200) NOT NULL,
      type VARCHAR(20) NOT NULL,
      rows_count INT DEFAULT 0,
      status VARCHAR(40),
      operator_id VARCHAR(64),
      created_at VARCHAR(100)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_documents (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) DEFAULT '',
      deal_id VARCHAR(64) DEFAULT '',
      revision INT DEFAULT 1,
      doc_type VARCHAR(10) NOT NULL,
      title VARCHAR(255) NOT NULL,
      doc_number VARCHAR(80) NOT NULL,
      issue_date VARCHAR(40),
      buyer VARCHAR(200),
      buyer_address TEXT,
      buyer_contact VARCHAR(200),
      seller VARCHAR(200),
      brand_mark_text VARCHAR(32) DEFAULT '',
      seller_address TEXT,
      seller_contact VARCHAR(200) DEFAULT '',
      seller_phone VARCHAR(120) DEFAULT '',
      seller_email VARCHAR(180) DEFAULT '',
      seller_website VARCHAR(500) DEFAULT '',
      seller_tax_no VARCHAR(160) DEFAULT '',
      currency VARCHAR(12),
      incoterm VARCHAR(80),
      payment_term VARCHAR(255),
      shipping_method VARCHAR(120),
      port_loading VARCHAR(120),
      port_discharge VARCHAR(120),
      validity_date VARCHAR(40),
      bank_info TEXT,
      notes TEXT,
      template_style VARCHAR(40),
      status VARCHAR(40),
      approval_note TEXT,
      approved_at VARCHAR(100),
      approved_by VARCHAR(64),
      audits_json JSON,
      send_records_json JSON,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      items_json JSON,
      letterhead_id VARCHAR(64) DEFAULT '',
      stamp_id VARCHAR(64) DEFAULT '',
      signature_id VARCHAR(64) DEFAULT '',
      include_product_images BOOLEAN NOT NULL DEFAULT FALSE,
      letterhead_snapshot_json JSON,
      stamp_snapshot_json JSON,
      signature_snapshot_json JSON,
      derived_from_document_id VARCHAR(64) DEFAULT '',
      derived_from_type VARCHAR(20) DEFAULT '',
      import_analysis_id VARCHAR(64) DEFAULT '',
      import_source_file_name VARCHAR(255) DEFAULT '',
      import_source_sha256 CHAR(64) DEFAULT '',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_trade_documents_owner(owner_id),
      INDEX idx_trade_documents_team(team_id)
    )`);
  await ensureColumn(pool, "trade_documents", "customer_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "deal_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "order_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "revision", "INT DEFAULT 1");
  await ensureColumn(pool, "trade_documents", "approval_note", "TEXT");
  await ensureColumn(pool, "trade_documents", "approved_at", "VARCHAR(100)");
  await ensureColumn(pool, "trade_documents", "approved_by", "VARCHAR(64)");
  await ensureColumn(pool, "trade_documents", "audits_json", "JSON");
  await ensureColumn(pool, "trade_documents", "send_records_json", "JSON");
  await ensureColumn(pool, "trade_documents", "language", "VARCHAR(8) DEFAULT 'EN'");
  await ensureColumn(pool, "trade_documents", "derived_from_document_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "derived_from_type", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "letterhead_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "stamp_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "signature_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "seller_contact", "VARCHAR(200) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "seller_phone", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "seller_email", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "seller_website", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "seller_tax_no", "VARCHAR(160) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "brand_mark_text", "VARCHAR(32) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "include_product_images", "BOOLEAN NOT NULL DEFAULT FALSE");
  await ensureColumn(pool, "trade_documents", "letterhead_snapshot_json", "JSON");
  await ensureColumn(pool, "trade_documents", "stamp_snapshot_json", "JSON");
  await ensureColumn(pool, "trade_documents", "signature_snapshot_json", "JSON");
  await ensureColumn(pool, "trade_documents", "template_data_json", "JSON");
  await ensureColumn(pool, "trade_documents", "import_analysis_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "import_source_file_name", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "trade_documents", "import_source_sha256", "CHAR(64) DEFAULT ''");
  await pool.query("ALTER TABLE trade_documents MODIFY COLUMN doc_type VARCHAR(20) NOT NULL").catch(() => {});
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_document_import_analyses (
      id VARCHAR(64) PRIMARY KEY,
      source_file_name VARCHAR(255) NOT NULL,
      source_mime VARCHAR(120) NOT NULL,
      source_storage_key VARCHAR(255) NOT NULL,
      source_sha256 CHAR(64) NOT NULL,
      source_size BIGINT UNSIGNED NOT NULL,
      analysis_status VARCHAR(30) NOT NULL,
      detected_type VARCHAR(20) NOT NULL,
      confidence DECIMAL(6,5) NOT NULL DEFAULT 0,
      extracted_document_json JSON NOT NULL,
      field_evidence_json JSON,
      warnings_json JSON,
      source_preview_json JSON,
      calculated_total DECIMAL(18,4) NOT NULL DEFAULT 0,
      declared_total DECIMAL(18,4) NULL,
      total_difference DECIMAL(18,4) NULL,
      created_document_id VARCHAR(64) DEFAULT '',
      confirmed_by VARCHAR(64) DEFAULT '',
      confirmed_at DATETIME(3) NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_trade_document_import_team_hash(team_id, source_sha256),
      KEY idx_trade_document_import_owner(owner_id, created_at),
      KEY idx_trade_document_import_team(team_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await ensureColumn(pool, "trade_document_import_analyses", "recognition_source", "VARCHAR(20) NOT NULL DEFAULT 'import'");
  await ensureColumn(pool, "trade_document_import_analyses", "recognition_template_snapshot_json", "JSON");
  await pool.query("UPDATE trade_document_import_analyses SET recognition_source = 'ocr' WHERE source_mime LIKE 'image/%' AND recognition_source <> 'ocr'");
  await pool.query(`CREATE TABLE IF NOT EXISTS trade_document_recognition_templates (
      id VARCHAR(64) PRIMARY KEY,
      family_id VARCHAR(64) NOT NULL,
      version_no INT UNSIGNED NOT NULL,
      template_name VARCHAR(120) NOT NULL,
      document_type VARCHAR(20) NOT NULL,
      source_kind VARCHAR(20) NOT NULL,
      template_status VARCHAR(20) NOT NULL DEFAULT 'active',
      fingerprint_json JSON NOT NULL,
      field_rules_json JSON NOT NULL,
      item_column_rules_json JSON NOT NULL,
      sample_analysis_id VARCHAR(64) NOT NULL,
      created_by VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      archived_at DATETIME(3) NULL,
      UNIQUE KEY uk_trade_document_recognition_family_version(team_id, family_id, version_no),
      KEY idx_trade_document_recognition_active(team_id, template_status, source_kind, document_type),
      KEY idx_trade_document_recognition_family(team_id, family_id, version_no)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wecom_messages (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64),
      summary TEXT,
      owner_id VARCHAR(64),
      team_id VARCHAR(64),
      status VARCHAR(40),
  	    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  	  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wecom_command_endpoints (
      id VARCHAR(64) PRIMARY KEY,
      connection_id VARCHAR(64) NOT NULL,
      callback_public_id VARCHAR(100) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      corp_id VARCHAR(100) NOT NULL,
      callback_token_encrypted LONGTEXT NOT NULL,
      encoding_aes_key_encrypted LONGTEXT NOT NULL,
      endpoint_status VARCHAR(20) NOT NULL DEFAULT 'active',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_wecom_command_endpoint_public(callback_public_id),
      UNIQUE KEY uk_wecom_command_endpoint_connection(connection_id),
      KEY idx_wecom_command_endpoint_team(team_id, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wecom_member_bindings (
      id VARCHAR(64) PRIMARY KEY,
      connection_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      wecom_user_id VARCHAR(128) NOT NULL,
      crm_user_id VARCHAR(64) NOT NULL,
      binding_status VARCHAR(20) NOT NULL DEFAULT 'active',
      verified_at DATETIME(3) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_wecom_member_binding_user(connection_id, wecom_user_id),
      UNIQUE KEY uk_wecom_member_binding_crm(connection_id, crm_user_id),
      KEY idx_wecom_member_binding_team(team_id, updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS wecom_command_receipts (
      id VARCHAR(64) PRIMARY KEY,
      endpoint_id VARCHAR(64) NOT NULL,
      connection_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      message_key VARCHAR(255) NOT NULL,
      wecom_user_id VARCHAR(128) NOT NULL,
      response_hash CHAR(64) NOT NULL DEFAULT '',
      received_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_wecom_command_receipt(endpoint_id, message_key),
      KEY idx_wecom_command_receipt_team(team_id, received_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await pool.query(`CREATE TABLE IF NOT EXISTS problems (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      category VARCHAR(80),
      severity VARCHAR(20),
      status VARCHAR(30),
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      related_customer VARCHAR(200),
      root_cause TEXT,
      solution TEXT,
      next_action VARCHAR(255),
      due_at VARCHAR(100),
      resolved_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_problems_owner(owner_id),
      INDEX idx_problems_team(team_id)
    )`);
  await ensureColumn(pool, "problems", "resolved_at", "DATETIME NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS memos (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(200) NOT NULL,
      content TEXT,
      category VARCHAR(80),
      tags VARCHAR(255),
      customer_id VARCHAR(64) DEFAULT '',
      deal_id VARCHAR(64) DEFAULT '',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      pinned BOOLEAN DEFAULT FALSE,
      archived BOOLEAN DEFAULT FALSE,
      deleted_at DATETIME NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_memos_owner(owner_id),
      INDEX idx_memos_team(team_id)
    )`);
  await ensureColumn(pool, "memos", "customer_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "memos", "deal_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "memos", "deleted_at", "DATETIME NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS competitors (
      id VARCHAR(64) PRIMARY KEY,
      company VARCHAR(200) NOT NULL,
      country VARCHAR(80),
      segment VARCHAR(100),
      threat_level VARCHAR(20),
      website VARCHAR(255),
      strengths TEXT,
      weaknesses TEXT,
      competing_products TEXT,
      our_strategy TEXT,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_competitors_owner(owner_id),
      INDEX idx_competitors_team(team_id)
    )`);
  await ensureColumn(pool, "competitors", "market_positioning", "VARCHAR(40) DEFAULT '中端'");
  await ensureColumn(pool, "competitors", "price_range", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "competitors", "reference_price", "DECIMAL(14,2) DEFAULT 0");
  await ensureColumn(pool, "competitors", "previous_price", "DECIMAL(14,2) DEFAULT 0");
  await ensureColumn(pool, "competitors", "price_updated_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "competitors", "latest_model", "VARCHAR(160) DEFAULT ''");
  await ensureColumn(pool, "competitors", "latest_model_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "competitors", "brand_strength", "TEXT");
  await ensureColumn(pool, "competitors", "product_strength", "TEXT");
  await ensureColumn(pool, "competitors", "customer_pain_points", "TEXT");
  await ensureColumn(pool, "competitors", "our_opportunity", "TEXT");
  await ensurePeersTable(pool);
  await pool.query(`CREATE TABLE IF NOT EXISTS case_studies (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      customer VARCHAR(200),
      country VARCHAR(80),
      product VARCHAR(160),
      industry VARCHAR(120),
      result_text VARCHAR(255),
      story TEXT,
      reusable_points TEXT,
      status VARCHAR(30),
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_case_studies_owner(owner_id),
      INDEX idx_case_studies_team(team_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS commission_products (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(200) NOT NULL,
      category VARCHAR(100) DEFAULT '',
      model VARCHAR(120) DEFAULT '',
      currency VARCHAR(12) DEFAULT 'USD',
      default_price DECIMAL(14,2) DEFAULT 0,
      cost_price DECIMAL(14,2) DEFAULT 0,
      status VARCHAR(20) DEFAULT 'active',
      remark TEXT,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at DATETIME NULL,
      INDEX idx_commission_products_status(status)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS commission_rules (
      id VARCHAR(64) PRIMARY KEY,
      product_id VARCHAR(64) NOT NULL,
      rule_type VARCHAR(30) NOT NULL,
      rate DECIMAL(8,4) DEFAULT 0,
      fixed_amount DECIMAL(14,2) DEFAULT 0,
      tier_json TEXT,
      gross_profit_rate DECIMAL(8,4) DEFAULT 0,
      effective_from VARCHAR(20) DEFAULT '',
      effective_to VARCHAR(20) DEFAULT '',
      enabled BOOLEAN DEFAULT TRUE,
      remark TEXT,
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME NULL,
      INDEX idx_commission_rules_product(product_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS monthly_sales_records (
      id VARCHAR(64) PRIMARY KEY,
      month_value VARCHAR(20) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      customer_id VARCHAR(64) DEFAULT '',
      customer_name VARCHAR(200) DEFAULT '',
      deal_id VARCHAR(64) DEFAULT '',
      product_id VARCHAR(64) DEFAULT '',
      product_name VARCHAR(200) DEFAULT '',
      quantity DECIMAL(14,2) DEFAULT 0,
      unit_price DECIMAL(14,2) DEFAULT 0,
      sales_amount DECIMAL(14,2) DEFAULT 0,
      currency VARCHAR(12) DEFAULT 'USD',
      exchange_rate DECIMAL(14,4) DEFAULT 1,
      exchange_rate_date VARCHAR(20) DEFAULT '',
      exchange_rate_source VARCHAR(20) DEFAULT 'pending',
      settlement_currency VARCHAR(12) DEFAULT 'CNY',
      settlement_amount DECIMAL(14,2) DEFAULT 0,
      basis_type VARCHAR(30) DEFAULT 'deal_amount',
      basis_date VARCHAR(20) DEFAULT '',
      deal_archived_at VARCHAR(80) DEFAULT '',
      source_type VARCHAR(20) DEFAULT 'manual',
      status VARCHAR(30) DEFAULT 'draft',
      edited BOOLEAN DEFAULT FALSE,
      edit_note TEXT,
      last_edited_by VARCHAR(64) DEFAULT '',
      last_edited_at DATETIME NULL,
      created_at DATETIME NULL,
      updated_at DATETIME NULL,
      INDEX idx_monthly_sales_scope(month_value, owner_id),
      INDEX idx_monthly_sales_team(month_value, team_id),
      INDEX idx_monthly_sales_deal(deal_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sales_record_audits (
      id VARCHAR(64) PRIMARY KEY,
      record_id VARCHAR(64) NOT NULL,
      field_name VARCHAR(80) NOT NULL,
      old_value TEXT,
      new_value TEXT,
      reason TEXT,
      operator_id VARCHAR(64) NOT NULL,
      operator_name VARCHAR(120) DEFAULT '',
      created_at DATETIME NULL,
      INDEX idx_sales_record_audits_record(record_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS commission_calculations (
      id VARCHAR(64) PRIMARY KEY,
      month_value VARCHAR(20) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      sales_amount DECIMAL(14,2) DEFAULT 0,
      auto_commission DECIMAL(14,2) DEFAULT 0,
      manual_adjustment DECIMAL(14,2) DEFAULT 0,
      final_commission DECIMAL(14,2) DEFAULT 0,
      status VARCHAR(30) DEFAULT 'pending',
      version_no INT DEFAULT 1,
      is_current BOOLEAN DEFAULT TRUE,
      calculated_at DATETIME NULL,
      reviewed_by VARCHAR(64) DEFAULT '',
      reviewed_at DATETIME NULL,
      locked_by VARCHAR(64) DEFAULT '',
      locked_at DATETIME NULL,
      unlock_reason TEXT,
      INDEX idx_commission_calculations_scope(month_value, owner_id),
      INDEX idx_commission_calculations_team(month_value, team_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS commission_items (
      id VARCHAR(64) PRIMARY KEY,
      calculation_id VARCHAR(64) NOT NULL,
      record_id VARCHAR(64) DEFAULT '',
      product_id VARCHAR(64) DEFAULT '',
      item_type VARCHAR(30) DEFAULT 'auto',
      source_type VARCHAR(20) DEFAULT 'auto',
      rule_snapshot_json TEXT,
      sales_amount DECIMAL(14,2) DEFAULT 0,
      auto_amount DECIMAL(14,2) DEFAULT 0,
      manual_amount DECIMAL(14,2) DEFAULT 0,
      final_amount DECIMAL(14,2) DEFAULT 0,
      remark TEXT,
      created_by VARCHAR(64) DEFAULT '',
      created_at DATETIME NULL,
      INDEX idx_commission_items_calc(calculation_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS commission_exports (
      id VARCHAR(64) PRIMARY KEY,
      month_value VARCHAR(20) NOT NULL,
      scope_type VARCHAR(20) DEFAULT 'self',
      scope_owner_id VARCHAR(64) DEFAULT '',
      file_type VARCHAR(20) DEFAULT 'xlsx',
      rows_count INT DEFAULT 0,
      exported_by VARCHAR(64) NOT NULL,
      created_at DATETIME NULL,
      INDEX idx_commission_exports_month(month_value)
    )`);
  await ensureColumn(pool, "monthly_sales_records", "exchange_rate_date", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "monthly_sales_records", "exchange_rate_source", "VARCHAR(20) DEFAULT 'pending'");
  await ensureColumn(pool, "monthly_sales_records", "settlement_currency", "VARCHAR(12) DEFAULT 'CNY'");
  await ensureColumn(pool, "monthly_sales_records", "basis_type", "VARCHAR(30) DEFAULT 'deal_amount'");
  await ensureColumn(pool, "monthly_sales_records", "basis_date", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "commission_calculations", "version_no", "INT DEFAULT 1");
  await ensureColumn(pool, "commission_calculations", "is_current", "BOOLEAN DEFAULT TRUE");
  await pool.query(`CREATE TABLE IF NOT EXISTS whatsapp_bindings (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL UNIQUE,
      phone_number VARCHAR(20) NOT NULL,
      wa_profile_name VARCHAR(100) DEFAULT '',
      last_message_at DATETIME NULL,
      unread_count INT DEFAULT 0,
      created_at DATETIME NULL,
      binding_mode VARCHAR(20) DEFAULT 'manual',
      user_id VARCHAR(64) DEFAULT '',
      session_data TEXT,
      twilio_phone_number VARCHAR(20) DEFAULT '',
      connection_status VARCHAR(20) DEFAULT 'disconnected',
      last_connected_at DATETIME NULL,
      INDEX idx_whatsapp_bindings_customer(customer_id),
      INDEX idx_whatsapp_bindings_user(user_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL,
      direction VARCHAR(20) NOT NULL,
      content TEXT,
      content_translated TEXT,
      media_url VARCHAR(500) DEFAULT '',
      status VARCHAR(20) DEFAULT '',
      wa_message_id VARCHAR(128) DEFAULT '',
      created_at DATETIME NULL,
      INDEX idx_whatsapp_messages_customer(customer_id),
      INDEX idx_whatsapp_messages_created(created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS daily_reports (
      id VARCHAR(64) PRIMARY KEY,
      report_date VARCHAR(10) NOT NULL,
      completed_work TEXT,
      customer_progress TEXT,
      results_text TEXT,
      risks_text TEXT,
      next_plan TEXT,
      support_needed TEXT,
      report_status VARCHAR(20) DEFAULT 'submitted',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      submitted_at DATETIME NULL,
      created_at DATETIME NULL,
      updated_at DATETIME NULL,
      UNIQUE KEY uk_daily_reports_owner_date(owner_id, report_date),
      INDEX idx_daily_reports_team_date(team_id, report_date),
      INDEX idx_daily_reports_owner(owner_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS daily_report_comments (
      id VARCHAR(64) PRIMARY KEY,
      report_id VARCHAR(64) NOT NULL,
      parent_id VARCHAR(64) DEFAULT '',
      content TEXT,
      author_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      created_at DATETIME NULL,
      updated_at DATETIME NULL,
      INDEX idx_daily_report_comments_report(report_id, created_at),
      INDEX idx_daily_report_comments_team(team_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS internal_messages (
      id VARCHAR(64) PRIMARY KEY,
      thread_id VARCHAR(64) NOT NULL,
      sender_id VARCHAR(64) NOT NULL,
      recipient_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      message_type VARCHAR(20) DEFAULT 'manual',
      subject VARCHAR(180) DEFAULT '',
      content TEXT,
      related_type VARCHAR(30) DEFAULT '',
      related_id VARCHAR(64) DEFAULT '',
      idempotency_key VARCHAR(256) NULL,
      read_at DATETIME NULL,
      created_at DATETIME NULL,
      updated_at DATETIME NULL,
      INDEX idx_internal_messages_recipient(recipient_id, created_at),
      INDEX idx_internal_messages_thread(thread_id, created_at),
      INDEX idx_internal_messages_team(team_id)
    )`);
  await ensureColumn(pool, "internal_messages", "idempotency_key", "VARCHAR(256) NULL");
  await ensureUniqueIndex(pool, "internal_messages", "uk_internal_messages_idempotency", ["recipient_id", "idempotency_key"]);
}
