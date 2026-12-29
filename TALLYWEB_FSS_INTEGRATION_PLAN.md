# TallyWeb ↔ FSS Tally Connector Integration Plan

## 1. Actual Database Schema (Verified Live)

The live MySQL database (`u588459601_tally` on `srv465.hstgr.io:3306`) already contains the full Tally-compatible schema alongside `account_groups`. Key tables used by TallyWeb and FSS Tally Connector:

- **`tally_companies`**: `id`, `company_guid` (UNI), `company_name`, `formal_name`, `tally_version`, `books_from`, `starting_from`, `gstin`, `state_name`, `country_name`, `currency_symbol`, `last_alter_id`, `created_at`, `updated_at`
- **`account_groups`**: `id` (PRI), `name` (UNI), `nature` (`Assets | Liabilities | Income | Expenses`) — 14 default groups seeded
- **`groups`**: `id`, `company_id`, `tally_guid`, `name`, `parent_name`, `is_revenue`, `is_deemed_positive`, `alter_id`, `source_system`, `created_at`, `updated_at`
- **`ledgers`**: `id`, `company_id`, `tally_guid`, `name`, `alias`, `parent_group`, `opening_balance` (`decimal(18,4)`), `closing_balance` (`decimal(18,4)`), `gstin`, `gst_registration_type`, `pan`, `state_name`, `email`, `phone`, `alter_id`, `source_system`, `created_at`, `updated_at`
- **`vouchers`**: `id`, `company_id`, `tally_guid`, `master_id`, `alter_id`, `voucher_number`, `voucher_type`, `voucher_date`, `reference_number`, `party_ledger_name`, `narration`, `total_amount` (`decimal(18,4)`), `is_cancelled`, `is_optional`, `source_system`, `source_record_id`, `created_at`, `updated_at`
- **`voucher_entries`**: `id`, `voucher_id`, `ledger_name`, `is_deemed_positive` (`tinyint(1)`), `amount` (`decimal(18,4)`), `cost_centre_name`, `bill_allocations_json`
- **`export_queue`**: `id`, `company_id`, `integration_id`, `record_type` (`MASTER | VOUCHER`), `payload_json`, `status` (`PENDING | PROCESSING | EXPORTED | FAILED`), `error_code`, `error_message`, `retry_count`
- **`sync_jobs`**, **`sync_records`**, **`sync_conflicts`**, **`error_logs`**

> Note: `init-db.js` reflects an older local-only schema and does **not** match the live database. No migrations or destructive SQL are needed.

---

## 2. Actual Existing API Routes

### TallyWeb (`tally-web/server.js`)
- `GET /api/health` — DB connectivity check
- `GET /api/groups` — Lists `account_groups` ordered by `nature, name`
- `GET /api/ledgers` — Lists `ledgers` joined with `account_groups` and `voucher_entries` to compute `current_balance` and `current_type`
- `POST /api/ledgers` — Creates a ledger in `ledgers`
- `DELETE /api/ledgers/:id` — Deletes a ledger by `id`
- `GET /api/vouchers` — Lists `vouchers` with nested `voucher_entries`
- `POST /api/vouchers` — Validates double-entry (`Dr == Cr`) and inserts into `vouchers` + `voucher_entries`
- `DELETE /api/vouchers/:id` — Deletes a voucher by `id`
- `GET /api/summary` — Returns `ledgerCount`, `voucherCount`, `totalVolume`

### FSS Customer Data API (`FSS-Tally-Connector/src/Cloud/FSS.CustomerData.API/src/app.js`)
- `GET /health` — Authenticated DB health check
- `GET /v1/sync/status` — Returns `{ status: 'IDLE', version: '1.0.0' }`
- `POST /v1/sync/push/masters` — Upserts `tally_companies` and `ledgers` from TallyPrime; logs `sync_jobs`
- `POST /v1/sync/push/vouchers` — Upserts `tally_companies` and `vouchers` from TallyPrime; logs `sync_jobs`
- `POST /v1/sync/push/reports` — Upserts `tally_companies` for report pushes
- `POST /v1/sync/queue` — Queues a `MASTER` or `VOUCHER` in `export_queue`
- `GET /v1/sync/pull/masters` — Pulls `PENDING` `MASTER` items from `export_queue` (marks `PROCESSING`)
- `GET /v1/sync/pull/vouchers` — Pulls `PENDING` `VOUCHER` items from `export_queue` (marks `PROCESSING`)
- `POST /v1/sync/acknowledge` — Updates `export_queue` status to `EXPORTED` or `FAILED`
- `POST /v1/sync/failures` — Logs errors to `error_logs`

---

## 3. Exact Source-to-Tally Field Mappings

