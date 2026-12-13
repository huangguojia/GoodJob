// 建表：单据/报价/产品/订单/发货/考试/知识库
import { ensureColumn, ensureUniqueIndex, repairAgentJobIdempotencyIntegrity } from "./helpers.js";
import mysql from "mysql2/promise";

export async function ensureSchemaPart3(pool: mysql.Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS market_trade_observations (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      provider_id VARCHAR(64) NOT NULL,
      reporter_country VARCHAR(100) NOT NULL,
      partner_country VARCHAR(100) NOT NULL,
      reporter_code VARCHAR(16) DEFAULT '',
      partner_code VARCHAR(16) DEFAULT '',
      trade_flow VARCHAR(16) NOT NULL,
      classification VARCHAR(40) NOT NULL,
      commodity_code VARCHAR(32) NOT NULL,
      commodity_description VARCHAR(500) DEFAULT '',
      period_value VARCHAR(16) NOT NULL,
      trade_value_usd DECIMAL(24,4) NULL,
      net_weight_kg DECIMAL(24,6) NULL,
      quantity_value DECIMAL(24,6) NULL,
      quantity_unit VARCHAR(40) DEFAULT '',
      is_aggregate BOOLEAN NOT NULL DEFAULT FALSE,
      suppressed BOOLEAN NOT NULL DEFAULT FALSE,
      status_flags_json JSON NOT NULL,
      raw_record_id VARCHAR(255) NOT NULL,
      payload_hash CHAR(64) NOT NULL,
      adapter_version VARCHAR(40) NOT NULL,
      source_revision VARCHAR(120) DEFAULT '',
      observed_at DATETIME NOT NULL,
      created_at DATETIME NOT NULL,
      UNIQUE KEY uk_market_trade_observation(
        team_id,
        owner_id,
        campaign_id,
        provider_id,
        reporter_country,
        partner_country,
        trade_flow,
        classification,
        commodity_code,
        period_value
      ),
      INDEX idx_market_trade_team_campaign(team_id, campaign_id, observed_at),
      INDEX idx_market_trade_owner_campaign(owner_id, campaign_id, observed_at)
    )`);
  await pool.query("ALTER TABLE market_trade_observations MODIFY COLUMN reporter_country VARCHAR(100) NOT NULL");
  await pool.query("ALTER TABLE market_trade_observations MODIFY COLUMN partner_country VARCHAR(100) NOT NULL");
  await pool.query("ALTER TABLE market_trade_observations MODIFY COLUMN classification VARCHAR(40) NOT NULL");
  await ensureColumn(pool, "market_trade_observations", "reporter_code", "VARCHAR(16) DEFAULT ''");
  await ensureColumn(pool, "market_trade_observations", "partner_code", "VARCHAR(16) DEFAULT ''");
  await ensureColumn(pool, "market_trade_observations", "commodity_description", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "market_trade_observations", "source_revision", "VARCHAR(120) DEFAULT ''");
  await ensureUniqueIndex(pool, "market_trade_observations", "uk_market_trade_observation", [
      "team_id",
      "owner_id",
      "campaign_id",
      "provider_id",
      "reporter_country",
      "partner_country",
      "trade_flow",
      "classification",
      "commodity_code",
      "period_value"
    ]);
  await pool.query(`CREATE TABLE IF NOT EXISTS market_opportunity_batches (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      provider_id VARCHAR(64) NOT NULL,
      dataset_fingerprint CHAR(64) NOT NULL,
      policy_version VARCHAR(64) NOT NULL,
      status VARCHAR(30) NOT NULL,
      empty_reason VARCHAR(80) DEFAULT '',
      candidate_count INT NOT NULL DEFAULT 0,
      ready_count INT NOT NULL DEFAULT 0,
      comparison_periods_json JSON NOT NULL,
      first_trigger_job_id VARCHAR(80) NOT NULL,
      observation_cutoff_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_market_opportunity_batch(
        team_id,
        owner_id,
        campaign_id,
        provider_id,
        dataset_fingerprint,
        policy_version
      ),
      INDEX idx_market_opportunity_batch_scope(team_id, owner_id, campaign_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS market_opportunity_snapshots (
      id VARCHAR(80) PRIMARY KEY,
      batch_id VARCHAR(80) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      provider_id VARCHAR(64) NOT NULL,
      reporter_country VARCHAR(100) NOT NULL,
      reporter_code VARCHAR(16) DEFAULT '',
      classification VARCHAR(40) NOT NULL,
      commodity_code VARCHAR(32) NOT NULL,
      commodity_description VARCHAR(500) DEFAULT '',
      comparison_period VARCHAR(16) DEFAULT '',
      snapshot_status VARCHAR(30) NOT NULL,
      insufficiency_reasons_json JSON NOT NULL,
      metrics_json JSON NOT NULL,
      market_score DECIMAL(10,4) NULL,
      growth_score DECIMAL(10,4) NULL,
      china_supply_score DECIMAL(10,4) NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_market_opportunity_snapshot(
        batch_id,
        reporter_code,
        reporter_country,
        classification,
        commodity_code
      ),
      INDEX idx_market_opportunity_snapshot_scope(team_id, owner_id, campaign_id, batch_id),
      INDEX idx_market_opportunity_snapshot_filter(batch_id, snapshot_status, classification, commodity_code)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS market_opportunity_calculation_events (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      campaign_id VARCHAR(80) NOT NULL,
      trigger_job_id VARCHAR(80) NOT NULL,
      batch_id VARCHAR(80) NOT NULL,
      dataset_fingerprint CHAR(64) NOT NULL,
      policy_version VARCHAR(64) NOT NULL,
      outcome VARCHAR(30) NOT NULL,
      reused_batch BOOLEAN NOT NULL DEFAULT FALSE,
      sequence_no BIGINT NOT NULL,
      calculated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_market_opportunity_event_job(trigger_job_id),
      UNIQUE KEY uk_market_opportunity_event_sequence(sequence_no),
      INDEX idx_market_opportunity_event_scope(team_id, owner_id, campaign_id, calculated_at)
    )`);
  await ensureColumn(
      pool,
      "market_opportunity_batches",
      "first_trigger_job_id",
      "VARCHAR(80) NULL"
    );
  await ensureColumn(
      pool,
      "market_opportunity_batches",
      "observation_cutoff_at",
      "DATETIME NULL"
    );
  await ensureColumn(
      pool,
      "market_opportunity_calculation_events",
      "sequence_no",
      "BIGINT NULL"
    );
  await pool.query(`
      UPDATE market_opportunity_batches batch
      SET first_trigger_job_id = (
        SELECT event.trigger_job_id
        FROM market_opportunity_calculation_events event
        WHERE event.batch_id = batch.id
        ORDER BY event.calculated_at ASC, event.id ASC
        LIMIT 1
      )
      WHERE first_trigger_job_id IS NULL OR first_trigger_job_id = ''
    `);
  await pool.query(`
      UPDATE market_opportunity_calculation_events event
      INNER JOIN (
        SELECT id, ROW_NUMBER() OVER (ORDER BY calculated_at ASC, id ASC) AS sequence_no
        FROM market_opportunity_calculation_events
      ) ranked ON ranked.id = event.id
      SET event.sequence_no = ranked.sequence_no
      WHERE event.sequence_no IS NULL OR event.sequence_no <= 0
    `);
  await pool.query(
      "ALTER TABLE market_opportunity_batches MODIFY COLUMN first_trigger_job_id VARCHAR(80) NOT NULL"
    );
  await pool.query(
      "ALTER TABLE market_opportunity_batches MODIFY COLUMN observation_cutoff_at DATETIME(3) NULL"
    );
  await pool.query(
      "ALTER TABLE market_opportunity_batches MODIFY COLUMN created_at DATETIME(3) NOT NULL"
    );
  await pool.query(
      "ALTER TABLE market_opportunity_snapshots MODIFY COLUMN created_at DATETIME(3) NOT NULL"
    );
  await pool.query(
      "ALTER TABLE market_opportunity_calculation_events MODIFY COLUMN sequence_no BIGINT NOT NULL"
    );
  await pool.query(
      "ALTER TABLE market_opportunity_calculation_events MODIFY COLUMN calculated_at DATETIME(3) NOT NULL"
    );
  await ensureUniqueIndex(
      pool,
      "market_opportunity_batches",
      "uk_market_opportunity_batch",
      [
        "team_id",
        "owner_id",
        "campaign_id",
        "provider_id",
        "dataset_fingerprint",
        "policy_version"
      ]
    );
  await ensureUniqueIndex(
      pool,
      "market_opportunity_snapshots",
      "uk_market_opportunity_snapshot",
      ["batch_id", "reporter_code", "classification", "commodity_code"]
    );
  await ensureUniqueIndex(
      pool,
      "market_opportunity_calculation_events",
      "uk_market_opportunity_event_job",
      ["trigger_job_id"]
    );
  await ensureUniqueIndex(
      pool,
      "market_opportunity_calculation_events",
      "uk_market_opportunity_event_sequence",
      ["sequence_no"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_jobs (
      id VARCHAR(80) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      job_type VARCHAR(80) NOT NULL,
      aggregate_type VARCHAR(80) DEFAULT '',
      aggregate_id VARCHAR(100) DEFAULT '',
      parent_job_id VARCHAR(80) DEFAULT '',
      status VARCHAR(30) NOT NULL DEFAULT 'queued',
      priority INT NOT NULL DEFAULT 50,
      idempotency_key CHAR(64) NOT NULL,
      policy_version VARCHAR(40) NOT NULL DEFAULT 'v1',
      input_json_encrypted MEDIUMTEXT NOT NULL,
      output_json_encrypted MEDIUMTEXT,
      attempt_count INT NOT NULL DEFAULT 0,
      max_attempts INT NOT NULL DEFAULT 3,
      next_attempt_at DATETIME(3) NULL,
      error_code VARCHAR(80) DEFAULT '',
      error_message VARCHAR(255) DEFAULT '',
      trace_id VARCHAR(100) NOT NULL,
      started_at DATETIME(3) NULL,
      finished_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_agent_job_idempotency(team_id, job_type, idempotency_key),
      INDEX idx_agent_job_owner_time(owner_id, created_at),
      INDEX idx_agent_job_team_status(team_id, status, next_attempt_at),
      INDEX idx_agent_job_parent(parent_job_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_job_idempotency_aliases (
      id VARCHAR(80) PRIMARY KEY,
      job_id VARCHAR(80) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      job_type VARCHAR(80) NOT NULL,
      idempotency_key CHAR(64) NOT NULL,
      created_at DATETIME NOT NULL,
      UNIQUE KEY uk_agent_job_alias_idempotency(team_id, job_type, idempotency_key),
      INDEX idx_agent_job_alias_job(job_id)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_runs (
      id VARCHAR(80) PRIMARY KEY,
      conversation_id VARCHAR(100) NOT NULL DEFAULT '',
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      goal TEXT NOT NULL,
      goal_spec_json LONGTEXT NULL,
      summary VARCHAR(500) DEFAULT '',
      status VARCHAR(30) NOT NULL,
      iteration_no INT NOT NULL DEFAULT 1,
      max_iterations INT NOT NULL DEFAULT 12,
      progress_percent INT NOT NULL DEFAULT 0,
      current_action VARCHAR(500) DEFAULT '',
      stop_reason VARCHAR(500) DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      expires_at DATETIME(3) NOT NULL,
      INDEX idx_agent_run_owner_time(owner_id, created_at),
      INDEX idx_agent_run_team_time(team_id, created_at),
      INDEX idx_agent_run_expiry(expires_at)
    )`);
  await ensureColumn(pool, "agent_runs", "conversation_id", "VARCHAR(100) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "agent_runs", "goal_spec_json", "LONGTEXT NULL");
  await ensureColumn(pool, "agent_runs", "iteration_no", "INT NOT NULL DEFAULT 1");
  await ensureColumn(pool, "agent_runs", "max_iterations", "INT NOT NULL DEFAULT 6");
  await ensureColumn(pool, "agent_runs", "progress_percent", "INT NOT NULL DEFAULT 0");
  await ensureColumn(pool, "agent_runs", "current_action", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "agent_runs", "stop_reason", "VARCHAR(500) DEFAULT ''");
  await ensureColumn(pool, "agent_runs", "updated_at", "DATETIME(3) NULL");
  await pool.query("ALTER TABLE agent_runs MODIFY summary TEXT NOT NULL, MODIFY current_action TEXT NOT NULL, MODIFY stop_reason TEXT NOT NULL");
  await pool.query("UPDATE agent_runs SET updated_at=created_at WHERE updated_at IS NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_run_steps (
      id VARCHAR(100) PRIMARY KEY,
      step_key VARCHAR(80) NOT NULL DEFAULT '',
      depends_on_json JSON NULL,
      run_id VARCHAR(80) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      tool VARCHAR(100) NOT NULL,
      risk VARCHAR(20) NOT NULL,
      status VARCHAR(30) NOT NULL,
      title VARCHAR(255) NOT NULL,
      input_json JSON NOT NULL,
      result_json JSON NULL,
      error_message VARCHAR(500) DEFAULT '',
      signature VARCHAR(255) NOT NULL,
      input_hash CHAR(64) NOT NULL,
      result_hash CHAR(64) DEFAULT '',
      approval_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_agent_step_run(run_id, created_at),
      INDEX idx_agent_step_owner(owner_id, updated_at),
      INDEX idx_agent_step_status(team_id, status)
    )`);
  await ensureColumn(pool, "agent_run_steps", "step_key", "VARCHAR(80) NOT NULL DEFAULT ''");
  await ensureColumn(pool, "agent_run_steps", "depends_on_json", "JSON NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_run_events (
      id VARCHAR(100) PRIMARY KEY,
      run_id VARCHAR(80) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      event_type VARCHAR(30) NOT NULL,
      message VARCHAR(500) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      INDEX idx_agent_event_run(run_id, created_at),
      INDEX idx_agent_event_owner(owner_id, created_at),
      INDEX idx_agent_event_team(team_id, created_at)
    )`);
  await pool.query("ALTER TABLE agent_run_steps MODIFY error_message TEXT NOT NULL");
  await pool.query("ALTER TABLE agent_run_events MODIFY message TEXT NOT NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_mission_checkpoints (
      id VARCHAR(100) PRIMARY KEY,
      run_id VARCHAR(80) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      iteration_no INT NOT NULL,
      run_status VARCHAR(30) NOT NULL,
      reason VARCHAR(255) NOT NULL,
      state_hash CHAR(64) NOT NULL,
      snapshot_json LONGTEXT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_agent_checkpoint_state(run_id, state_hash),
      INDEX idx_agent_checkpoint_run(run_id, created_at),
      INDEX idx_agent_checkpoint_owner(owner_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_memories (
      id VARCHAR(100) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      memory_type VARCHAR(40) NOT NULL,
      memory_scope VARCHAR(20) NOT NULL,
      subject_id VARCHAR(120) NOT NULL DEFAULT '',
      title VARCHAR(160) NOT NULL,
      content_text TEXT NOT NULL,
      source_type VARCHAR(20) NOT NULL,
      source_id VARCHAR(160) NOT NULL DEFAULT '',
      memory_status VARCHAR(20) NOT NULL,
      confidence_score INT NOT NULL DEFAULT 70,
      expires_at DATETIME(3) NULL,
      last_used_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_agent_memory_owner(owner_id, memory_status, updated_at),
      INDEX idx_agent_memory_team(team_id, memory_status, updated_at),
      INDEX idx_agent_memory_subject(subject_id, memory_status)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_knowledge_documents (
      id VARCHAR(100) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      knowledge_kind VARCHAR(30) NOT NULL,
      knowledge_scope VARCHAR(20) NOT NULL,
      module_name VARCHAR(80) NOT NULL,
      title VARCHAR(160) NOT NULL,
      summary_text VARCHAR(500) NOT NULL,
      content_text TEXT NOT NULL,
      keywords_json JSON NOT NULL,
      roles_json JSON NOT NULL,
      permission_codes_json JSON NOT NULL,
      tool_refs_json JSON NOT NULL,
      success_criteria_json JSON NOT NULL,
      failure_cases_json JSON NOT NULL,
      source_type VARCHAR(30) NOT NULL,
      source_id VARCHAR(160) NOT NULL DEFAULT '',
      knowledge_status VARCHAR(20) NOT NULL,
      trust_level VARCHAR(20) NOT NULL,
      version_label VARCHAR(40) NOT NULL,
      revision_no INT NOT NULL,
      checksum_sha256 CHAR(64) NOT NULL,
      published_by VARCHAR(64) NOT NULL DEFAULT '',
      published_at DATETIME(3) NULL,
      usage_count INT NOT NULL DEFAULT 0,
      last_used_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_agent_knowledge_team(team_id, knowledge_status, module_name),
      INDEX idx_agent_knowledge_owner(owner_id, updated_at),
      INDEX idx_agent_knowledge_source(source_type, source_id)
    )`);
  await ensureColumn(pool, "agent_knowledge_documents", "permission_codes_json", "JSON NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_trigger_rules (
      id VARCHAR(100) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      rule_name VARCHAR(160) NOT NULL,
      event_type VARCHAR(40) NOT NULL,
      trigger_mode VARCHAR(20) NOT NULL,
      rule_status VARCHAR(20) NOT NULL,
      interval_minutes INT NOT NULL,
      threshold_days INT NOT NULL,
      health_below INT NOT NULL,
      max_per_scan INT NOT NULL,
      last_scan_at DATETIME(3) NULL,
      last_triggered_at DATETIME(3) NULL,
      next_scan_at DATETIME(3) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_agent_trigger_owner(owner_id, rule_status, next_scan_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_trigger_events (
      id VARCHAR(100) PRIMARY KEY,
      rule_id VARCHAR(100) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      fact_key CHAR(64) NOT NULL,
      entity_type VARCHAR(30) NOT NULL,
      entity_id VARCHAR(120) NOT NULL,
      event_title VARCHAR(255) NOT NULL,
      event_message TEXT NOT NULL,
      mission_run_id VARCHAR(100) NOT NULL DEFAULT '',
      event_status VARCHAR(30) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_agent_trigger_fact(rule_id, fact_key),
      INDEX idx_agent_trigger_event_owner(owner_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_model_calls (
      id VARCHAR(100) PRIMARY KEY,
      run_id VARCHAR(100) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      purpose VARCHAR(30) NOT NULL,
      config_id VARCHAR(100) NOT NULL,
      provider VARCHAR(50) NOT NULL,
      model_name VARCHAR(160) NOT NULL,
      route_index INT NOT NULL,
      succeeded TINYINT(1) NOT NULL,
      input_tokens INT NOT NULL,
      output_tokens INT NOT NULL,
      estimated_cost_usd DECIMAL(14,6) NOT NULL,
      latency_ms INT NOT NULL,
      error_text VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      INDEX idx_agent_model_owner(owner_id, created_at),
      INDEX idx_agent_model_run(run_id, created_at)
    )`);
  await pool.query("ALTER TABLE agent_model_calls MODIFY error_text TEXT NOT NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS agent_evaluation_runs (
      id VARCHAR(100) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      suite_version VARCHAR(80) NOT NULL,
      passed_count INT NOT NULL,
      total_count INT NOT NULL,
      results_json LONGTEXT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      INDEX idx_agent_evaluation_owner(owner_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS outreach_sequences (
      id VARCHAR(100) PRIMARY KEY,
      mission_run_id VARCHAR(80) NOT NULL DEFAULT '',
      approval_step_id VARCHAR(100) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      entity_type VARCHAR(20) NOT NULL,
      entity_id VARCHAR(120) NOT NULL,
      entity_name VARCHAR(255) NOT NULL,
      recipient VARCHAR(255) NOT NULL,
      channel VARCHAR(30) NOT NULL,
      account_id VARCHAR(120) NOT NULL DEFAULT '',
      sequence_status VARCHAR(30) NOT NULL,
      current_step INT NOT NULL DEFAULT 0,
      max_sends INT NOT NULL,
      steps_json JSON NOT NULL,
      approved_by VARCHAR(64) NOT NULL,
      approved_at DATETIME(3) NOT NULL,
      next_execution_at DATETIME(3) NULL,
      last_sent_at DATETIME(3) NULL,
      stop_reason VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_outreach_sequence_approval(owner_id, approval_step_id),
      INDEX idx_outreach_sequence_due(sequence_status, next_execution_at),
      INDEX idx_outreach_sequence_owner(owner_id, created_at),
      INDEX idx_outreach_sequence_team(team_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_outreach_batches (
      id VARCHAR(100) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      batch_status VARCHAR(30) NOT NULL,
      policy_json JSON NOT NULL,
      items_json JSON NOT NULL,
      counts_total INT NOT NULL DEFAULT 0,
      counts_frozen INT NOT NULL DEFAULT 0,
      counts_skipped INT NOT NULL DEFAULT 0,
      frozen_payload_json JSON NULL,
      frozen_hash VARCHAR(80) NOT NULL DEFAULT '',
      approved_by VARCHAR(64) NOT NULL DEFAULT '',
      approved_at DATETIME(3) NULL,
      pause_reason VARCHAR(500) NOT NULL DEFAULT '',
      next_send_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_prospect_outreach_batch_status(batch_status, next_send_at),
      INDEX idx_prospect_outreach_batch_owner(owner_id, created_at),
      INDEX idx_prospect_outreach_batch_team(team_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_outreach_plans (
      id VARCHAR(100) PRIMARY KEY,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      plan_name VARCHAR(120) NOT NULL,
      plan_status VARCHAR(30) NOT NULL,
      target_json JSON NOT NULL,
      policy_json JSON NOT NULL,
      items_json JSON NOT NULL,
      pause_reason VARCHAR(500) NOT NULL DEFAULT '',
      next_run_at DATETIME(3) NULL,
      last_run_at DATETIME(3) NULL,
      last_message VARCHAR(500) NOT NULL DEFAULT '',
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_prospect_outreach_plan_status(plan_status, next_run_at),
      INDEX idx_prospect_outreach_plan_owner(owner_id, created_at),
      INDEX idx_prospect_outreach_plan_team(team_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS customer_maintenance_watches (
      id VARCHAR(100) PRIMARY KEY,
      mission_run_id VARCHAR(80) NOT NULL DEFAULT '',
      approval_step_id VARCHAR(100) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      watch_name VARCHAR(120) NOT NULL,
      watch_status VARCHAR(30) NOT NULL,
      rules_json JSON NOT NULL,
      next_run_at DATETIME(3) NOT NULL,
      last_run_at DATETIME(3) NULL,
      last_matched_count INT NOT NULL DEFAULT 0,
      last_created_count INT NOT NULL DEFAULT 0,
      last_skipped_count INT NOT NULL DEFAULT 0,
      total_created_count INT NOT NULL DEFAULT 0,
      last_findings_json JSON NOT NULL,
      last_error VARCHAR(500) NOT NULL DEFAULT '',
      approved_by VARCHAR(64) NOT NULL,
      approved_at DATETIME(3) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_customer_maintenance_approval(owner_id, approval_step_id),
      INDEX idx_customer_maintenance_due(watch_status, next_run_at),
      INDEX idx_customer_maintenance_owner(owner_id, created_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sales_distillations (
      id VARCHAR(80) PRIMARY KEY,
      source_user_id VARCHAR(64) NOT NULL,
      source_user_name VARCHAR(120) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      period_days INT NOT NULL,
      metrics_json JSON NOT NULL,
      patterns_json JSON NOT NULL,
      playbook_json JSON NOT NULL,
      coaching_actions_json JSON NOT NULL,
      model_label VARCHAR(160) DEFAULT '',
      status VARCHAR(20) NOT NULL DEFAULT 'draft',
      created_by VARCHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      published_by VARCHAR(64) DEFAULT '',
      published_at DATETIME(3) NULL,
      INDEX idx_sales_distillation_team(team_id, created_at),
      INDEX idx_sales_distillation_source(source_user_id, created_at),
      INDEX idx_sales_distillation_status(team_id, status)
    )`);
  await ensureColumn(pool, "sales_distillations", "training_metadata_json", "JSON NULL");
  await pool.query(`CREATE TABLE IF NOT EXISTS sales_playbook_activations (
      id VARCHAR(100) PRIMARY KEY,
      distillation_id VARCHAR(80) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      activation_status VARCHAR(20) NOT NULL,
      application_count INT NOT NULL DEFAULT 0,
      task_count INT NOT NULL DEFAULT 0,
      last_used_at DATETIME(3) NULL,
      activated_by VARCHAR(64) NOT NULL,
      activated_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_sales_playbook_owner_distillation(owner_id, distillation_id),
      INDEX idx_sales_playbook_owner_status(owner_id, activation_status),
      INDEX idx_sales_playbook_team(team_id, updated_at)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS sales_training_runs (
      id VARCHAR(100) PRIMARY KEY,
      source_user_id VARCHAR(64) NOT NULL,
      team_id VARCHAR(64) NOT NULL,
      created_by VARCHAR(64) NOT NULL,
      training_status VARCHAR(30) NOT NULL,
      version_no INT NOT NULL DEFAULT 1,
      progress INT NOT NULL DEFAULT 0,
      run_json JSON NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      INDEX idx_sales_training_owner(created_by, updated_at),
      INDEX idx_sales_training_source(source_user_id, version_no),
      INDEX idx_sales_training_status(training_status, updated_at),
      INDEX idx_sales_training_team(team_id, updated_at)
    )`);
  await repairAgentJobIdempotencyIntegrity(pool);
  await ensureUniqueIndex(pool, "agent_jobs", "uk_agent_job_idempotency", [
      "team_id",
      "job_type",
      "idempotency_key"
    ]);
  await ensureUniqueIndex(
      pool,
      "agent_jobs",
      "uk_agent_job_queue_bridge_ref",
      ["team_id", "owner_id", "id", "job_type", "parent_job_id"]
    );
  await ensureUniqueIndex(
      pool,
      "agent_jobs",
      "uk_agent_job_execution_ref",
      ["team_id", "owner_id", "id"]
    );
  await pool.query(`ALTER TABLE agent_jobs
      MODIFY COLUMN next_attempt_at DATETIME(3) NULL,
      MODIFY COLUMN started_at DATETIME(3) NULL,
      MODIFY COLUMN finished_at DATETIME(3) NULL,
      MODIFY COLUMN created_at DATETIME(3) NOT NULL`);
  await pool.query(`ALTER TABLE agent_job_idempotency_aliases
      MODIFY COLUMN created_at DATETIME(3) NOT NULL`);
  await ensureUniqueIndex(
      pool,
      "agent_job_idempotency_aliases",
      "uk_agent_job_alias_idempotency",
      ["team_id", "job_type", "idempotency_key"]
    );
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_run_queue_parent_bindings (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      job_type VARCHAR(80) NOT NULL,
      parent_job_id VARCHAR(80) NOT NULL DEFAULT '',
      bridge_version VARCHAR(10) NOT NULL,
      execution_snapshot_hash CHAR(64) NOT NULL,
      binding_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_run_queue_parent_run(team_id, run_id),
      UNIQUE KEY uk_prospect_run_queue_parent_job(team_id, job_id),
      UNIQUE KEY uk_prospect_run_queue_parent_child_ref(
        team_id,
        run_id,
        owner_id,
        job_id
      ),
      CONSTRAINT fk_prospect_run_queue_parent_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_run_queue_parent_job
        FOREIGN KEY (team_id, owner_id, job_id, job_type, parent_job_id)
        REFERENCES agent_jobs(team_id, owner_id, id, job_type, parent_job_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_run_queue_parent_contract
        CHECK (
          job_type = 'prospect.orchestrate'
          AND parent_job_id = ''
          AND bridge_version = 'v1'
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_run_queue_child_bindings (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      job_type VARCHAR(80) NOT NULL,
      parent_job_id VARCHAR(80) NOT NULL,
      bridge_version VARCHAR(10) NOT NULL,
      execution_snapshot_hash CHAR(64) NOT NULL,
      binding_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_run_queue_child_shard(team_id, run_id, shard_id),
      UNIQUE KEY uk_prospect_run_queue_child_job(team_id, job_id),
      CONSTRAINT fk_prospect_run_queue_child_run
        FOREIGN KEY (team_id, run_id)
        REFERENCES prospect_search_runs(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_run_queue_child_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_run_queue_child_parent
        FOREIGN KEY (team_id, run_id, owner_id, parent_job_id)
        REFERENCES prospect_run_queue_parent_bindings(
          team_id,
          run_id,
          owner_id,
          job_id
        )
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_run_queue_child_job
        FOREIGN KEY (team_id, owner_id, job_id, job_type, parent_job_id)
        REFERENCES agent_jobs(team_id, owner_id, id, job_type, parent_job_id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_run_queue_child_contract
        CHECK (
          job_type = 'prospect.provider.fetch'
          AND parent_job_id <> ''
          AND bridge_version = 'v1'
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS search_execution_kernel_state (
      id VARCHAR(80) PRIMARY KEY,
      kernel_epoch BIGINT NOT NULL,
      instance_id VARCHAR(100) NOT NULL,
      started_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      CONSTRAINT chk_search_execution_kernel_epoch
        CHECK (kernel_epoch >= 1)
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_execution_checkpoints (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      run_epoch BIGINT NOT NULL,
      checkpoint_no INT NOT NULL,
      encrypted_cursor MEDIUMTEXT,
      cursor_hash CHAR(64) DEFAULT '',
      page_sequence INT NOT NULL DEFAULT 0,
      total_call_count INT NOT NULL DEFAULT 0,
      checkpoint_call_count INT NOT NULL DEFAULT 0,
      accepted_count INT NOT NULL DEFAULT 0,
      raw_count INT NOT NULL DEFAULT 0,
      invalid_count INT NOT NULL DEFAULT 0,
      duplicate_count INT NOT NULL DEFAULT 0,
      retry_after_at DATETIME(3) NULL,
      last_error_code VARCHAR(80) DEFAULT '',
      last_error_message VARCHAR(500) DEFAULT '',
      partial BOOLEAN NOT NULL DEFAULT FALSE,
      completion_reason VARCHAR(80) DEFAULT '',
      version_no BIGINT NOT NULL,
      created_at DATETIME(3) NOT NULL,
      updated_at DATETIME(3) NOT NULL,
      UNIQUE KEY uk_prospect_execution_checkpoint_shard(
        team_id, run_id, shard_id
      ),
      UNIQUE KEY uk_prospect_execution_checkpoint_id(team_id, id),
      CONSTRAINT fk_prospect_execution_checkpoint_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_execution_checkpoint_job
        FOREIGN KEY (team_id, owner_id, job_id)
        REFERENCES agent_jobs(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_execution_checkpoint_counts
        CHECK (
          run_epoch >= 1
          AND checkpoint_no >= 1
          AND page_sequence >= 0
          AND total_call_count >= 0
          AND checkpoint_call_count BETWEEN 0 AND 3
          AND accepted_count >= 0
          AND raw_count >= 0
          AND invalid_count >= 0
          AND duplicate_count >= 0
          AND version_no >= 1
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_execution_leases (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      kernel_epoch BIGINT NOT NULL,
      run_epoch BIGINT NOT NULL,
      fence_token BIGINT NOT NULL,
      claim_token_hmac CHAR(64) NOT NULL,
      worker_id VARCHAR(100) NOT NULL,
      status VARCHAR(20) NOT NULL,
      claimed_at DATETIME(3) NOT NULL,
      heartbeat_at DATETIME(3) NOT NULL,
      expires_at DATETIME(3) NOT NULL,
      deadline_at DATETIME(3) NOT NULL,
      request_started_at DATETIME(3) NULL,
      released_at DATETIME(3) NULL,
      release_reason VARCHAR(80) DEFAULT '',
      version_no BIGINT NOT NULL,
      active_job_id VARCHAR(80)
        GENERATED ALWAYS AS (
          CASE WHEN status = 'active' THEN job_id ELSE NULL END
        ) STORED,
      active_run_id VARCHAR(80)
        GENERATED ALWAYS AS (
          CASE WHEN status = 'active' THEN run_id ELSE NULL END
        ) STORED,
      UNIQUE KEY uk_prospect_execution_lease_id(team_id, id),
      UNIQUE KEY uk_prospect_execution_active_job(team_id, active_job_id),
      UNIQUE KEY uk_prospect_execution_active_run(team_id, active_run_id),
      UNIQUE KEY uk_prospect_execution_fence(team_id, job_id, fence_token),
      CONSTRAINT fk_prospect_execution_lease_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_execution_lease_job
        FOREIGN KEY (team_id, owner_id, job_id)
        REFERENCES agent_jobs(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_execution_lease_status
        CHECK (status IN ('active','released','expired')),
      CONSTRAINT chk_prospect_execution_lease_fence
        CHECK (
          kernel_epoch >= 1
          AND run_epoch >= 1
          AND fence_token >= 1
          AND version_no >= 1
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_execution_attempts (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      lease_id VARCHAR(90) NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      checkpoint_no INT NOT NULL,
      checkpoint_call_no INT NOT NULL,
      provider_attempt_no INT NOT NULL,
      status VARCHAR(30) NOT NULL,
      request_hash CHAR(64) DEFAULT '',
      response_hash CHAR(64) DEFAULT '',
      error_code VARCHAR(80) DEFAULT '',
      error_message VARCHAR(500) DEFAULT '',
      retryable BOOLEAN NOT NULL DEFAULT FALSE,
      retry_after_at DATETIME(3) NULL,
      usage_json JSON NULL,
      cost_kind VARCHAR(20) NOT NULL,
      cost_amount DECIMAL(18,6) NULL,
      currency VARCHAR(3) DEFAULT '',
      started_at DATETIME(3) NULL,
      finished_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL,
      version_no BIGINT NOT NULL,
      UNIQUE KEY uk_prospect_execution_attempt_lease(team_id, lease_id),
      UNIQUE KEY uk_prospect_execution_attempt_id(team_id, id),
      CONSTRAINT fk_prospect_execution_attempt_lease
        FOREIGN KEY (team_id, lease_id)
        REFERENCES prospect_execution_leases(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_execution_attempt_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_prospect_execution_attempt_job
        FOREIGN KEY (team_id, owner_id, job_id)
        REFERENCES agent_jobs(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_prospect_execution_attempt_status
        CHECK (status IN (
          'claimed','request_started','succeeded','failed',
          'request_outcome_unknown','cancelled_late'
        )),
      CONSTRAINT chk_prospect_execution_attempt_counts
        CHECK (
          checkpoint_no >= 1
          AND checkpoint_call_no BETWEEN 0 AND 3
          AND provider_attempt_no >= 0
          AND version_no >= 1
        ),
      CONSTRAINT chk_prospect_execution_attempt_cost
        CHECK (
          cost_kind IN ('actual','estimated','unknown')
          AND (cost_amount IS NULL OR cost_amount >= 0)
        )
    )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS prospect_provider_request_ledgers (
      id VARCHAR(90) PRIMARY KEY,
      team_id VARCHAR(64) NOT NULL,
      owner_id VARCHAR(64) NOT NULL,
      run_id VARCHAR(80) NOT NULL,
      shard_id VARCHAR(90) NOT NULL,
      job_id VARCHAR(80) NOT NULL,
      origin_attempt_id VARCHAR(90) NOT NULL,
      checkpoint_no INT NOT NULL,
      logical_request_no INT NOT NULL,
      provider_code VARCHAR(80) NOT NULL,
      connection_id VARCHAR(100) NOT NULL,
      connection_revision VARCHAR(100) NOT NULL,
      connection_config_hash CHAR(64) NOT NULL,
      endpoint_code VARCHAR(100) NOT NULL,
      adapter_version VARCHAR(100) NOT NULL,
      contract_version VARCHAR(100) NOT NULL,
      request_schema_version VARCHAR(100) NOT NULL,
      idempotency_key CHAR(64) NOT NULL,
      request_hash CHAR(64) NOT NULL,
      encrypted_request_envelope MEDIUMTEXT,
      request_evidence_ref VARCHAR(500) DEFAULT '',
      status VARCHAR(30) NOT NULL,
      external_request_id VARCHAR(200) NULL,
      dispatch_confirmation_ref VARCHAR(500) DEFAULT '',
      encrypted_response_envelope MEDIUMTEXT,
      response_evidence_ref VARCHAR(500) DEFAULT '',
      response_hash CHAR(64) DEFAULT '',
      raw_response_hash CHAR(64) DEFAULT '',
      normalized_result_hash CHAR(64) DEFAULT '',
      response_accounting_evidence_hash CHAR(64) DEFAULT '',
      http_status INT NULL,
      provider_outcome_code VARCHAR(100) DEFAULT '',
      settlement_kind VARCHAR(40) DEFAULT '',
      settlement_hash CHAR(64) DEFAULT '',
      unknown_reason VARCHAR(500) DEFAULT '',
      error_code VARCHAR(100) DEFAULT '',
      kernel_epoch_at_prepare BIGINT NOT NULL,
      run_epoch_at_prepare BIGINT NOT NULL,
      fence_token_at_prepare BIGINT NOT NULL,
      lease_id_at_prepare VARCHAR(90) NOT NULL,
      prepared_at DATETIME(3) NOT NULL,
      dispatch_started_at DATETIME(3) NULL,
      dispatch_confirmed_at DATETIME(3) NULL,
      response_received_at DATETIME(3) NULL,
      unknown_at DATETIME(3) NULL,
      settled_at DATETIME(3) NULL,
      cancelled_late_at DATETIME(3) NULL,
      updated_at DATETIME(3) NOT NULL,
      version_no BIGINT NOT NULL,
      UNIQUE KEY uk_provider_request_ledger_id(team_id, id),
      UNIQUE KEY uk_provider_request_ledger_key(
        team_id, owner_id, connection_id, endpoint_code, idempotency_key
      ),
      UNIQUE KEY uk_provider_request_ledger_logical(
        team_id, run_id, shard_id, checkpoint_no, logical_request_no
      ),
      UNIQUE KEY uk_provider_request_ledger_external(
        team_id, provider_code, connection_id, endpoint_code, external_request_id
      ),
      CONSTRAINT fk_provider_request_ledger_shard
        FOREIGN KEY (team_id, run_id, shard_id)
        REFERENCES prospect_run_shards(team_id, run_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_ledger_job
        FOREIGN KEY (team_id, owner_id, job_id)
        REFERENCES agent_jobs(team_id, owner_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_ledger_origin_attempt
        FOREIGN KEY (team_id, origin_attempt_id)
        REFERENCES prospect_execution_attempts(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT fk_provider_request_ledger_prepare_lease
        FOREIGN KEY (team_id, lease_id_at_prepare)
        REFERENCES prospect_execution_leases(team_id, id)
        ON UPDATE RESTRICT ON DELETE RESTRICT,
      CONSTRAINT chk_provider_request_ledger_status
        CHECK (status IN (
          'prepared','dispatch_started','dispatch_confirmed',
          'response_received','outcome_unknown','settled','cancelled_late'
        )),
      CONSTRAINT chk_provider_request_ledger_numbers
        CHECK (
          checkpoint_no >= 1
          AND logical_request_no >= 1
          AND kernel_epoch_at_prepare >= 1
          AND run_epoch_at_prepare >= 1
          AND fence_token_at_prepare >= 1
          AND version_no >= 1
          AND (http_status IS NULL OR http_status BETWEEN 100 AND 599)
        )
    )`);
}
