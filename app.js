import { calculate, categories, orderedExpenses, validTrip } from './trip.mjs';

const $ = id => document.getElementById(id);
const storageKey = 'triptally.v2';
const blankTrip = (title = 'Trip expenses', currency = 'USD') => ({ title, currency, members: [], expenses: [], repayments: [] });
const expenseForm = $('expense-form');
const billForm = $('bill-form');
const deleteExpenseForm = $('delete-expense-form');
let expenseToDelete;
let editingBill;
const paymentForm = $('payment-form');
const tripForm = $('trip-form');
const filter = $('category-filter');
const selector = $('trip-select');
const idPattern = /^[a-f0-9]{64}$/;
let library = loadLibrary();
let busy = false;
let switching = false;
let editingExpense;
let editingPayment;
let creatingTrip;
let active = library.active;

function loadLibrary() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && saved.trips[saved.active] && Object.values(saved.trips).every(record => validTrip(record.trip))) return saved;
  } catch {
    notice('Saved trip data could not be loaded.');
  }
  let trip = blankTrip();
  try {
    const old = JSON.parse(localStorage.getItem('triptally.v1'));
    if (old) {
      const upgraded = { ...old, repayments: [], expenses: old.expenses.map(e => ({ ...e, date: '', category: 'Other', participants: null })) };
      if (validTrip(upgraded)) trip = upgraded;
      else notice('The earlier trip could not be imported. Its original browser data is still available.');
    }
  } catch {
    notice('The earlier trip could not be imported.');
  }
  return { active: 'first-trip', trips: { 'first-trip': { trip } } };
}

function notice(message = '') {
  $('notice').textContent = message;
  $('notice').hidden = !message;
}

function persist() {
  library.active = active;
  try {
    localStorage.setItem(storageKey, JSON.stringify(library));
    return true;
  } catch {
    notice('Browser storage is unavailable. Local changes may be lost when this page closes.');
    return false;
  }
}

