const API = '/api';
let allLedgers = [];

// Navigation
document.querySelectorAll('.nav-btn').forEach((btn) => {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
});

function switchTab(tab) {
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
  const titles = {
    dashboard: 'Dashboard',
    ledgers: 'Ledgers',
    vouchers: 'Vouchers',
    daybook: 'Day Book'
  };
  document.getElementById('pageTitle').textContent = titles[tab] || 'Dashboard';
}

function showToast(message, type = 'success') {
  const toast = document.getElementById('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`;
  setTimeout(() => {
    toast.className = 'toast hidden';
  }, 4000);
}

async function checkHealth() {
  const el = document.getElementById('dbStatus');
  try {
    const res = await fetch(`${API}/health`);
    const data = await res.json();
    if (res.ok) {
      el.className = 'db-status ok';
      el.innerHTML = `<span class="dot"></span><span>DB: ${data.database}</span>`;
    } else {
      throw new Error(data.message);
    }
  } catch (err) {
    el.className = 'db-status err';
    el.innerHTML = `<span class="dot"></span><span>DB Disconnected</span>`;
  }
}

async function loadGroups() {
  const res = await fetch(`${API}/groups`);
  const groups = await res.json();
  const select = document.getElementById('ledgerGroup');
  select.innerHTML = groups
    .map((g) => `<option value="${g.id}">${g.name} (${g.nature})</option>`)
    .join('');
}

async function loadLedgers() {
  const res = await fetch(`${API}/ledgers`);
  allLedgers = await res.json();

  const tbody = document.getElementById('ledgersBody');
  tbody.innerHTML = allLedgers
    .map(
      (l) => `
      <tr>
        <td><strong>${l.name}</strong></td>
        <td>${l.group_name}</td>
        <td class="text-right">₹${Number(l.current_balance).toLocaleString('en-IN', { minimumFractionDigits: 2 })} ${l.current_type}</td>
        <td><button class="btn btn-danger" onclick="deleteLedger(${l.id})">Delete</button></td>
      </tr>`
    )
    .join('');

  refreshEntryLedgerDropdowns();
}

async function loadVouchers() {
  const res = await fetch(`${API}/vouchers`);
  const vouchers = await res.json();

  const recentBody = document.getElementById('recentVouchersBody');
  recentBody.innerHTML = vouchers
    .slice(0, 8)
    .map((v) => {
      const particulars = v.entries.map((e) => `${e.entry_type}: ${e.ledger_name}`).join(' | ');
      return `
        <tr>
          <td>${v.voucher_date.slice(0, 10)}</td>
          <td><strong>${v.voucher_no}</strong></td>
          <td><span class="badge badge-type">${v.voucher_type}</span></td>
          <td>${particulars}</td>
          <td class="text-right">₹${Number(v.total_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
        </tr>`;
    })
    .join('');

  const daybookBody = document.getElementById('daybookBody');
  daybookBody.innerHTML = vouchers
    .map((v) => {
      const entriesHtml = v.entries
        .map((e) => `<div><strong>${e.entry_type}</strong> ${e.ledger_name}: ₹${Number(e.amount).toFixed(2)}</div>`)
        .join('');
      return `
        <tr>
          <td>${v.voucher_date.slice(0, 10)}</td>
          <td><strong>${v.voucher_no}</strong></td>
          <td><span class="badge badge-type">${v.voucher_type}</span></td>
          <td>${entriesHtml}</td>
          <td>${v.narration || '-'}</td>
          <td class="text-right">₹${Number(v.total_amount).toLocaleString('en-IN', { minimumFractionDigits: 2 })}</td>
          <td><button class="btn btn-danger" onclick="deleteVoucher(${v.id})">Delete</button></td>
        </tr>`;
    })
    .join('');
}

async function loadSummary() {
  const res = await fetch(`${API}/summary`);
  const data = await res.json();
  document.getElementById('statLedgers').textContent = data.ledgerCount ?? 0;
  document.getElementById('statVouchers').textContent = data.voucherCount ?? 0;
  document.getElementById('statVolume').textContent = `₹${Number(data.totalVolume || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
}

// Ledger Form
document.getElementById('ledgerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const payload = {
    name: document.getElementById('ledgerName').value,
    group_id: document.getElementById('ledgerGroup').value,
    opening_balance: document.getElementById('ledgerOpening').value,
    opening_type: document.getElementById('ledgerOpeningType').value,
    gstin: document.getElementById('ledgerGstin').value,
    phone: document.getElementById('ledgerPhone').value,
    email: document.getElementById('ledgerEmail').value,
    address: document.getElementById('ledgerAddress').value
  };

  const res = await fetch(`${API}/ledgers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    showToast('Ledger created successfully!');
    e.target.reset();
    await refreshAll();
  } else {
    showToast(data.error || 'Failed to create ledger', 'error');
  }
});

