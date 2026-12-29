# TallyWeb ↔ FSS MySQL Integration Test Report

**Verdict: `PASS`**

## 1. Test Environment
- **Database**: `tallyweb_fss_integration_test` on `127.0.0.1:3306` (disposable local MySQL database, initialized from `FSS-Tally-Connector/database/customer/001_customer_schema.sql` + `account_groups`).
- **Remote Database Confirmation**: No connection was made to `srv465.hstgr.io` or any production/Hostinger database.
- **No credentials or API keys** are printed in this report.

## 2. Outbound Payload Compatibility
- Verified `FSS.CustomerData.API` (`GET /v1/sync/pull/masters`, `GET /v1/sync/pull/vouchers`, `POST /v1/sync/acknowledge`) against TallyWeb's `export_queue` rows:
  - `MASTER` payload includes `guid`, `integrationId` (`ledger-<id>`), `companyId`, `name`, `parent`, `openingBalance` (signed), `openingType`, `gstin`, `email`, `phone`.
  - `VOUCHER` payload includes `guid`, `integrationId` (`voucher-<id>`), `companyId`, `voucherNumber`, `voucherType`, `date`, `partyName`, `narration`, `amount`, and `entries` (`ledgerName`, `entryType`, `isDeemedPositive`, `amount`).

## 3. Unit Test Results (`tests/outboundQueue.test.js`)
- **5/5 passed**:
  - Atomic ledger + `export_queue` commit with signed `Cr` balance
  - Ledger transaction rollback on `export_queue` failure
  - Atomic voucher + multiple `voucher_entries` + `export_queue` commit with `Dr`/`Cr` (`isDeemedPositive` `1`/`0`)
  - Voucher transaction rollback on `voucher_entries` failure
  - Voucher transaction rollback on `export_queue` failure

## 4. Real MySQL & API Integration Test Results
- **7/7 integration checks passed** against `tallyweb_fss_integration_test`:
  1. `TallyWeb /api/health` connected to `tallyweb_fss_integration_test`.
  2. `POST /api/ledgers` created 2 ledgers in `ledgers` and 2 `PENDING` `MASTER` rows in `export_queue`.
  3. `POST /api/vouchers` created 1 voucher in `vouchers`, 2 entries in `voucher_entries`, and 1 `PENDING` `VOUCHER` row in `export_queue`.
  4. `FSS.CustomerData.API /health` enforced auth (`401` without key, `200` with key).
  5. `GET /v1/sync/pull/masters` and `GET /v1/sync/pull/vouchers` pulled the exact 2 `MASTER` and 1 `VOUCHER` rows created by TallyWeb.
  6. `POST /v1/sync/acknowledge` (`EXPORTED`) updated all 3 `export_queue` rows to `EXPORTED`.
  7. `POST /v1/sync/acknowledge` (`FAILED`) updated status to `FAILED` and incremented `retry_count` to `1`.

## 5. Remaining Blockers
- None for the MySQL & API integration layer. Live TallyPrime desktop import testing is the next step.