function current() { return library.trips[active]; }
function money(cents) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: current().trip.currency }).format(cents / 100);
}
function nameOf(id) { return current().trip.members.find(m => m.id === id)?.name ?? ''; }
function element(tag, label = '', className) {
  const node = document.createElement(tag);
  node.textContent = label;
  if (className) node.className = className;
  return node;
}
function button(label, action, accessibleLabel = label) {
  const node = element('button', label, 'secondary');
  node.type = 'button';
  node.setAttribute('aria-label', accessibleLabel);
  node.addEventListener('click', action);
  return node;
}
function empty(text) { return element('p', text, 'empty'); }
function option(label, value = label) { return new Option(label, value); }
function displayDate(iso) {
  return iso ? new Date(iso + 'T12:00:00Z').toLocaleDateString(undefined, { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }) : '';
}
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
function render() {
  const { trip, sharedId } = current();
  const { members, expenses, repayments } = trip;
  const { total, balances, transfers } = calculate(members, expenses, repayments);
  const shares = balances.map(person => person.share);
  const min = shares.length ? Math.min(...shares) : 0;
  const max = shares.length ? Math.max(...shares) : 0;
  selector.replaceChildren(...Object.entries(library.trips).map(([id, record]) => option(record.trip.title + (record.sharedId ? ' · Shared' : ''), id)));
  selector.value = active;
  $('trip-title').textContent = trip.title;
  $('total').textContent = money(total);
  $('share').textContent = min === max ? money(min) : money(min) + ' – ' + money(max);
  $('count').textContent = members.length;
  $('share-trip').textContent = sharedId ? 'Trip link' : 'Share trip';
  $('storage-note').textContent = sharedId ? 'Shared trip · Updates sync while this page is open.' : 'This trip is saved in this browser.';
  $('record-payment').disabled = members.length < 2;
  $('members').replaceChildren(...members.map(member => {
    const row = element('li', '', 'row');
    row.append(element('span', member.name));
    const inUse = expenses.some(e => e.payer === member.id ||
      (e.items ?? [e]).some(item => item.participants?.includes(member.id))) ||
      repayments.some(r => r.from === member.id || r.to === member.id);
    if (!inUse) row.append(button('Remove', () => {
      if (expenses.length && !confirm('Remove ' + member.name + ' and recalculate expenses split with everyone?')) return;
      mutate(draft => { draft.members = draft.members.filter(m => m.id !== member.id); }, 'Member removed.');
    }, 'Remove ' + member.name));
    return row;
  }));

  const filtered = orderedExpenses(trip).filter(e => !filter.value || e.category === filter.value);
  $('expenses').replaceChildren(...filtered.map((e, index) => {
    const details = ['Paid by ' + nameOf(e.payer), displayDate(e.date), e.category,
      e.items ? e.items.length + ' items' : splitLabel(e)];
    const row = entryRow(e.title, details.filter(Boolean).join(' · '), e.cents, () => {
      if (e.items) openBill(e);
      else openExpense(e);
    }, () => openDeleteExpense(e));
    const moves = element('div', '', 'expense-moves');
    for (const [direction, neighbor] of [['up', filtered[index - 1]], ['down', filtered[index + 1]]]) {
      const move = button('Move ' + direction, () => moveExpense(e, neighbor, direction), 'Move ' + e.title + ' ' + direction);
      move.id = 'expense-' + e.id + '-move-' + direction;
      move.disabled = !neighbor;
      moves.append(move);
    }
    row.lastElementChild.prepend(moves);
    if (!e.items) return row;
    const group = element('div');
    const breakdown = element('details', '', 'bill-breakdown');
    breakdown.append(element('summary', 'View bill items'));
    for (const item of e.items) {
      breakdown.append(element('p', item.title + ' · ' + money(item.cents) + ' · ' + splitLabel(item)));
    }
    group.append(row, breakdown);
    return group;
  }));
  if (!filtered.length) $('expenses').append(empty(expenses.length ? 'No expenses in this category.' : members.length ? 'Add your first trip expense.' : 'Add your friends, then log what each person paid.'));
  $('settlements').replaceChildren(...transfers.map(t => {
    const row = element('div', '', 'row');
    const actions = element('div', '', 'actions');
    actions.append(element('strong', money(t.cents), 'settlement-amount'),
      button('Record', () => openRepayment(t), 'Record repayment from ' + t.from + ' to ' + t.to));
    row.append(element('span', t.from + ' pays ' + t.to), actions);
    return row;
  }));
  if (!transfers.length) $('settlements').append(empty(expenses.length || repayments.length ? 'Everyone is even.' : 'Payments will appear after you add expenses.'));
  $('breakdown').hidden = !members.length;
  $('balances').replaceChildren(...balances.map(p => {
    const row = element('div', '', 'row');
    const info = element('span', '');
    info.append(element('strong', p.name), element('small', 'Paid ' + money(p.paid) + ' · Share ' + money(p.share)));
    if (p.repaid || p.received) info.append(element('small', 'Repaid ' + money(p.repaid) + ' · Received ' + money(p.received)));
    row.append(info, element('strong', p.net > 0 ? 'Gets ' + money(p.net) : p.net < 0 ? 'Owes ' + money(-p.net) : 'Even', p.net < 0 ? 'negative' : 'positive'));
    return row;
  }));
  $('repayments').replaceChildren(...repayments.map(r => {
    const title = nameOf(r.from) + ' paid ' + nameOf(r.to);
    return entryRow(title, '', r.cents, () => openRepayment(r), () => {
      if (confirm('Delete this repayment?')) mutate(draft => { draft.repayments = draft.repayments.filter(item => item.id !== r.id); }, 'Repayment deleted.');
    });
  }));
  if (!repayments.length) $('repayments').append(empty('Recorded repayments will appear here.'));
}

async function moveExpense(expense, neighbor, direction) {
  if (busy) return;
  if (switching) {
    notice('This trip is syncing. Try again in a moment.');
    return;
  }
  const moved = await mutate(trip => {
    const order = orderedExpenses(trip).map(item => item.id);
    const from = order.indexOf(expense.id);
    const to = order.indexOf(neighbor.id);
    [order[from], order[to]] = [order[to], order[from]];
    trip.expenseOrder = order;
  }, expense.title + ' moved ' + direction + '.');
  if (moved) {
    const target = $('expense-' + expense.id + '-move-' + direction);
    const other = direction === 'up' ? 'down' : 'up';
    (target?.disabled ? $('expense-' + expense.id + '-move-' + other) : target)?.focus();
  }
}

