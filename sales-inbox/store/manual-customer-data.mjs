// Called inside the customer DELETE transaction. Keep immutable audit trails,
// source revocations, quotas and M1 ledgers under their own retention rules.
export function clearManualCustomerData(db, id) {
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(row => row.name));
  // Independent outbox, including the only surviving copy of late Feishu receipts.
  tables.delete('manual_table_deletions');
  function remove(table, predicate = 'customer_id = ?') {
    if (tables.has(table)) db.prepare(`DELETE FROM ${table} WHERE ${predicate}`).run(id);
  }
  if (tables.has('phone_recordings')) {
    for (const table of ['audio_transcript_versions', 'audio_doubao_tasks'])
      remove(table, 'recording_id IN (SELECT recording_id FROM phone_recordings WHERE customer_id=?)');
  }
  if (tables.has('evidence_messages'))
    remove('screenshot_evidence_media', 'evidence_id IN (SELECT id FROM evidence_messages WHERE customer_id=?)');
  if (tables.has('redline_alerts'))
    remove('redline_alert_cards', 'alert_id IN (SELECT id FROM redline_alerts WHERE customer_id=?)');
  for (const table of ['redline_alerts', 'redline_pending_scans', 'screenshot_image_index', 'screenshot_jobs',
    'pending_screenshot_batches', 'confirmed_screenshot_batches', 'evidence_messages',
    'audio_transcription_jobs', 'phone_recordings', 'handoff_packets', 'customer_dispositions',
    'sales_customer_dispositions', 'customer_view_audit', 'sales_playbook_source_cursors']) remove(table);
  for (const table of ['call_position_history', 'call_positions', 'speaker_reviews', 'transcript_materials'])
    remove(table, 'customer=?');
  remove('customer_dossier_jobs', 'lead=?');
  remove('customer_dossier_jobs', "lead='@facts:'||?");
  remove('employee_chat_projection_repairs', 'lead=?');
  if (!tables.has('documents')) return;
  // Match the customer component only. Request IDs and user-entered text may
  // themselves contain another customer's ID.
  db.prepare(`DELETE FROM documents WHERE
    (namespace IN ('manual-customer-notices','customer-followup','customer-dossiers','customer-long-term-facts',
      'sales-grade-suggestions','chat-grades','chat-workspace') AND key=$id)
    OR (namespace IN ('customer-master-sync','customer-dossier-sync') AND (key=$id OR key GLOB '*:'||$id))
    OR (namespace IN ('communication-reviews','appointment-reviews','diagnosis-reviews')
      AND (key=$id OR key GLOB '????-??-??|'||$id))
    OR (namespace IN ('customer-followup-bindings','customer-followup-versions','customer-followup-create-claims')
      AND (key=$id OR key GLOB $id||'|*'))
    OR (namespace IN ('manual-customer-receipts','customer-deals','customer-followup-tasks','customer-followup-outbox',
      'profile-correction-receipts','a-followup-requests-v1') AND body->>'$.customerId'=$id)
    OR (namespace IN ('a-followup-plans-v1','a-followup-preferences-v1','quick-note-receipts','disposition-receipts')
      AND (key=$id OR CASE WHEN json_valid(key) THEN json_extract(key,'$[2]')=$id END))
    OR (namespace IN ('mobile-deal-receipts','mobile-deal-revoke-receipts','daily-deal-receipts','daily-deal-revoke-receipts')
      AND CASE WHEN json_valid(key) THEN json_extract(key,'$[0]')=$id END)`).run({ $id: id });
}
