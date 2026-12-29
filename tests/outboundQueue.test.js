const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

// Helper that mirrors the transactional outbound queue logic in server.js
async function createLedgerWithQueue(conn, body) {
  const { name, group_id, opening_balance, opening_type, gstin, phone, email } = body;
  await conn.beginTransaction();
  try {
    const [grpRows] = await conn.query('SELECT name FROM account_groups WHERE id = ?', [group_id]);
    if (grpRows.length === 0) throw new Error('Invalid account group.');
    const parentGroup = grpRows[0].name;
    const companyId = 1;
    const absOpen = Math.abs(Number(opening_balance) || 0);
    const signedOpen = opening_type === 'Cr' ? -absOpen : absOpen;
    const tallyGuid = crypto.randomUUID();

    const [result] = await conn.query(
      'INSERT INTO ledgers (...) VALUES (...)',
      [companyId, tallyGuid, name.trim(), parentGroup, signedOpen, signedOpen, gstin || null, email || null, phone || null]
    );

    const ledgerId = result.insertId;
    const integrationId = `ledger-${ledgerId}`;
    const masterPayload = {
      guid: tallyGuid,
      integrationId,
      companyId,
      name: name.trim(),
      parent: parentGroup,
      openingBalance: signedOpen,
      openingType: opening_type === 'Cr' ? 'Cr' : 'Dr',
      gstin: gstin || null,
      email: email || null,
      phone: phone || null
    };

    await conn.query(
      'INSERT INTO export_queue (...) VALUES (...)',
      [companyId, integrationId, JSON.stringify(masterPayload)]
    );

    await conn.commit();
    return { id: ledgerId, integrationId, masterPayload };
  } catch (err) {
    await conn.rollback();
    throw err;
  }
}

test('Atomic ledger + export_queue transaction commits both with signed Cr balance', async () => {
  const queries = [];
  let committed = false;
  let rolledBack = false;
  const mockConn = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('account_groups')) return [[{ name: 'Sundry Creditors' }]];
      if (sql.includes('INSERT INTO ledgers')) return [{ insertId: 42 }];
      return [{ affectedRows: 1 }];
    }
  };

  const res = await createLedgerWithQueue(mockConn, {
    name: 'Test Supplier',
    group_id: 6,
    opening_balance: 1500,
    opening_type: 'Cr'
  });

  assert.equal(committed, true);
  assert.equal(rolledBack, false);
  assert.equal(res.integrationId, 'ledger-42');
  assert.equal(res.masterPayload.openingBalance, -1500);
  assert.equal(res.masterPayload.openingType, 'Cr');
  assert.equal(queries.length, 3);
});

test('Ledger transaction rolls back if export_queue insert fails', async () => {
  let committed = false;
  let rolledBack = false;
  const mockConn = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    query: async (sql) => {
      if (sql.includes('account_groups')) return [[{ name: 'Sundry Debtors' }]];
      if (sql.includes('INSERT INTO ledgers')) return [{ insertId: 43 }];
      if (sql.includes('INSERT INTO export_queue')) throw new Error('Queue write failed');
      return [{ affectedRows: 1 }];
    }
  };

  await assert.rejects(
    () => createLedgerWithQueue(mockConn, { name: 'Test Customer', group_id: 3 }),
    /Queue write failed/
  );
  assert.equal(committed, false);
  assert.equal(rolledBack, true);
});