| Concept | TallyWeb (`server.js`) | Live MySQL (`u588459601_tally`) | FSS Connector / TallyPrime |
| :--- | :--- | :--- | :--- |
| **Account Group** | `group_id` → `account_groups.name` | `ledgers.parent_group` | `l.parent` |
| **Ledger Name** | `name` | `ledgers.name` | `l.name` |
| **Ledger GUID** | Generated UUID (`crypto.randomUUID()`) | `ledgers.tally_guid` | `l.guid` |
| **Opening Balance** | `opening_balance` + `opening_type` (`Dr`/`Cr`) | `ledgers.opening_balance` (signed: `+` Dr, `-` Cr) | `l.openingBalance` |
| **Voucher Number** | `voucher_no` | `vouchers.voucher_number` | `v.voucherNumber` |
| **Voucher Type** | `voucher_type` | `vouchers.voucher_type` | `v.voucherType` |
| **Voucher Date** | `voucher_date` (`YYYY-MM-DD`) | `vouchers.voucher_date` | `v.date` |
| **Voucher GUID** | Generated UUID (`crypto.randomUUID()`) | `vouchers.tally_guid` | `v.guid` |
| **Voucher Amount** | `totalDr` | `vouchers.total_amount` | `v.amount` |
| **Voucher Entries** | `entries[{ ledger_id, entry_type, amount }]` | `voucher_entries (ledger_name, is_deemed_positive, amount)` | `is_deemed_positive`: `1` = `Dr`, `0` = `Cr` |
| **Company ID** | `getDefaultCompanyId()` | `tally_companies.id` | `companyGuid` / `companyName` |
| **Duplicate Prevention** | `tally_guid` / `integration_id` | `ON DUPLICATE KEY UPDATE` on `tally_guid` & `export_queue.integration_id` | `integrationId` (`ledger-<id>`, `voucher-<id>`) |
| **Sync Status / Ack** | N/A (to be added on `POST`) | `export_queue.status` (`PENDING` → `PROCESSING` → `EXPORTED`/`FAILED`) | `POST /v1/sync/acknowledge` |

---

## 4. Exact Bidirectional Synchronization Flow

1. **TallyWeb → TallyPrime (Outbound)**:
   - User creates a ledger (`POST /api/ledgers`) or voucher (`POST /api/vouchers`) in TallyWeb.
   - `server.js` inserts the record into `ledgers` or `vouchers` + `voucher_entries` with `source_system = 'tally-web'`.
   - In the same transaction, `server.js` inserts a `PENDING` row into `export_queue` with `integration_id` (`ledger-<id>` or `voucher-<id>`), `record_type` (`MASTER` or `VOUCHER`), and `payload_json`.
   - FSS Desktop Connector polls `GET /v1/sync/pull/masters` and `GET /v1/sync/pull/vouchers`, imports them into TallyPrime, and calls `POST /v1/sync/acknowledge` to mark them `EXPORTED` (or `FAILED`).

2. **TallyPrime → TallyWeb (Inbound)**:
   - FSS Desktop Connector pushes masters (`POST /v1/sync/push/masters`) and vouchers (`POST /v1/sync/push/vouchers`).
   - `FSS.CustomerData.API` (or the mounted `/v1` router) upserts `tally_companies`, `ledgers`, and `vouchers` directly into `u588459601_tally` and logs to `sync_jobs`.
   - TallyWeb immediately reads those records from `ledgers` and `vouchers` on the next `GET /api/ledgers` or `GET /api/vouchers`.

---

## 5. Recommended Architecture & Files to Modify

**Recommended Architecture**: Run `FSS.CustomerData.API` (or mount its `/v1` routes) directly against the **same** `u588459601_tally` MySQL database, and update `tally-web/server.js` to enqueue `export_queue` rows on `POST /api/ledgers` and `POST /api/vouchers`.

- **`tally-web/server.js`**: Add `export_queue` insertion inside `POST /api/ledgers` and `POST /api/vouchers` transactions.
- **`FSS-Tally-Connector/src/Cloud/FSS.CustomerData.API/.env`**: Point `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` to `u588459601_tally`, and set `CUSTOMER_API_KEY`.
- **`FSS-Tally-Connector` Desktop Config**: Set `CustomerApiConfig.BaseUrl` to the Customer Data API URL, `AuthType = Bearer` (or `ApiKeyHeader`), and `Credential` to `CUSTOMER_API_KEY`.

---

## 6. Required Database Changes

**None.** All required tables (`tally_companies`, `account_groups`, `ledgers`, `vouchers`, `voucher_entries`, `export_queue`, `sync_jobs`, `error_logs`) already exist in `u588459601_tally`.

---

## 7. Security Design

- **API Key Authentication**: `createCustomerAuthMiddleware` validates `Authorization: Bearer <key>` or `x-api-key` using `crypto.timingSafeEqual`.
- **Tenant / Company Isolation**: Optional `x-tenant-id` and `x-company-id` headers validated against `allowedTenantId` / `allowedCompanyId`.
- **Secrets**: Stored exclusively in `.env` (never committed or logged).
- **HTTPS**: `CustomerDataApiClient` enforces HTTPS for non-loopback URLs (`RequireHttps = true`) and disables auto-redirects to prevent credential leakage.

---

## 8. Local Testing Procedure

1. Start `tally-web` (`npm start` on port `3000`).
2. Start `FSS.CustomerData.API` pointing to the same database (e.g., port `4000`).
3. Create a ledger in TallyWeb → verify a `PENDING` `MASTER` row appears in `export_queue`.
4. Call `GET /v1/sync/pull/masters` with `x-api-key` → verify it returns the item and sets `PROCESSING`.
5. Call `POST /v1/sync/acknowledge` → verify `export_queue.status` becomes `EXPORTED`.
6. Call `POST /v1/sync/push/vouchers` → verify the voucher appears in TallyWeb's `GET /api/vouchers`.

---

## 9. Rollback Plan

- Revert `tally-web/server.js` (remove the `export_queue` insert blocks).
- Stop `FSS.CustomerData.API`.
- No database schema rollback is needed because no tables or columns were altered.