function openDeleteExpense(expense) {
  if (busy) return;
  expenseToDelete = expense.id;
  $('delete-expense-message').textContent = 'Remove “' + expense.title + '” from this trip and recalculate balances?';
  openDialog(deleteExpenseForm);
}

deleteExpenseForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (switching) {
    $('delete-expense-message').textContent = 'This trip is syncing. Try again in a moment.';
    return;
  }
  const id = expenseToDelete;
  if (await mutate(trip => {
    trip.expenses = trip.expenses.filter(expense => expense.id !== id);
    if (trip.expenseOrder) trip.expenseOrder = trip.expenseOrder.filter(expenseId => expenseId !== id);
  }, 'Expense deleted.')) {
    deleteExpenseForm.closest('dialog').close();
    $('add-expense').focus();
  }
});

function splitLabel(item) {
  if (!item.participants) return 'Split with everyone';
  if (item.participants.length === 1) return 'Assigned to ' + nameOf(item.participants[0]);
  return 'Split with ' + item.participants.map(nameOf).join(', ');
}

function entryRow(title, subtitle, cents, edit, remove) {
  const row = element('div', '', 'row');
  const info = element('span', '');
  info.append(element('strong', title));
  if (subtitle) info.append(element('small', subtitle));
  const actions = element('div', '', 'actions');
  actions.append(element('strong', money(cents)), button('Edit', edit, 'Edit ' + title), button('Delete', remove, 'Delete ' + title));
  row.append(info, actions);
  return row;
}

