// 建表：用户/团队/权限/日志等核心表
import { ensureColumn, ensureIndex, ensurePeersTable, ensureUniqueIndex, widenColumn } from "./helpers.js";
import mysql from "mysql2/promise";

export async function ensureSchemaPart1(pool: mysql.Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(64) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      email VARCHAR(180) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      role VARCHAR(20) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      avatar VARCHAR(8),
      status VARCHAR(20) NOT NULL DEFAULT 'active',
      auth_version INT NOT NULL DEFAULT 1,
      outbound_email VARCHAR(180) DEFAULT '',
      email_sender_name VARCHAR(120) DEFAULT '',
      email_signature TEXT,
      smtp_host VARCHAR(180) DEFAULT '',
      smtp_port INT DEFAULT 465,
      smtp_secure BOOLEAN DEFAULT TRUE,
      smtp_user VARCHAR(180) DEFAULT '',
      smtp_password TEXT,
      last_development_email_at DATETIME NULL,
      last_development_email_to VARCHAR(180) DEFAULT '',
      last_development_email_subject VARCHAR(255) DEFAULT '',
      report_note TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await pool.query("ALTER TABLE users MODIFY role VARCHAR(20) NOT NULL");
  await pool.query("ALTER TABLE users MODIFY status VARCHAR(20) NOT NULL DEFAULT 'active'");
  await ensureColumn(pool, "users", "outbound_email", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "email_sender_name", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "users", "email_signature", "TEXT");
  await ensureColumn(pool, "users", "smtp_host", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "smtp_port", "INT DEFAULT 465");
  await ensureColumn(pool, "users", "smtp_secure", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "users", "smtp_user", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "smtp_password", "TEXT");
  await ensureColumn(pool, "users", "last_development_email_at", "DATETIME NULL");
  await ensureColumn(pool, "users", "last_development_email_to", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "last_development_email_subject", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "users", "report_note", "TEXT");
  await ensureColumn(pool, "users", "auth_version", "INT NOT NULL DEFAULT 1");
  await ensureColumn(pool, "users", "imap_host", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "imap_port", "INT DEFAULT 993");
  await ensureColumn(pool, "users", "imap_secure", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "users", "imap_user", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "imap_password", "TEXT");
  await ensureColumn(pool, "users", "last_inbound_uid", "BIGINT UNSIGNED DEFAULT 0");
  await ensureColumn(pool, "users", "inbound_uid_validity", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "users", "theme", "VARCHAR(80) DEFAULT ''");
  await ensureColumn(pool, "users", "inbound_sync_enabled", "BOOLEAN DEFAULT FALSE");
  await ensureColumn(pool, "users", "last_inbound_sync_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "users", "last_inbound_sync_status", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "users", "last_inbound_sync_error", "TEXT");
  await ensureColumn(pool, "users", "expires_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "users", "dkim_domain", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "users", "dkim_selector", "VARCHAR(63) DEFAULT ''");
  await ensureColumn(pool, "users", "dkim_private_key", "TEXT");
  await pool.query(`CREATE TABLE IF NOT EXISTS company_profiles (
      team_id VARCHAR(64) PRIMARY KEY,
      company_name VARCHAR(200) DEFAULT '',
      website VARCHAR(300) DEFAULT '',
      product_summary TEXT,
      address TEXT,
      phone VARCHAR(100) DEFAULT '',
      email VARCHAR(180) DEFAULT '',
      updated_by VARCHAR(64) DEFAULT '',
      updated_at DATETIME(3) NOT NULL
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS document_letterheads (
      id VARCHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      asset_name VARCHAR(160) NOT NULL,
      company_name VARCHAR(240) NOT NULL,
      address TEXT,
      phone VARCHAR(120) DEFAULT '',
      email VARCHAR(180) DEFAULT '',
      website VARCHAR(500) DEFAULT '',
      bank_info TEXT,
      seller_contact VARCHAR(200) DEFAULT '',
      tax_no VARCHAR(160) DEFAULT '',
      logo_url VARCHAR(512) DEFAULT '',
      logo_placement_json JSON,
      logo_placements_json JSON,
      match_countries_json JSON,
      match_currencies_json JSON,
      match_document_types_json JSON,
      match_priority INT NOT NULL DEFAULT 0,
      stamp_id VARCHAR(64) DEFAULT '',
      signature_id VARCHAR(64) DEFAULT '',
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by VARCHAR(64) DEFAULT '',
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_document_letterheads_team(team_id, enabled, updated_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS document_stamps (
      id VARCHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      asset_name VARCHAR(160) NOT NULL,
      image_url VARCHAR(512) NOT NULL,
      placement_json JSON,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by VARCHAR(64) DEFAULT '',
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_document_stamps_team(team_id, enabled, updated_at)
    )`);
  await ensureColumn(pool, "document_letterheads", "logo_placement_json", "JSON");
  await ensureColumn(pool, "document_letterheads", "logo_placements_json", "JSON");
  await ensureColumn(pool, "document_letterheads", "seller_contact", "VARCHAR(200) DEFAULT ''");
  await ensureColumn(pool, "document_letterheads", "tax_no", "VARCHAR(160) DEFAULT ''");
  await ensureColumn(pool, "document_letterheads", "match_countries_json", "JSON");
  await ensureColumn(pool, "document_letterheads", "match_currencies_json", "JSON");
  await ensureColumn(pool, "document_letterheads", "match_document_types_json", "JSON");
  await ensureColumn(pool, "document_letterheads", "match_priority", "INT NOT NULL DEFAULT 0");
  await ensureColumn(pool, "document_letterheads", "stamp_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "document_letterheads", "signature_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "document_stamps", "placement_json", "JSON");
  await pool.query(`CREATE TABLE IF NOT EXISTS document_signatures (
      id VARCHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      asset_name VARCHAR(160) NOT NULL,
      signer_name VARCHAR(160) DEFAULT '',
      signer_title VARCHAR(160) DEFAULT '',
      image_url VARCHAR(512) NOT NULL,
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      updated_by VARCHAR(64) DEFAULT '',
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_document_signatures_team(team_id, enabled, updated_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS document_default_profiles (
      team_id VARCHAR(64) PRIMARY KEY,
      seller VARCHAR(240) DEFAULT '',
      brand_mark_text VARCHAR(32) DEFAULT '',
      seller_address TEXT,
      seller_contact VARCHAR(200) DEFAULT '',
      seller_phone VARCHAR(120) DEFAULT '',
      seller_email VARCHAR(180) DEFAULT '',
      seller_website VARCHAR(500) DEFAULT '',
      seller_tax_no VARCHAR(160) DEFAULT '',
      bank_info TEXT,
      currency VARCHAR(12) DEFAULT 'USD',
      incoterm VARCHAR(80) DEFAULT 'DAP',
      payment_term VARCHAR(255) DEFAULT 'T/T 100% in advance',
      shipping_method VARCHAR(120) DEFAULT 'Sea freight',
      port_loading VARCHAR(120) DEFAULT '',
      validity_days INT NOT NULL DEFAULT 0,
      notes TEXT,
      language VARCHAR(8) DEFAULT 'EN',
      template_style VARCHAR(40) DEFAULT 'rose',
      letterhead_id VARCHAR(64) DEFAULT '',
      stamp_id VARCHAR(64) DEFAULT '',
      signature_id VARCHAR(64) DEFAULT '',
      include_product_images BOOLEAN NOT NULL DEFAULT FALSE,
      updated_by VARCHAR(64) DEFAULT '',
      updated_at DATETIME(3) NOT NULL
    )`);
  await ensureColumn(pool, "document_default_profiles", "brand_mark_text", "VARCHAR(32) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS team_system_settings (
      team_id VARCHAR(64) PRIMARY KEY,
      require_document_excel_approval BOOLEAN NOT NULL DEFAULT FALSE,
      product_categories_json JSON,
      ocr_provider_config_encrypted TEXT,
      updated_by VARCHAR(64) DEFAULT '',
      updated_at DATETIME(3) NOT NULL
    )`);
  await ensureColumn(pool, "team_system_settings", "product_categories_json", "JSON");
  await ensureColumn(pool, "team_system_settings", "ocr_provider_config_encrypted", "TEXT");
  await pool.query(`CREATE TABLE IF NOT EXISTS customers (
      id VARCHAR(64) PRIMARY KEY,
      company VARCHAR(200) NOT NULL,
      country VARCHAR(80),
      contact VARCHAR(100),
      whatsapp VARCHAR(32) DEFAULT '',
      wechat VARCHAR(100) DEFAULT '',
      other_notes VARCHAR(2000) DEFAULT '',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      stage VARCHAR(40),
      amount DECIMAL(14,2) DEFAULT 0,
      health INT DEFAULT 0,
      customer_source VARCHAR(120) DEFAULT '',
      customer_grade VARCHAR(1) NOT NULL DEFAULT 'C',
      lifecycle_status VARCHAR(20) NOT NULL DEFAULT 'open',
      won_at DATETIME(3) NULL,
      won_by_deal_id VARCHAR(64) DEFAULT '',
      next_reminder VARCHAR(100),
      wecom_bound BOOLEAN DEFAULT FALSE,
      billing_name VARCHAR(200) DEFAULT '',
      company_full_name VARCHAR(200) DEFAULT '',
      billing_address TEXT,
      document_contact VARCHAR(200) DEFAULT '',
      phone VARCHAR(40) DEFAULT '',
      email VARCHAR(160) DEFAULT '',
      website VARCHAR(255) DEFAULT '',
      default_port_discharge VARCHAR(120) DEFAULT '',
      default_incoterm VARCHAR(80) DEFAULT '',
      default_payment_term VARCHAR(255) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await ensureColumn(pool, "customers", "billing_name", "VARCHAR(200) DEFAULT ''");
  await ensureColumn(pool, "customers", "company_full_name", "VARCHAR(200) DEFAULT ''");
  await pool.query("UPDATE customers SET company_full_name = billing_name WHERE (company_full_name IS NULL OR TRIM(company_full_name) = '') AND billing_name IS NOT NULL AND TRIM(billing_name) <> ''");
  await ensureColumn(pool, "customers", "whatsapp", "VARCHAR(32) DEFAULT ''");
  await ensureColumn(pool, "customers", "wechat", "VARCHAR(100) DEFAULT ''");
  await ensureColumn(pool, "customers", "other_notes", "VARCHAR(2000) DEFAULT ''");
  // 客户池（米欧试点）表单字段：客户类型 / 员工人数 / 联系人职位 / 多电话 / 多邮箱 / 座机 / QQ / 名片 / 外部来源 / 延长记录
  await ensureColumn(pool, "customers", "pool_profile_json", "JSON NULL");
  await ensureColumn(pool, "customers", "customer_grade", "VARCHAR(1) NOT NULL DEFAULT 'C'");
  await ensureColumn(pool, "customers", "customer_source", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "customers", "lifecycle_status", "VARCHAR(20) NOT NULL DEFAULT 'open'");
  await ensureColumn(pool, "customers", "won_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "customers", "won_by_deal_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "customers", "billing_address", "TEXT");
  await ensureColumn(pool, "customers", "document_contact", "VARCHAR(200) DEFAULT ''");
  await ensureColumn(pool, "customers", "contact_remark", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "customers", "default_port_discharge", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "customers", "default_incoterm", "VARCHAR(80) DEFAULT ''");
  await ensureColumn(pool, "customers", "default_payment_term", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "customers", "pool_status", "VARCHAR(20) NOT NULL DEFAULT 'owned'");
  await ensureColumn(pool, "customers", "previous_owner_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "customers", "released_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "customers", "released_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "customers", "release_reason", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "customers", "claimed_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "customers", "ownership_version", "INT NOT NULL DEFAULT 0");
  await ensureColumn(pool, "customers", "phone", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "customers", "email", "VARCHAR(160) DEFAULT ''");
  await ensureColumn(pool, "customers", "website", "VARCHAR(255) DEFAULT ''");
  await ensurePeersTable(pool);
  await ensureColumn(pool, "peers", "pool_status", "VARCHAR(20) NOT NULL DEFAULT 'private'");
  await ensureColumn(pool, "peers", "shared_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "peers", "shared_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "peers", "share_reason", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "peers", "shared_from_team_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "peers", "adopted_from_peer_id", "VARCHAR(64) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS customer_ownership_events (
      id VARCHAR(90) PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      from_owner_id VARCHAR(64) DEFAULT '',
      to_owner_id VARCHAR(64) DEFAULT '',
      event_type VARCHAR(20) NOT NULL,
      reason VARCHAR(500) DEFAULT '',
      operator_id VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      INDEX idx_customer_ownership_customer(customer_id, created_at),
      INDEX idx_customer_ownership_team(team_id, created_at)
    ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS customer_activities (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL,
      type VARCHAR(30) DEFAULT 'note',
      content TEXT,
      operator_id VARCHAR(64) DEFAULT '',
      next_reminder VARCHAR(100) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_customer_activities_customer(customer_id)
    )`);
  await ensureColumn(pool, "customer_activities", "updated_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "customer_activities", "edited_by", "VARCHAR(64) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS customer_acquisition_source_events (
      id VARCHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      customer_id VARCHAR(64) NOT NULL,
      lead_id VARCHAR(64) NOT NULL,
      lead_source_event_id VARCHAR(64) NOT NULL,
      prospect_id VARCHAR(90) NOT NULL,
      organization_id VARCHAR(90) NOT NULL,
      source_channel VARCHAR(80) NOT NULL,
      source_campaign VARCHAR(120) DEFAULT '',
      source_url VARCHAR(500) DEFAULT '',
      conversion_mode VARCHAR(20) NOT NULL,
      processing_key_hash CHAR(64) NOT NULL,
      request_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_case_processing(team_id,owner_id,processing_key_hash),
      UNIQUE KEY uk_case_prospect(team_id,prospect_id),
      UNIQUE KEY uk_case_organization(team_id,organization_id),
      UNIQUE KEY uk_case_lead(team_id,owner_id,lead_id),
      INDEX idx_case_customer(customer_id),
      CONSTRAINT chk_case_mode CHECK (
        conversion_mode IN ('create_new','link_existing')
      )
    ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS customer_intelligence_suggestions (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      customer_id VARCHAR(64) NOT NULL,
      prospect_candidate_id VARCHAR(64) NOT NULL,
      tenant_prospect_id VARCHAR(90) DEFAULT '',
      organization_id VARCHAR(90) DEFAULT '',
      lead_id VARCHAR(64) DEFAULT '',
      source_event_id VARCHAR(90) DEFAULT '',
      source_label VARCHAR(120) DEFAULT '',
      source_url VARCHAR(500) DEFAULT '',
      suggested_fields_json JSON,
      website VARCHAR(500) DEFAULT '',
      business VARCHAR(500) DEFAULT '',
      contact_info VARCHAR(500) DEFAULT '',
      evidence_summary TEXT,
      evidence_refs_json JSON,
      payload_hash CHAR(64) NOT NULL,
      suggestion_status VARCHAR(30) NOT NULL,
      accepted_fields_json JSON,
      reviewed_by VARCHAR(64) DEFAULT '',
      reviewed_at DATETIME NULL,
      review_note VARCHAR(500) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME NOT NULL,
      UNIQUE KEY uniq_customer_intelligence_payload(
        team_id,owner_id,customer_id,payload_hash
      ),
      INDEX idx_customer_intelligence_customer(
        team_id,owner_id,customer_id,suggestion_status
      ),
      INDEX idx_customer_intelligence_candidate(prospect_candidate_id),
      INDEX idx_customer_intelligence_organization(organization_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS leads (
      id VARCHAR(64) PRIMARY KEY,
      company VARCHAR(200) NOT NULL,
      contact VARCHAR(100) DEFAULT '',
      country VARCHAR(80) DEFAULT '',
      email VARCHAR(180) DEFAULT '',
      phone VARCHAR(80) DEFAULT '',
      wechat VARCHAR(80) DEFAULT '',
      source VARCHAR(80) DEFAULT '',
      intent VARCHAR(20) DEFAULT '中',
      stage VARCHAR(40) DEFAULT '新线索',
      status VARCHAR(20) DEFAULT 'new',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      estimated_amount DECIMAL(14,2) DEFAULT 0,
      next_follow_at VARCHAR(100) DEFAULT '',
      last_activity_at VARCHAR(100) DEFAULT '',
      remark TEXT,
      inquiry_content TEXT,
      converted_customer_id VARCHAR(64) DEFAULT '',
      converted_deal_id VARCHAR(64) DEFAULT '',
      source_type VARCHAR(30) DEFAULT 'outbound',
      source_channel VARCHAR(80) DEFAULT 'manual',
      source_campaign VARCHAR(120) DEFAULT '',
      external_id VARCHAR(180) DEFAULT '',
      source_url VARCHAR(500) DEFAULT '',
      deleted_at DATETIME NULL,
      deleted_reason VARCHAR(255) DEFAULT '',
      deleted_by VARCHAR(64) DEFAULT '',
      purge_at DATETIME NULL,
      status_before_delete VARCHAR(20) DEFAULT '',
      assigned_by VARCHAR(64) DEFAULT '',
      assigned_at DATETIME NULL,
      assignment_from VARCHAR(64) DEFAULT '',
      assignment_note VARCHAR(500) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_leads_owner(owner_id),
      INDEX idx_leads_team(team_id),
      INDEX idx_leads_stage(stage)
    )`);
  await ensureColumn(pool, "leads", "converted_deal_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "leads", "last_email_reply_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "leads", "inquiry_content", "TEXT");
  await ensureColumn(pool, "leads", "source_type", "VARCHAR(30) DEFAULT 'outbound'");
  await ensureColumn(pool, "leads", "source_channel", "VARCHAR(80) DEFAULT 'manual'");
  await ensureColumn(pool, "leads", "source_campaign", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "leads", "external_id", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "leads", "source_url", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "leads", "deleted_at", "DATETIME NULL");
  await ensureColumn(pool, "leads", "deleted_reason", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "leads", "deleted_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "leads", "purge_at", "DATETIME NULL");
  await ensureColumn(pool, "leads", "status_before_delete", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "leads", "assigned_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "leads", "assigned_at", "DATETIME NULL");
  await ensureColumn(pool, "leads", "assignment_from", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "leads", "assignment_note", "VARCHAR(500) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS lead_activities (
      id VARCHAR(64) PRIMARY KEY,
      lead_id VARCHAR(64) NOT NULL,
      type VARCHAR(30) DEFAULT 'note',
      content TEXT,
      operator_id VARCHAR(64) DEFAULT '',
      next_follow_at VARCHAR(100) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_lead_activities_lead(lead_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS lead_source_events (
      id VARCHAR(64) PRIMARY KEY,
      lead_id VARCHAR(64) NOT NULL,
      source_type VARCHAR(30) NOT NULL,
      channel VARCHAR(80) NOT NULL,
      campaign VARCHAR(120) DEFAULT '',
      external_id VARCHAR(180) DEFAULT '',
      source_url VARCHAR(500) DEFAULT '',
      occurred_at DATETIME NOT NULL,
      received_at DATETIME NOT NULL,
      raw_payload JSON,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      UNIQUE KEY uniq_lead_source_external (owner_id, channel, external_id),
      INDEX idx_lead_source_events_lead(lead_id)
    )`);
  await ensureUniqueIndex(pool, "lead_source_events", "uniq_lead_source_external", ["owner_id", "channel", "external_id"]);
  await pool.query(`CREATE TABLE IF NOT EXISTS deals (
      id VARCHAR(64) PRIMARY KEY,
      customer_id VARCHAR(64) NOT NULL,
      title VARCHAR(200) NOT NULL,
      stage VARCHAR(40) NOT NULL,
      product VARCHAR(200) DEFAULT '',
      quantity INT DEFAULT 0,
      unit_price DECIMAL(14,2) DEFAULT 0,
      items_json JSON,
      amount DECIMAL(14,2) DEFAULT 0,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      next_action VARCHAR(200),
      archived_at TIMESTAMP NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`);
  await ensureColumn(pool, "deals", "product", "VARCHAR(200) DEFAULT ''");
  await ensureColumn(pool, "deals", "quantity", "INT DEFAULT 0");
  await ensureColumn(pool, "deals", "unit_price", "DECIMAL(14,2) DEFAULT 0");
  await ensureColumn(pool, "deals", "items_json", "JSON");
  await ensureColumn(pool, "deals", "currency", "VARCHAR(12) DEFAULT 'USD'");
  await ensureColumn(pool, "deals", "amount_type", "VARCHAR(20) DEFAULT 'estimate'");
  await ensureColumn(pool, "deals", "next_action_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "deals", "expected_close_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "deals", "stage_changed_at", "DATETIME NULL");
  await ensureColumn(pool, "deals", "closed_at", "DATETIME NULL");
  await ensureColumn(pool, "deals", "won_reason", "TEXT");
  await ensureColumn(pool, "deals", "lost_reason", "TEXT");
  await ensureColumn(pool, "deals", "lost_reason_category", "VARCHAR(80) DEFAULT ''");
  await ensureColumn(pool, "deals", "revisit_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "deals", "archived_at", "TIMESTAMP NULL");
  await pool.query(`UPDATE customers c
      SET c.lifecycle_status = 'won',
          c.won_at = COALESCE(c.won_at, (
            SELECT MAX(COALESCE(d.closed_at, d.stage_changed_at))
            FROM deals d
            WHERE d.customer_id = c.id AND d.stage = '成交'
          )),
          c.won_by_deal_id = CASE
            WHEN COALESCE(c.won_by_deal_id, '') <> '' THEN c.won_by_deal_id
            ELSE COALESCE((
              SELECT d.id
              FROM deals d
              WHERE d.customer_id = c.id AND d.stage = '成交'
              ORDER BY COALESCE(d.closed_at, d.stage_changed_at) DESC, d.id DESC
              LIMIT 1
            ), '')
          END
      WHERE c.lifecycle_status = 'open'
        AND EXISTS (SELECT 1 FROM deals d WHERE d.customer_id = c.id AND d.stage = '成交')`);
  await pool.query(`CREATE TABLE IF NOT EXISTS deal_events (
      id VARCHAR(64) PRIMARY KEY,
      deal_id VARCHAR(64) NOT NULL,
      event_type VARCHAR(40) NOT NULL,
      content TEXT,
      operator_id VARCHAR(64) NOT NULL,
      from_stage VARCHAR(40) DEFAULT '',
      to_stage VARCHAR(40) DEFAULT '',
      next_action VARCHAR(200) DEFAULT '',
      next_action_at VARCHAR(40) DEFAULT '',
      related_document_id VARCHAR(64) DEFAULT '',
      created_at DATETIME NOT NULL,
      INDEX idx_deal_events_deal(deal_id),
      INDEX idx_deal_events_operator(operator_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS quote_history (
      id VARCHAR(64) PRIMARY KEY,
      deal_id VARCHAR(64) NOT NULL,
      customer_id VARCHAR(64) NOT NULL,
      document_id VARCHAR(64) NOT NULL,
      document_type VARCHAR(20) NOT NULL,
      document_number VARCHAR(80) NOT NULL,
      document_revision INT NOT NULL DEFAULT 1,
      issue_date VARCHAR(40) DEFAULT '',
      customer_name VARCHAR(240) DEFAULT '',
      deal_title VARCHAR(255) DEFAULT '',
      deal_stage VARCHAR(40) DEFAULT '',
      currency VARCHAR(12) NOT NULL,
      total_amount DECIMAL(16,2) NOT NULL DEFAULT 0,
      items_json JSON NOT NULL,
      changes_json JSON NOT NULL,
      fingerprint CHAR(64) NOT NULL,
      operator_id VARCHAR(64) NOT NULL,
      operator_name VARCHAR(160) DEFAULT '',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      quoted_at DATETIME(3) NOT NULL,
      exported_at DATETIME(3) NULL,
      UNIQUE KEY uk_quote_history_document_fingerprint(document_id, fingerprint),
      INDEX idx_quote_history_scope(team_id, owner_id, quoted_at),
      INDEX idx_quote_history_deal(deal_id, quoted_at),
      INDEX idx_quote_history_customer(customer_id, quoted_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS todos (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      type VARCHAR(40) NOT NULL,
      priority VARCHAR(20) NOT NULL,
      due_at VARCHAR(100),
      owner_id VARCHAR(64) NOT NULL,
  	    team_id VARCHAR(64) NOT NULL,
  	    related VARCHAR(200),
  	    done BOOLEAN DEFAULT FALSE,
  	    status VARCHAR(24) DEFAULT 'pending',
  	    pin_state VARCHAR(20) DEFAULT '',
  	    sort_order INT DEFAULT 0,
  	    impact_amount DECIMAL(14,2),
  	    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  	    history_at TIMESTAMP NULL,
  	    customer_id VARCHAR(64) DEFAULT '',
  	    deal_id VARCHAR(64) DEFAULT '',
  	    reminder_rule_id VARCHAR(64) DEFAULT '',
  	    trigger_key VARCHAR(255) DEFAULT '',
  	    snoozed_from VARCHAR(100) DEFAULT '',
  	    snooze_reason VARCHAR(255) DEFAULT '',
  	    snooze_count INT DEFAULT 0,
  	    snoozed_by VARCHAR(64) DEFAULT '',
  	    completed_at TIMESTAMP NULL,
  	    completed_by VARCHAR(64) DEFAULT '',
  	    completion_result VARCHAR(255) DEFAULT '',
  	    INDEX idx_todos_owner_history(owner_id, history_at)
  	  )`);
  await ensureColumn(pool, "todos", "status", "VARCHAR(24) DEFAULT 'pending'");
  await widenColumn(pool, "todos", "id", "VARCHAR(128) NOT NULL");
  await ensureColumn(pool, "todos", "pin_state", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "todos", "sort_order", "INT DEFAULT 0");
  await ensureColumn(pool, "todos", "created_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP");
  await ensureColumn(pool, "todos", "history_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "todos", "customer_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "deal_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "reminder_rule_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "trigger_key", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "todos", "snoozed_from", "VARCHAR(100) DEFAULT ''");
  await ensureColumn(pool, "todos", "snooze_reason", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "todos", "snooze_count", "INT DEFAULT 0");
  await ensureColumn(pool, "todos", "snoozed_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "completed_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "todos", "completed_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "completion_result", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "todos", "lead_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "prospect_candidate_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "tenant_prospect_id", "VARCHAR(90) DEFAULT ''");
  await ensureColumn(pool, "todos", "outreach_channel", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "todos", "touchpoint_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "todos", "cancelled_at", "DATETIME NULL");
  await ensureColumn(pool, "todos", "cancellation_reason", "VARCHAR(255) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS plan_tasks (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(255) NOT NULL,
      phase VARCHAR(80),
      category VARCHAR(80),
      priority VARCHAR(20) NOT NULL DEFAULT 'normal',
      status VARCHAR(30) NOT NULL DEFAULT 'planned',
      due_at VARCHAR(100),
      target VARCHAR(255),
      description TEXT,
      customer_id VARCHAR(64) DEFAULT '',
      lead_id VARCHAR(64) DEFAULT '',
      deal_id VARCHAR(64) DEFAULT '',
      completion_result TEXT,
      completed_at DATETIME NULL,
      cancellation_reason TEXT,
      cancelled_at DATETIME NULL,
      rescheduled_from VARCHAR(100) DEFAULT '',
      rescheduled_at DATETIME NULL,
      reschedule_reason VARCHAR(255) DEFAULT '',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_plan_tasks_owner(owner_id),
      INDEX idx_plan_tasks_team(team_id)
    )`);
  await ensureColumn(pool, "plan_tasks", "customer_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "plan_tasks", "lead_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "plan_tasks", "deal_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "plan_tasks", "completion_result", "TEXT");
  await ensureColumn(pool, "plan_tasks", "completed_at", "DATETIME NULL");
  await ensureColumn(pool, "plan_tasks", "cancellation_reason", "TEXT");
  await ensureColumn(pool, "plan_tasks", "cancelled_at", "DATETIME NULL");
  await ensureColumn(pool, "plan_tasks", "rescheduled_from", "VARCHAR(100) DEFAULT ''");
  await ensureColumn(pool, "plan_tasks", "rescheduled_at", "DATETIME NULL");
  await ensureColumn(pool, "plan_tasks", "reschedule_reason", "VARCHAR(255) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS plan_templates (
      id VARCHAR(64) PRIMARY KEY,
      section_name VARCHAR(40) NOT NULL,
      title VARCHAR(255) NOT NULL,
      summary TEXT,
      output_text VARCHAR(255),
      badge VARCHAR(80),
      badge_tone VARCHAR(40),
      phase VARCHAR(80),
      category VARCHAR(80),
      priority VARCHAR(20) NOT NULL DEFAULT 'normal',
      target VARCHAR(255),
      description TEXT,
      sort_order INT DEFAULT 0,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_plan_templates_owner(owner_id),
      INDEX idx_plan_templates_section(section_name)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS reminders (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(200) NOT NULL,
      rule_text VARCHAR(255),
      due_at VARCHAR(100),
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      channel VARCHAR(40),
      status VARCHAR(40),
      rule_type VARCHAR(40),
      target_stage VARCHAR(40),
      days_count INT DEFAULT 3,
      priority VARCHAR(20) DEFAULT 'normal',
      enabled BOOLEAN DEFAULT TRUE,
      generated_count INT DEFAULT 0
    )`);
  await ensureColumn(pool, "reminders", "rule_type", "VARCHAR(40)");
  await ensureColumn(pool, "reminders", "target_stage", "VARCHAR(40)");
  await ensureColumn(pool, "reminders", "days_count", "INT DEFAULT 3");
  await ensureColumn(pool, "reminders", "priority", "VARCHAR(20) DEFAULT 'normal'");
  await ensureColumn(pool, "reminders", "enabled", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "reminders", "generated_count", "INT DEFAULT 0");
  await ensureColumn(pool, "reminders", "target_owner_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "reminders", "time_unit", "VARCHAR(10) DEFAULT 'day'");
  await ensureColumn(pool, "reminders", "target_customer_ids_json", "JSON");
  await ensureColumn(pool, "reminders", "generate_todo", "BOOLEAN DEFAULT TRUE");
  await ensureColumn(pool, "reminders", "last_run_by", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "reminders", "last_run_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "reminders", "last_matched_count", "INT DEFAULT 0");
  await ensureColumn(pool, "reminders", "last_created_count", "INT DEFAULT 0");
  await ensureColumn(pool, "reminders", "last_skipped_count", "INT DEFAULT 0");
  await ensureColumn(pool, "reminders", "last_failed_count", "INT DEFAULT 0");
  await ensureColumn(pool, "reminders", "last_error", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "reminders", "last_skip_reasons", "TEXT");
  await pool.query(`CREATE TABLE IF NOT EXISTS knowledge_assets (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(200) NOT NULL,
      category VARCHAR(100),
      status VARCHAR(40),
      owner_id VARCHAR(64),
      team_id VARCHAR(64) DEFAULT 'all',
      version VARCHAR(40),
      source_type VARCHAR(30) DEFAULT 'legacy',
      source_url VARCHAR(2048) DEFAULT '',
      share_code VARCHAR(64) DEFAULT '',
      file_type VARCHAR(30) DEFAULT 'other',
      description TEXT,
      tags_json JSON,
      access_count INT DEFAULT 0,
      last_accessed_at TIMESTAMP NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await ensureColumn(pool, "knowledge_assets", "team_id", "VARCHAR(64) DEFAULT 'all'");
  await ensureColumn(pool, "knowledge_assets", "source_type", "VARCHAR(30) DEFAULT 'legacy'");
  await ensureColumn(pool, "knowledge_assets", "source_url", "VARCHAR(2048) DEFAULT ''");
  await ensureColumn(pool, "knowledge_assets", "share_code", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "knowledge_assets", "file_type", "VARCHAR(30) DEFAULT 'other'");
  await ensureColumn(pool, "knowledge_assets", "description", "TEXT");
  await ensureColumn(pool, "knowledge_assets", "product_model", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "knowledge_assets", "product_advantages_json", "JSON");
  await ensureColumn(pool, "knowledge_assets", "media_description", "TEXT");
  await ensureColumn(pool, "knowledge_assets", "sales_usage_guide", "TEXT");
  await ensureColumn(pool, "knowledge_assets", "tags_json", "JSON");
  await ensureColumn(pool, "knowledge_assets", "access_count", "INT DEFAULT 0");
  await ensureColumn(pool, "knowledge_assets", "last_accessed_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "knowledge_assets", "updated_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP");
  await pool.query(`CREATE TABLE IF NOT EXISTS skill_resources (
      id VARCHAR(90) PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      category VARCHAR(100) NOT NULL,
      version VARCHAR(40) NOT NULL DEFAULT '1.0.0',
      summary VARCHAR(1200) NOT NULL DEFAULT '',
      usage_guide TEXT,
      training_guide TEXT,
      optimization_advice TEXT,
      acquisition_instructions TEXT,
      download_url VARCHAR(2048) NOT NULL,
      extraction_code VARCHAR(64) NOT NULL DEFAULT '',
      tags_json JSON,
      author VARCHAR(120) NOT NULL DEFAULT '',
      license_text VARCHAR(120) NOT NULL DEFAULT '',
      resource_status VARCHAR(20) NOT NULL DEFAULT 'draft',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      access_count INT NOT NULL DEFAULT 0,
      last_accessed_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_skill_resources_team_status(team_id, resource_status, updated_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS exams (
      id VARCHAR(64) PRIMARY KEY,
      title VARCHAR(200) NOT NULL,
      category VARCHAR(100),
      status VARCHAR(40),
      pass_rate DECIMAL(5,2),
      question_count INT DEFAULT 0,
      duration_minutes INT DEFAULT 20,
      pass_score INT DEFAULT 80,
      target_role VARCHAR(40) DEFAULT 'sales',
      owner_id VARCHAR(64) DEFAULT '',
      team_id VARCHAR(64) DEFAULT 'all',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await ensureColumn(pool, "exams", "duration_minutes", "INT DEFAULT 20");
  await ensureColumn(pool, "exams", "pass_score", "INT DEFAULT 80");
  await ensureColumn(pool, "exams", "target_role", "VARCHAR(40) DEFAULT 'sales'");
  await ensureColumn(pool, "exams", "owner_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exams", "team_id", "VARCHAR(64) DEFAULT 'all'");
  await ensureColumn(pool, "exams", "updated_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP");
  await ensureColumn(pool, "exams", "instructions", "TEXT");
  await ensureColumn(pool, "exams", "start_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exams", "end_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exams", "max_attempts", "INT DEFAULT 1");
  await ensureColumn(pool, "exams", "allow_review", "BOOLEAN DEFAULT FALSE");
  await ensureColumn(pool, "exams", "publish_target", "VARCHAR(20) DEFAULT 'assigned'");
  await ensureColumn(pool, "exams", "published_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exams", "closed_at", "TIMESTAMP NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS exam_questions (
      id VARCHAR(64) PRIMARY KEY,
      exam_id VARCHAR(64) DEFAULT 'bank',
      category VARCHAR(100),
      stem TEXT NOT NULL,
      options_json JSON NOT NULL,
      answer_index INT NOT NULL,
      answer_indexes_json JSON,
      question_type VARCHAR(20) DEFAULT 'single',
      tags_json JSON,
      explanation TEXT,
      difficulty VARCHAR(20),
      owner_id VARCHAR(64) DEFAULT '',
      team_id VARCHAR(64) DEFAULT 'all',
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_exam_questions_exam(exam_id)
    )`);
  await ensureColumn(pool, "exam_questions", "answer_indexes_json", "JSON");
  await ensureColumn(pool, "exam_questions", "question_type", "VARCHAR(20) DEFAULT 'single'");
  await ensureColumn(pool, "exam_questions", "tags_json", "JSON");
  await ensureColumn(pool, "exam_questions", "owner_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exam_questions", "team_id", "VARCHAR(64) DEFAULT 'all'");
  // 简答题：参考答案、采分点、题目权重（0 = 按题数等权，兼容历史算分）
  await ensureColumn(pool, "exam_questions", "reference_answer", "TEXT");
  await ensureColumn(pool, "exam_questions", "keywords_json", "JSON");
  await ensureColumn(pool, "exam_questions", "points", "INT DEFAULT 0");
  await pool.query(`CREATE TABLE IF NOT EXISTS exam_question_links (
      exam_id VARCHAR(64) NOT NULL,
      question_id VARCHAR(64) NOT NULL,
      sort_order INT DEFAULT 0,
      PRIMARY KEY (exam_id, question_id),
      INDEX idx_exam_question_links_exam(exam_id),
      INDEX idx_exam_question_links_question(question_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS exam_attempts (
      id VARCHAR(64) PRIMARY KEY,
      exam_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      score DECIMAL(5,2),
      passed BOOLEAN,
      answers_json JSON,
      correct_count INT DEFAULT 0,
      total_questions INT DEFAULT 0,
      submitted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_exam_attempts_user(user_id),
      INDEX idx_exam_attempts_exam(exam_id)
    )`);
  await ensureColumn(pool, "exam_attempts", "answers_json", "JSON");
  await widenColumn(pool, "exam_attempts", "id", "VARCHAR(96) NOT NULL");
  await ensureColumn(pool, "exam_attempts", "correct_count", "INT DEFAULT 0");
  await ensureColumn(pool, "exam_attempts", "total_questions", "INT DEFAULT 0");
  await ensureColumn(pool, "exam_attempts", "attempt_status", "VARCHAR(30) DEFAULT 'submitted'");
  await ensureColumn(pool, "exam_attempts", "started_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exam_attempts", "expires_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exam_attempts", "updated_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP");
  // 简答题人工批阅：状态、逐题评分、批阅人、批阅时间
  await ensureColumn(pool, "exam_attempts", "review_status", "VARCHAR(20) DEFAULT 'none'");
  await ensureColumn(pool, "exam_attempts", "review_json", "JSON");
  await ensureColumn(pool, "exam_attempts", "reviewed_by_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "reviewed_at", "TIMESTAMP NULL");
  // 自动改卷：批阅来源、执行对象、本地 CLI 任务 id、派单时间、备注
  await ensureColumn(pool, "exam_attempts", "grading_engine", "VARCHAR(30) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "grading_ref", "VARCHAR(160) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "grading_task_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "grading_started_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exam_attempts", "grading_note", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "grading_runner_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "grading_grant_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "grading_round", "INT DEFAULT 1");
  await ensureColumn(pool, "exam_attempts", "regraded_by_id", "VARCHAR(64) DEFAULT ''");
  await ensureColumn(pool, "exam_attempts", "regraded_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exam_attempts", "grading_timeout_sec", "INT DEFAULT 0");
  // 借用他人 CLI 改卷的授权单：申请 → 管理员同意（默认 24 小时）→ 到期或撤销即失效
  await pool.query(`CREATE TABLE IF NOT EXISTS exam_runner_grants (
      id VARCHAR(96) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      requester_id VARCHAR(64) NOT NULL,
      runner_id VARCHAR(64) NOT NULL,
      runner_owner_id VARCHAR(64) NOT NULL,
      runner_name VARCHAR(160) DEFAULT '',
      exam_id VARCHAR(64) DEFAULT '',
      reason VARCHAR(500) DEFAULT '',
      grant_status VARCHAR(20) DEFAULT 'pending',
      expires_at TIMESTAMP NULL,
      decided_by_id VARCHAR(64) DEFAULT '',
      decided_at TIMESTAMP NULL,
      used_count INT DEFAULT 0,
      last_used_at TIMESTAMP NULL,
      last_used_attempt_id VARCHAR(96) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_exam_grants_requester(requester_id),
      INDEX idx_exam_grants_owner(runner_owner_id),
      INDEX idx_exam_grants_runner(runner_id)
    )`);
  // 老库里的 exam_runner_grants 没有使用痕迹列，补上（CREATE IF NOT EXISTS 不会加列）
  await ensureColumn(pool, "exam_runner_grants", "used_count", "INT DEFAULT 0");
  await ensureColumn(pool, "exam_runner_grants", "last_used_at", "TIMESTAMP NULL");
  await ensureColumn(pool, "exam_runner_grants", "last_used_attempt_id", "VARCHAR(96) DEFAULT ''");
  await pool.query(`CREATE TABLE IF NOT EXISTS exam_assignments (
      id VARCHAR(96) PRIMARY KEY,
      exam_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(64) NOT NULL,
      assigned_by_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      assignment_status VARCHAR(30) DEFAULT 'pending',
      attempt_count INT DEFAULT 0,
      best_score DECIMAL(5,2) DEFAULT 0,
      latest_attempt_id VARCHAR(64) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_exam_assignment (exam_id, user_id),
      INDEX idx_exam_assignments_user (user_id),
      INDEX idx_exam_assignments_team (team_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS exam_snapshots (
      exam_id VARCHAR(64) PRIMARY KEY,
      questions_json JSON NOT NULL,
      rules_json JSON NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS ocr_jobs (
      id VARCHAR(64) PRIMARY KEY,
      status VARCHAR(40),
      confidence DECIMAL(5,2),
      fields_json JSON,
      batch_id VARCHAR(64) NOT NULL DEFAULT '',
      source_file_name VARCHAR(255) NOT NULL DEFAULT '',
      error_message VARCHAR(1000) NOT NULL DEFAULT '',
      created_by VARCHAR(64),
      owner_id VARCHAR(64) NOT NULL DEFAULT '',
      team_id VARCHAR(64) NOT NULL DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`);
  await ensureColumn(pool, "ocr_jobs", "batch_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "ocr_jobs", "source_file_name", "VARCHAR(255) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "ocr_jobs", "error_message", "VARCHAR(1000) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "ocr_jobs", "owner_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "ocr_jobs", "team_id", "VARCHAR(64) NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE ocr_jobs MODIFY COLUMN owner_id VARCHAR(64) NOT NULL DEFAULT ''");
  await pool.query("ALTER TABLE ocr_jobs MODIFY COLUMN team_id VARCHAR(64) NOT NULL DEFAULT ''");
  await pool.query("UPDATE ocr_jobs SET owner_id = created_by WHERE owner_id = '' AND created_by IS NOT NULL AND created_by <> ''");
  await pool.query(`
      UPDATE ocr_jobs jobs
      JOIN users ON users.id = jobs.owner_id
      SET jobs.team_id = users.team_id
      WHERE jobs.team_id = ''
    `);
  await pool.query(`CREATE TABLE IF NOT EXISTS website_opportunities (
      id VARCHAR(64) PRIMARY KEY,
      company VARCHAR(200) NOT NULL,
      business VARCHAR(255),
      country VARCHAR(80),
      website VARCHAR(255),
      contact VARCHAR(120),
      contact_info VARCHAR(255),
      description TEXT,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      status VARCHAR(30),
      customer_id VARCHAR(64),
      deal_id VARCHAR(64),
      lead_id VARCHAR(64),
      parse_mode VARCHAR(20) DEFAULT 'rule',
      source_evidence_json JSON,
      last_development_email_at DATETIME NULL,
      last_development_email_subject VARCHAR(255) DEFAULT '',
      last_development_email_to VARCHAR(180) DEFAULT '',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_website_opps_owner(owner_id),
      INDEX idx_website_opps_team(team_id)
    )`);
  await ensureColumn(pool, "website_opportunities", "parse_mode", "VARCHAR(20) DEFAULT 'rule'");
  await ensureColumn(pool, "website_opportunities", "lead_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn(pool, "website_opportunities", "source", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "source_label", "VARCHAR(80) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "source_evidence_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "extracted_contacts_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "contact_enrichment_attempts_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "verification_report_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "search_report_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "scorecard_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "confidence", "INT NULL");
  await ensureColumn(pool, "website_opportunities", "last_development_email_at", "DATETIME NULL");
  await ensureColumn(pool, "website_opportunities", "last_development_email_subject", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "last_development_email_to", "VARCHAR(180) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "verified_at", "DATETIME NULL");
  await ensureColumn(pool, "website_opportunities", "status_changed_at", "DATETIME NULL");
  await ensureColumn(pool, "website_opportunities", "excluded_reason", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "shortlisted_at", "DATETIME NULL");
  await ensureColumn(pool, "website_opportunities", "shortlisted_by", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn(pool, "website_opportunities", "shortlist_source_run_id", "VARCHAR(120) DEFAULT NULL");
  await ensureIndex(pool, "website_opportunities", "idx_website_opps_shortlist", "(team_id,owner_id,shortlisted_at)");
  await ensureIndex(pool, "website_opportunities", "idx_website_opps_created", "(created_at)");
  await ensureColumn(pool, "website_opportunities", "tenant_prospect_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn(pool, "website_opportunities", "organization_id", "VARCHAR(64) DEFAULT NULL");
  await ensureColumn(pool, "website_opportunities", "coverage_classification", "VARCHAR(40) DEFAULT NULL");
  await ensureColumn(pool, "website_opportunities", "coverage_queue_state", "VARCHAR(20) DEFAULT NULL");
  await ensureColumn(pool, "website_opportunities", "coverage_reason_code", "VARCHAR(80) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "last_touchpoint_at", "DATETIME NULL");
  await ensureColumn(pool, "website_opportunities", "last_touchpoint_channel", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "last_reply_classification", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "next_follow_at", "VARCHAR(40) DEFAULT ''");
  await ensureColumn(pool, "website_opportunities", "outreach_state", "VARCHAR(30) DEFAULT 'uncontacted'");
  await ensureColumn(pool, "website_opportunities", "invalid_contact_channels_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "website_probe_attempts_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "website_discovery_attempts_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "identity_bootstrap_attempts_json", "JSON");
  await ensureColumn(pool, "website_opportunities", "last_opened_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "website_opportunities", "last_clicked_at", "DATETIME(3) NULL");
  await ensureColumn(pool, "website_opportunities", "open_count", "INT DEFAULT 0");
  await ensureColumn(pool, "website_opportunities", "click_count", "INT DEFAULT 0");
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_touchpoints (
      id VARCHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      prospect_candidate_id VARCHAR(64) NOT NULL,
      tenant_prospect_id VARCHAR(90) DEFAULT '',
      organization_id VARCHAR(90) DEFAULT '',
      lead_id VARCHAR(64) DEFAULT '',
      channel VARCHAR(20) NOT NULL,
      direction VARCHAR(20) NOT NULL,
      contact_value VARCHAR(255) DEFAULT '',
      subject VARCHAR(255) DEFAULT '',
      content TEXT,
      reply_classification VARCHAR(40) DEFAULT '',
      request_id VARCHAR(120) NOT NULL,
      occurred_at DATETIME NOT NULL,
      created_at DATETIME NOT NULL,
      UNIQUE KEY uniq_prospect_touchpoint_request(
        owner_id,prospect_candidate_id,request_id
      ),
      INDEX idx_prospect_touchpoints_candidate(
        team_id,owner_id,prospect_candidate_id,occurred_at
      ),
      INDEX idx_prospect_touchpoints_lead(lead_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS outbound_email_logs (
      id VARCHAR(64) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      message_id VARCHAR(255) NOT NULL,
      entity_type VARCHAR(30) NOT NULL,
      entity_id VARCHAR(90) DEFAULT '',
      recipient VARCHAR(255) DEFAULT '',
      subject VARCHAR(500) DEFAULT '',
      source VARCHAR(40) DEFAULT '',
      sequence_id VARCHAR(90) DEFAULT '',
      execution_id VARCHAR(90) DEFAULT '',
      sent_at DATETIME(3) NOT NULL,
      open_count INT DEFAULT 0,
      click_count INT DEFAULT 0,
      first_opened_at DATETIME(3) NULL,
      last_opened_at DATETIME(3) NULL,
      last_clicked_at DATETIME(3) NULL,
      last_clicked_url VARCHAR(1000) DEFAULT '',
      replied_at DATETIME(3) NULL,
      bounced_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uniq_outbound_email_message(message_id),
      INDEX idx_outbound_email_owner(team_id,owner_id,sent_at),
      INDEX idx_outbound_email_entity(entity_type,entity_id)
    )`);
  await ensureColumn(pool, "prospect_touchpoints", "message_id", "VARCHAR(255) DEFAULT ''");
  await ensureColumn(pool, "prospect_touchpoints", "event_type", "VARCHAR(20) DEFAULT ''");
  await ensureColumn(pool, "prospect_touchpoints", "customer_id", "VARCHAR(64) DEFAULT ''");
  await ensureIndex(
      pool,
      "prospect_touchpoints",
      "idx_prospect_touchpoints_message",
      "(message_id)"
    );
  await ensureColumn(pool, "outbound_email_logs", "request_id", "VARCHAR(120) DEFAULT ''");
  await ensureColumn(pool, "outbound_email_logs", "payload_hash", "CHAR(64) DEFAULT ''");
  await ensureColumn(pool, "outbound_email_logs", "dispatch_status", "VARCHAR(20) DEFAULT 'sent'");
  await ensureColumn(pool, "outbound_email_logs", "dispatch_error", "VARCHAR(1000) DEFAULT ''");
  await ensureColumn(pool, "outbound_email_logs", "sender_email", "VARCHAR(180) DEFAULT ''");
  await ensureIndex(pool, "outbound_email_logs", "idx_outbound_email_request", "(owner_id,request_id)");
  await pool.query(`CREATE TABLE IF NOT EXISTS procurement_signals (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      prospect_candidate_id VARCHAR(64) NOT NULL,
      tenant_prospect_id VARCHAR(90) DEFAULT '',
      organization_id VARCHAR(90) DEFAULT '',
      lead_id VARCHAR(64) DEFAULT '',
      customer_id VARCHAR(64) DEFAULT '',
      source_touchpoint_id VARCHAR(90) NOT NULL,
      source_type VARCHAR(30) NOT NULL,
      evidence_types_json JSON,
      evidence_summary TEXT,
      product VARCHAR(200) DEFAULT '',
      specification TEXT,
      quantity INT DEFAULT 0,
      quantity_type VARCHAR(20) DEFAULT 'unknown',
      target_price DECIMAL(14,2) DEFAULT 0,
      currency VARCHAR(12) DEFAULT 'USD',
      price_basis VARCHAR(80) DEFAULT '',
      delivery_requirement VARCHAR(500) DEFAULT '',
      certification_requirement VARCHAR(500) DEFAULT '',
      purchase_timeline VARCHAR(500) DEFAULT '',
      project_name VARCHAR(500) DEFAULT '',
      buyer_role VARCHAR(100) DEFAULT '',
      next_action VARCHAR(200) DEFAULT '',
      confidence INT DEFAULT 0,
      signal_status VARCHAR(30) NOT NULL,
      observed_at DATETIME NOT NULL,
      valid_until DATETIME NOT NULL,
      dismissed_reason VARCHAR(500) DEFAULT '',
      created_at DATETIME NOT NULL,
      updated_at DATETIME NOT NULL,
      UNIQUE KEY uniq_procurement_signal_touchpoint(
        team_id,owner_id,prospect_candidate_id,source_touchpoint_id
      ),
      INDEX idx_procurement_signals_candidate(
        team_id,owner_id,prospect_candidate_id,observed_at
      ),
      INDEX idx_procurement_signals_lead(lead_id),
      INDEX idx_procurement_signals_customer(customer_id)
    )`);
}
