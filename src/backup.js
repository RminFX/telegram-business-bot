export const backupTables = Object.freeze([
  "settings", "branches", "branch_staff", "services", "therapists", "requests", "customer_sessions", "setup_drafts",
  "package_products", "package_orders", "purchased_packages", "package_members", "package_invitations", "package_redemptions", "package_redemption_corrections", "package_member_changes",
  "gift_products", "gift_orders", "gift_cards", "purchase_payments", "service_payments", "service_payment_corrections",
  "appointment_events", "therapist_assignments", "travel_quotes", "notification_outbox",
]);

export async function createBackup(database, now = Date.now()) {
  const results = await database.batch(backupTables.map((table) => database.prepare(`SELECT * FROM ${table} LIMIT 5001`)));
  if (results.length !== backupTables.length || results.some((result) => !Array.isArray(result.results) || result.results.length > 5000)) throw new Error("Backup exceeds row limit");
  const data = Object.fromEntries(backupTables.map((table, index) => [table, results[index].results]));
  const document = JSON.stringify({ format: "massage-assistant-backup", version: 1, schema: "0042_setup_business", created_at: new Date(now).toISOString(), data });
  if (new TextEncoder().encode(document).byteLength > 5 * 1024 * 1024) throw new Error("Backup exceeds size limit");
  return document;
}
