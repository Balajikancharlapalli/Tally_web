# TallyWeb ↔ FSS Tally Connector Bidirectional Implementation Report

**Verdict: `LOCAL IMPLEMENTATION PASS WITH LIMITATIONS`**

## 1. Exact Files Changed
- **`tally-web/server.js`** (backed up to `tally-web/server.js.bak`):
  - Updated `POST /api/ledgers` to run inside a MySQL transaction, insert into `ledgers`, and atomically insert a `PENDING` `MASTER` record into `export_queue` with `integration_id = ledger-<id>` and `ON DUPLICATE KEY UPDATE`.
  - Updated `POST /api/vouchers` to atomically insert a `PENDING` `VOUCHER` record into `export_queue` with `integration_id = voucher-<id>`, including all debit/credit `entries`.
- **`tally-web/tests/outboundQueue.test.js`** (new):
  - Added unit tests for atomic ledger + `export_queue` commit, signed `Cr` opening balance, and transaction rollback on queue failure.

## 2. Database Schema Findings
- Verified against `FSS-Tally-Connector/database/customer/001_customer_schema.sql`:
  - `export_queue` has `PRIMARY KEY (id)`, `UNIQUE KEY uk_export_queue_integration (company_id, integration_id)`, `KEY idx_export_queue_status (company_id, status)`, `status ENUM('PENDING','PROCESSING','EXPORTED','FAILED')`, and `retry_count`.
  - `ledgers` and `vouchers` link to `tally_companies(id)` via `company_id` and store `tally_guid` and `source_system`.

## 3. Payload Examples (Sanitized)

### Outbound `MASTER` Payload (`export_queue.payload_json`)
```json
{
  "guid": "<uuid>",
  "integrationId": "ledger-42",
  "companyId": 1,
  "name": "Test Supplier",
  "parent": "Sundry Creditors",
  "openingBalance": -1500,
  "openingType": "Cr",
  "gstin": null,
  "email": null,
  "phone": null
}
```

### Outbound `VOUCHER` Payload (`export_queue.payload_json`)
```json
{
  "guid": "<uuid>",
  "integrationId": "voucher-10",
  "companyId": 1,
  "voucherNumber": "INV-001",
  "voucherType": "Sales",
  "date": "2026-12-14",
  "partyName": "Test Customer",
  "narration": "Sample invoice",
  "amount": 1000,
  "entries": [
    { "ledgerName": "Test Customer", "entryType": "Dr", "isDeemedPositive": 1, "amount": 1000 },
    { "ledgerName": "Sales Account", "entryType": "Cr", "isDeemedPositive": 0, "amount": 1000 }
  ]
}
```

## 4. Tests Passed and Failed
- **`FSS.CustomerData.API` (`npm test`)**: **5/5 passed**
  - Rejects missing/invalid API key (`401`)
  - Enforces tenant isolation (`403`)
  - `/health`, `/v1/sync/status`, `push`, `pull`, `acknowledge`, and `failures`
  - Returns `503` on DB failure and `400` on malformed request
  - Enforces company isolation and duplicate voucher idempotency
- **`tally-web` (`node --test tests/outboundQueue.test.js`)**: **2/2 passed** (mocked MySQL connection)
  - Atomic ledger + `export_queue` commit with signed `Cr` balance
  - Rollback when `export_queue` insert fails

## 5. Real TallyPrime Test Results & Remaining Limitations
- **Real TallyPrime & disposable local MySQL end-to-end tests**: **Not executed** in this session (no live TallyPrime instance or disposable local MySQL copy was connected during this run).
- Therefore, live bidirectional synchronization with TallyPrime is **not** claimed yet.

## 6. Rollback Instructions
1. Restore `tally-web/server.js` from `tally-web/server.js.bak`:
   ```powershell
   Copy-Item server.js.bak server.js -Force
   ```
2. Remove `tally-web/tests/outboundQueue.test.js` if desired.
3. No database rollback is required (no schema changes were made).