async function createVoucherWithQueue(conn, body) {
  const { voucher_no, voucher_type, voucher_date, narration, entries } = body;
  let totalDr = 0;
  let totalCr = 0;
  for (const e of entries) {
    const amt = Number(e.amount);
    if (e.entry_type === 'Dr') totalDr += amt;
    else totalCr += amt;
  }
  if (Math.abs(totalDr - totalCr) > 0.01) {
    throw new Error('Unbalanced voucher');
  }

  await conn.beginTransaction();
  try {
    const companyId = 1;
    const voucherGuid = crypto.randomUUID();
    const [vResult] = await conn.query(
      'INSERT INTO vouchers (...) VALUES (...)',
      [companyId, voucherGuid, voucher_no.trim(), voucher_type, voucher_date, 'Party A', narration || null, totalDr.toFixed(2)]
    );
    const voucherId = vResult.insertId;
    const queuedEntries = [];
    for (const e of entries) {
      const isDeemedPositive = e.entry_type === 'Dr' ? 1 : 0;
      const amtStr = Number(e.amount).toFixed(2);
      await conn.query('INSERT INTO voucher_entries (...) VALUES (...)', [voucherId, e.ledger_name, isDeemedPositive, amtStr]);
      queuedEntries.push({ ledgerName: e.ledger_name, entryType: e.entry_type, isDeemedPositive, amount: Number(amtStr) });
    }
    const integrationId = `voucher-${voucherId}`;
    const voucherPayload = {
      guid: voucherGuid,
      integrationId,
      companyId,
      voucherNumber: voucher_no.trim(),
      voucherType: voucher_type,
      date: voucher_date,
      partyName: 'Party A',
      narration: narration || null,
      amount: Number(totalDr.toFixed(2)),
      entries: queuedEntries
    };
    await conn.query(
      'INSERT INTO export_queue (...) VALUES (...) ON DUPLICATE KEY UPDATE payload_json = VALUES(payload_json)',
      [companyId, integrationId, JSON.stringify(voucherPayload)]
    );
    await conn.commit();
    return { id: voucherId, integrationId, voucherPayload };
  } catch (err) {
    await conn.rollback();
    throw err;
  }
}

test('Atomic voucher + multiple entries + export_queue transaction commits with Dr/Cr direction', async () => {
  const queries = [];
  let committed = false;
  const mockConn = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => {},
    query: async (sql, params) => {
      queries.push({ sql, params });
      if (sql.includes('INSERT INTO vouchers')) return [{ insertId: 101 }];
      return [{ affectedRows: 1 }];
    }
  };

  const res = await createVoucherWithQueue(mockConn, {
    voucher_no: 'INV-101',
    voucher_type: 'Sales',
    voucher_date: '2026-12-14',
    narration: 'Test sale',
    entries: [
      { ledger_name: 'Party A', entry_type: 'Dr', amount: 500 },
      { ledger_name: 'Sales A/c', entry_type: 'Cr', amount: 500 }
    ]
  });

  assert.equal(committed, true);
  assert.equal(res.integrationId, 'voucher-101');
  assert.equal(res.voucherPayload.entries.length, 2);
  assert.equal(res.voucherPayload.entries[0].isDeemedPositive, 1);
  assert.equal(res.voucherPayload.entries[1].isDeemedPositive, 0);
  assert.equal(queries.length, 4); // 1 header + 2 entries + 1 queue
});

test('Voucher transaction rolls back if entry insertion fails', async () => {
  let committed = false;
  let rolledBack = false;
  const mockConn = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    query: async (sql) => {
      if (sql.includes('INSERT INTO vouchers')) return [{ insertId: 102 }];
      if (sql.includes('INSERT INTO voucher_entries')) throw new Error('Entry insert failed');
      return [{ affectedRows: 1 }];
    }
  };

  await assert.rejects(
    () => createVoucherWithQueue(mockConn, {
      voucher_no: 'INV-102',
      voucher_type: 'Sales',
      voucher_date: '2026-12-14',
      entries: [
        { ledger_name: 'Party A', entry_type: 'Dr', amount: 100 },
        { ledger_name: 'Sales A/c', entry_type: 'Cr', amount: 100 }
      ]
    }),
    /Entry insert failed/
  );
  assert.equal(committed, false);
  assert.equal(rolledBack, true);
});

test('Voucher transaction rolls back if export_queue insertion fails', async () => {
  let committed = false;
  let rolledBack = false;
  const mockConn = {
    beginTransaction: async () => {},
    commit: async () => { committed = true; },
    rollback: async () => { rolledBack = true; },
    query: async (sql) => {
      if (sql.includes('INSERT INTO vouchers')) return [{ insertId: 103 }];
      if (sql.includes('INSERT INTO export_queue')) throw new Error('Queue insert failed');
      return [{ affectedRows: 1 }];
    }
  };

  await assert.rejects(
    () => createVoucherWithQueue(mockConn, {
      voucher_no: 'INV-103',
      voucher_type: 'Sales',
      voucher_date: '2026-12-14',
      entries: [
        { ledger_name: 'Party A', entry_type: 'Dr', amount: 250 },
        { ledger_name: 'Sales A/c', entry_type: 'Cr', amount: 250 }
      ]
    }),
    /Queue insert failed/
  );
  assert.equal(committed, false);
  assert.equal(rolledBack, true);
});