async function deleteLedger(id) {
  if (!confirm('Delete this ledger?')) return;
  const res = await fetch(`${API}/ledgers/${id}`, { method: 'DELETE' });
  const data = await res.json();
  if (res.ok) {
    showToast('Ledger deleted');
    await refreshAll();
  } else {
    showToast(data.error || 'Could not delete ledger', 'error');
  }
}

// Voucher Entry Rows
function addEntryRow(defaultType = 'Dr') {
  const container = document.getElementById('entriesContainer');
  const row = document.createElement('div');
  row.className = 'entry-row';
  row.innerHTML = `
    <select class="entry-type" onchange="updateTotals()">
      <option value="Dr" ${defaultType === 'Dr' ? 'selected' : ''}>Dr</option>
      <option value="Cr" ${defaultType === 'Cr' ? 'selected' : ''}>Cr</option>
    </select>
    <select class="entry-ledger"></select>
    <input type="number" step="0.01" min="0.01" class="entry-amount" placeholder="Amount" oninput="updateTotals()" required />
    <button type="button" class="btn btn-danger" onclick="this.parentElement.remove(); updateTotals();">×</button>
  `;
  container.appendChild(row);
  populateLedgerSelect(row.querySelector('.entry-ledger'));
  updateTotals();
}

function populateLedgerSelect(select) {
  const current = select.value;
  select.innerHTML = allLedgers.map((l) => `<option value="${l.id}">${l.name} (${l.group_name})</option>`).join('');
  if (current) select.value = current;
}

function refreshEntryLedgerDropdowns() {
  document.querySelectorAll('.entry-ledger').forEach(populateLedgerSelect);
}

function updateTotals() {
  let dr = 0;
  let cr = 0;
  document.querySelectorAll('.entry-row').forEach((row) => {
    const type = row.querySelector('.entry-type').value;
    const amt = parseFloat(row.querySelector('.entry-amount').value) || 0;
    if (type === 'Dr') dr += amt;
    else cr += amt;
  });

  document.getElementById('totalDr').textContent = `₹${dr.toFixed(2)}`;
  document.getElementById('totalCr').textContent = `₹${cr.toFixed(2)}`;

  const badge = document.getElementById('balanceStatus');
  if (dr > 0 && Math.abs(dr - cr) < 0.01) {
    badge.textContent = 'Balanced';
    badge.className = 'badge badge-ok';
  } else {
    badge.textContent = 'Unbalanced';
    badge.className = 'badge badge-warn';
  }
}

document.getElementById('voucherForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const entries = [];
  document.querySelectorAll('.entry-row').forEach((row) => {
    entries.push({
      entry_type: row.querySelector('.entry-type').value,
      ledger_id: row.querySelector('.entry-ledger').value,
      amount: row.querySelector('.entry-amount').value
    });
  });

  const payload = {
    voucher_type: document.getElementById('voucherType').value,
    voucher_no: document.getElementById('voucherNo').value,
    voucher_date: document.getElementById('voucherDate').value,
    narration: document.getElementById('voucherNarration').value,
    entries
  };

  const res = await fetch(`${API}/vouchers`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await res.json();
  if (res.ok) {
    showToast('Voucher saved successfully!');
    e.target.reset();
    document.getElementById('voucherDate').valueAsDate = new Date();
    document.getElementById('entriesContainer').innerHTML = '';
    addEntryRow('Dr');
    addEntryRow('Cr');
    await refreshAll();
  } else {
    showToast(data.error || 'Failed to save voucher', 'error');
  }
});

async function deleteVoucher(id) {
  if (!confirm('Delete this voucher?')) return;
  const res = await fetch(`${API}/vouchers/${id}`, { method: 'DELETE' });
  if (res.ok) {
    showToast('Voucher deleted');
    await refreshAll();
  } else {
    showToast('Could not delete voucher', 'error');
  }
}

async function refreshAll() {
  await Promise.all([loadLedgers(), loadVouchers(), loadSummary()]);
}

// Init
(async function init() {
  document.getElementById('voucherDate').valueAsDate = new Date();
  await checkHealth();
  await loadGroups();
  await refreshAll();
  addEntryRow('Dr');
  addEntryRow('Cr');
})();