async function api(id, method = 'GET', payload) {
  const apiOrigin = document.querySelector('meta[name="triptally-api-origin"]')?.content ?? '';
  const response = await fetch(apiOrigin + '/api/trips' + (id ? '/' + id : ''), {
    method,
    ...(payload ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    const error = new Error(body.error || 'Shared trip is unavailable. Please try again.');
    error.code = response.status;
    throw error;
  }
  return response.json();
}

async function mutate(operation, message) {
  if (busy || switching) return false;
  busy = true;
  const record = current();
  const draft = structuredClone(record.trip);
  try {
    operation(draft);
    if (!validTrip(draft)) throw new Error('Check the entered details and try again.');
    if (record.sharedId) {
      const result = await api(record.sharedId, 'PUT', { trip: draft, revision: record.revision });
      record.revision = result.revision;
    }
    record.trip = draft;
    notice(message);
    persist();
    render();
    return true;
  } catch (error) {
    if (error.code === 409) {
      try {
        const latest = await api(record.sharedId);
        Object.assign(record, latest);
        persist();
        render();
        document.querySelector('dialog[open]')?.close();
        notice('Someone updated this trip. The latest version is loaded. Please enter your change again.');
      } catch {
        notice('Someone updated this trip. Reload the page before trying again.');
      }
    } else {
      const open = document.querySelector('dialog[open]');
      if (open) {
        let feedback = open.querySelector('.dialog-error');
        if (!feedback) {
          feedback = element('p', '', 'negative dialog-error');
          feedback.setAttribute('role', 'alert');
          open.querySelector('form').append(feedback);
        }
        feedback.textContent = error.message;
      } else {
        notice(error.message);
      }
    }
    return false;
  } finally {
    busy = false;
  }
}

async function loadShared(id, open) {
  if (busy || switching) return;
  switching = true;
  try {
    const result = await api(id);
    if (!validTrip(result.trip)) throw new Error('Shared trip data could not be read.');
    const matched = Object.keys(library.trips).find(key => library.trips[key].sharedId === id);
    const key = matched || id;
    if (library.trips[key]?.revision !== result.revision || open) {
      library.trips[key] = { ...result, sharedId: id };
      if (open) active = key;
      persist();
      render();
    }
  } catch (error) {
    if (open) notice(error.message);
  } finally {
    switching = false;
  }
}

function linkFor(id) { return location.origin + location.pathname + '#trip=' + id; }
function openDialog(form) {
  form.querySelector('.dialog-error')?.remove();
  form.closest('dialog').showModal();
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
function followTripLink() {
  const id = new URLSearchParams(location.hash.slice(1)).get('trip');
  if (idPattern.test(id ?? '')) loadShared(id, true);
}
window.addEventListener('hashchange', followTripLink);
window.setInterval(() => {
  if (current().sharedId && !document.hidden && !document.querySelector('dialog[open]') &&
      document.activeElement !== $('member-name')) loadShared(current().sharedId, false);
}, 5000);

selector.addEventListener('change', () => {
  if (busy || switching) { selector.value = active; return; }
  active = selector.value;
  filter.value = '';
  history.replaceState(null, '', current().sharedId ? linkFor(current().sharedId) : location.pathname);
  notice();
  persist();
  render();
  if (current().sharedId) loadShared(current().sharedId, true);
});

function renderShareDialog() {
  const { sharedId } = current();
  $('share-create-note').hidden = Boolean(sharedId);
  $('share-link-field').hidden = !sharedId;
  $('create-link').hidden = Boolean(sharedId);
  $('copy-link').hidden = !sharedId;
  $('share-link').value = sharedId ? linkFor(sharedId) : '';
  $('copy-link').textContent = 'Copy link';
  $('share-error').hidden = true;
}

$('share-trip').addEventListener('click', () => {
  if (busy || switching) return;
  renderShareDialog();
  openDialog($('share-form'));
});

$('create-link').addEventListener('click', async () => {
  if (busy || switching || current().sharedId) return;
  busy = true;
  const record = current();
  const create = $('create-link');
  create.disabled = true;
  $('share-error').hidden = true;
  try {
    const result = await api(null, 'POST', { trip: record.trip });
    Object.assign(record, { sharedId: result.id, revision: result.revision });
    history.replaceState(null, '', linkFor(record.sharedId));
    persist();
    render();
    renderShareDialog();
    $('copy-link').focus();
  } catch (error) {
    $('share-error').textContent = error.message;
    $('share-error').hidden = false;
  } finally {
    create.disabled = false;
    busy = false;
  }
});
$('copy-link').addEventListener('click', async () => {
  if (await copy($('share-link').value)) $('copy-link').textContent = 'Copied';
  else { $('share-link').select(); $('copy-link').textContent = 'Copy selected link manually'; }
});

$('copy-summary').addEventListener('click', async () => {
  const trip = current().trip;
  const result = calculate(trip.members, trip.expenses, trip.repayments);
  const lines = [trip.title + ' · Settlement summary', 'Total spent: ' + money(result.total), ...(
    result.transfers.length ? result.transfers.map(t => t.from + ' pays ' + t.to + ' ' + money(t.cents)) : ['No outstanding payments.']
  )];
  const text = lines.join('\n');
  if (await copy(text)) notice('Settlement summary copied.');
  else {
    $('summary-text').value = text;
    openDialog($('summary-form'));
    $('summary-text').select();
  }
});

$('member-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = $('member-name');
  const name = input.value.trim();
  const { members, expenses } = current().trip;
  $('member-error').textContent = '';
  if (!name || members.some(m => m.name.toLowerCase() === name.toLowerCase())) {
    $('member-error').textContent = name ? 'That name is already in the group.' : 'Enter a name.';
    return;
  }
  if (expenses.some(e => (e.items ?? [e]).some(item => !item.participants)) && !confirm('Add ' + name + ' and recalculate expenses split with everyone?')) return;
  if (await mutate(trip => { trip.members.push({ id: crypto.randomUUID(), name }); }, 'Member added.')) {
    if (input.value.trim() === name) input.value = '';
    input.focus();
  }
});

function splitNote() {
  const fields = expenseForm.elements;
  const isSelected = fields.split.value === 'selected';
  $('participants').hidden = !isSelected;
  const count = isSelected ? expenseForm.querySelectorAll('[name="participant"]:checked').length : current().trip.members.length;
  const cents = Math.round(fields.amount.valueAsNumber * 100);
  let text = count ? 'Split equally among ' + count + (count === 1 ? ' person.' : ' people.') : 'Select at least one friend.';
  if (count && cents > 0) {
    const base = Math.floor(cents / count);
    text += ' Each share is ' + money(base) + (cents % count ? '–' + money(base + 1) : '') + '.';
  }
  $('split-note').textContent = text;
}
function openExpense(expense) {
  if (busy || switching) return;
  const { members } = current().trip;
  if (!members.length) { notice('Add a group member first.'); $('member-name').focus(); return; }
  editingExpense = expense?.id;
  const f = expenseForm.elements;
  f.title.value = expense?.title ?? '';
  f.amount.value = expense ? (expense.cents / 100).toFixed(2) : '';
  f.payer.replaceChildren(...members.map(m => option(m.name, m.id)));
  f.payer.value = expense?.payer ?? members[0].id;
  f.category.value = expense?.category ?? 'Other';
  f.date.value = expense?.date ?? today();
  f.split.value = expense?.participants ? 'selected' : 'all';
  const fieldset = $('participants');
  fieldset.querySelectorAll('label').forEach(label => label.remove());
  for (const m of members) {
    const label = element('label');
    const input = element('input');
    input.type = 'checkbox';
    input.name = 'participant';
    input.value = m.id;
    input.checked = expense?.participants?.includes(m.id) ?? true;
    label.append(input, document.createTextNode(m.name));
    fieldset.append(label);
  }
  $('expense-title').textContent = expense ? 'Edit expense' : 'Add expense';
  splitNote();
  openDialog(expenseForm);
}

$('add-expense').addEventListener('click', () => openExpense());
expenseForm.addEventListener('input', splitNote);
expenseForm.addEventListener('submit', async event => {
  event.preventDefault();
  const f = expenseForm.elements;
  const title = f.title.value.trim();
  if (!title) { f.title.setCustomValidity('Enter an expense name.'); expenseForm.reportValidity(); return; }
  const participants = f.split.value === 'all' ? null : Array.from(expenseForm.querySelectorAll('[name="participant"]:checked'), input => input.value);
  if (participants && !participants.length) { $('participants').querySelector('input').focus(); return; }
  const entry = { id: editingExpense ?? crypto.randomUUID(), title, cents: Math.round(f.amount.valueAsNumber * 100), payer: f.payer.value, date: f.date.value, category: f.category.value, participants };
  if (await mutate(trip => {
    trip.expenses = editingExpense ? trip.expenses.map(item => item.id === entry.id ? entry : item) : [...trip.expenses, entry];
  }, 'Expense saved.')) {
    if (filter.value && filter.value !== entry.category) { filter.value = ''; render(); }
    expenseForm.closest('dialog').close();
  }
});

function checkedMembers(container) {
  return Array.from(container.querySelectorAll('[name="bill-participant"]:checked'), input => input.value);
}

function updateBillTotal() {
  const lines = Array.from($('bill-items').children);
  const cents = lines.reduce((sum, line) => sum + Math.round((line.querySelector('[name="item-amount"]').valueAsNumber || 0) * 100), 0);
  $('bill-total').textContent = 'Bill total ' + money(cents);
  $('add-bill-line').disabled = lines.length >= 50;
  lines.forEach((line, index) => {
    line.querySelector('legend').textContent = 'Item ' + (index + 1);
  });
}

function addBillLine(item) {
  const line = element('fieldset', '', 'bill-line');
  const makeInput = (label, name, type) => {
    const wrapper = element('label', label, 'bill-field');
    const input = element('input');
    input.name = name;
    input.type = type;
    input.required = true;
    wrapper.append(input);
    return { wrapper, input };
  };
  const title = makeInput('Item name', 'item-title', 'text');
  title.input.maxLength = 100;
  title.input.placeholder = 'e.g. Vegetarian dishes';
  title.input.value = item?.title ?? '';
  const amount = makeInput('Amount', 'item-amount', 'number');
  Object.assign(amount.input, { min: '0.01', max: '1000000', step: '0.01', placeholder: '0.00', value: item ? (item.cents / 100).toFixed(2) : '' });
  const split = element('label', 'Split with', 'bill-field');
  const mode = element('select');
  mode.name = 'item-split';
  mode.append(option('Everyone', 'all'), option('Selected friends', 'selected'), option('One person', 'single'));
  mode.value = item?.participants?.length === 1 ? 'single' : item?.participants ? 'selected' : 'all';
  split.append(mode);
  const members = current().trip.members;
  const assigneeLabel = element('label', 'Assign to', 'bill-field');
  const assignee = element('select');
  assignee.name = 'item-assignee';
  assignee.append(option('Choose a friend', ''), ...members.map(member => option(member.name, member.id)));
  assignee.value = mode.value === 'single' ? item.participants[0] : '';
  assigneeLabel.append(assignee);
  const friends = element('fieldset', '', 'bill-friends');
  friends.append(element('legend', 'Include in this split'));
  for (const member of members) {
    const label = element('label');
    const input = element('input');
    Object.assign(input, { type: 'checkbox', name: 'bill-participant', value: member.id, checked: item?.participants?.includes(member.id) ?? false });
    label.append(input, document.createTextNode(member.name));
    friends.append(label);
  }
  const updateSelection = () => {
    friends.hidden = mode.value !== 'selected';
    assigneeLabel.hidden = mode.value !== 'single';
    assignee.required = mode.value === 'single';
  };
  mode.addEventListener('change', updateSelection);
  updateSelection();
  const remove = button('Remove item', () => {
    line.remove();
    updateBillTotal();
    $('add-bill-line').focus();
  });
  remove.classList.add('remove-line');
  line.append(element('legend'), title.wrapper, amount.wrapper, split, assigneeLabel, friends, remove);
  $('bill-items').append(line);
  updateBillTotal();
  return title.input;
}

function openBill(bill) {
  if (busy || switching) return;
  const { members } = current().trip;
  if (!members.length) { notice('Add a group member first.'); $('member-name').focus(); return; }
  const f = billForm.elements;
  editingBill = bill?.id;
  $('bill-title').textContent = bill ? 'Edit itemized bill' : 'Add itemized bill';
  $('bill-error').textContent = '';
  f.title.value = bill?.title ?? '';
  f.payer.replaceChildren(...members.map(m => option(m.name, m.id)));
  f.payer.value = bill?.payer ?? members[0].id;
  f.category.value = bill?.category ?? 'Food';
  f.date.value = bill?.date ?? today();
  $('bill-items').replaceChildren();
  if (bill) bill.items.forEach(addBillLine);
  else addBillLine();
  openDialog(billForm);
}

$('add-bill').addEventListener('click', () => openBill());
$('add-bill-line').addEventListener('click', () => addBillLine().focus());
billForm.addEventListener('input', () => {
  $('bill-error').textContent = '';
  updateBillTotal();
});
billForm.addEventListener('submit', async event => {
  event.preventDefault();
  const f = billForm.elements;
  const lines = Array.from($('bill-items').children);
  if (!lines.length) {
    $('bill-error').textContent = 'Add at least one item to save the bill.';
    $('add-bill-line').focus();
    return;
  }
  const items = lines.map(line => {
    const mode = line.querySelector('[name="item-split"]').value;
    const assignee = line.querySelector('[name="item-assignee"]').value;
    const participants = mode === 'all' ? null : mode === 'single' ? [assignee] : checkedMembers(line);
    return {
      title: line.querySelector('[name="item-title"]').value.trim(),
      cents: Math.round(line.querySelector('[name="item-amount"]').valueAsNumber * 100),
      participants,
    };
  });
  const missing = items.findIndex(item => !item.title || (item.participants && !item.participants.length));
  if (!f.title.value.trim() || missing >= 0) {
    $('bill-error').textContent = missing < 0 ? 'Enter a bill name.' : 'Give item ' + (missing + 1) + ' a name and choose who shares it.';
    if (missing < 0) f.title.focus();
    else lines[missing].querySelector(items[missing].title ? '[name="bill-participant"]' : '[name="item-title"]').focus();
    return;
  }
  const cents = items.reduce((sum, item) => sum + item.cents, 0);
  if (cents > 100000000) { $('bill-error').textContent = 'The bill total must be 1,000,000 or less.'; return; }
  const entry = { id: editingBill ?? crypto.randomUUID(), title: f.title.value.trim(), payer: f.payer.value,
    date: f.date.value, category: f.category.value, cents, items };
  if (await mutate(trip => {
    trip.expenses = editingBill ? trip.expenses.map(item => item.id === entry.id ? entry : item) : [...trip.expenses, entry];
  }, 'Bill saved.')) {
    if (filter.value && filter.value !== entry.category) { filter.value = ''; render(); }
    billForm.closest('dialog').close();
  }
});

function openRepayment(payment) {
  if (busy || switching) return;
  editingPayment = payment?.id;
  const members = current().trip.members;
  const f = paymentForm.elements;
  for (const field of [f.from, f.to]) field.replaceChildren(...members.map(m => option(m.name, m.id)));
  f.from.value = payment?.fromId ?? payment?.from ?? members[0].id;
  f.to.value = payment?.toId ?? payment?.to ?? members[1].id;
  f.amount.value = payment ? (payment.cents / 100).toFixed(2) : '';
  $('payment-title').textContent = editingPayment ? 'Edit repayment' : 'Record repayment';
  $('payment-note').textContent = 'Enter a payment that has already been made.';
  openDialog(paymentForm);
}
$('record-payment').addEventListener('click', () => openRepayment());
paymentForm.addEventListener('submit', async event => {
  event.preventDefault();
  const f = paymentForm.elements;
  if (f.from.value === f.to.value) { $('payment-note').textContent = 'Choose two different people.'; f.to.focus(); return; }
  const entry = { id: editingPayment ?? crypto.randomUUID(), from: f.from.value, to: f.to.value, cents: Math.round(f.amount.valueAsNumber * 100) };
  if (await mutate(trip => {
    trip.repayments = editingPayment ? trip.repayments.map(item => item.id === entry.id ? entry : item) : [...trip.repayments, entry];
  }, 'Repayment saved.')) paymentForm.closest('dialog').close();
});

function openTrip(create) {
  if (busy || switching) return;
  creatingTrip = create;
  const { trip } = current();
  const f = tripForm.elements;
  f.title.value = create ? '' : trip.title;
  f.currency.value = create ? 'USD' : trip.currency;
  f.currency.disabled = !create && Boolean(trip.expenses.length || trip.repayments.length);
  $('trip-form-title').textContent = create ? 'New trip' : 'Trip settings';
  openDialog(tripForm);
}
$('new-trip').addEventListener('click', () => openTrip(true));
$('trip-edit').addEventListener('click', () => openTrip(false));
tripForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || switching) return;
  const f = tripForm.elements;
  const title = f.title.value.trim();
  if (!title) { f.title.setCustomValidity('Enter a trip name.'); tripForm.reportValidity(); return; }
  if (creatingTrip) {
    active = crypto.randomUUID();
    library.trips[active] = { trip: blankTrip(title, f.currency.value) };
    filter.value = '';
    history.replaceState(null, '', location.pathname);
    notice('Trip created.');
    persist();
    render();
    tripForm.closest('dialog').close();
  } else if (await mutate(trip => { trip.title = title; trip.currency = f.currency.value; }, 'Trip settings saved.')) {
    tripForm.closest('dialog').close();
  }
});

for (const form of [expenseForm, tripForm]) {
  const title = form.elements.title;
  title.addEventListener('input', () => title.setCustomValidity(''));
  form.closest('dialog').addEventListener('close', () => title.setCustomValidity(''));
}
for (const close of document.querySelectorAll('[data-close]')) {
  close.addEventListener('click', () => { if (!busy) close.closest('dialog').close(); });
}
for (const dialog of document.querySelectorAll('dialog')) {
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
}
filter.append(option('All categories', ''), ...categories.map(c => option(c)));
expenseForm.elements.category.append(...categories.map(c => option(c)));
billForm.elements.category.append(...categories.map(c => option(c)));
filter.addEventListener('change', render);
render();
followTripLink();
