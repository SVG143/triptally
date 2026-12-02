export const categories = ['Food', 'Lodging', 'Transport', 'Activities', 'Shopping', 'Other'];
const currencies = ['USD', 'INR', 'EUR', 'GBP', 'CAD'];
const label = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const amount = value => Number.isSafeInteger(value) && value > 0 && value <= 100000000;

export function validTrip(trip) {
  if (!trip || !label(trip.title, 70) || !currencies.includes(trip.currency)) return false;
  const { members, expenses, repayments, expenseOrder } = trip;
  if (!Array.isArray(members) || !Array.isArray(expenses) || !Array.isArray(repayments)) return false;
  if (members.length > 100 || expenses.length > 2000 || repayments.length > 2000) return false;
  if (expenseOrder !== undefined && (!Array.isArray(expenseOrder) || expenseOrder.length > 2000 ||
    !expenseOrder.every(id => label(id, 64)) || new Set(expenseOrder).size !== expenseOrder.length)) return false;
  const validIds = items => items.every(item => item && label(item.id, 64)) &&
    new Set(items.map(item => item.id)).size === items.length;
  if (![members, expenses, repayments].every(validIds) || !members.every(m => label(m.name, 50))) return false;
  if (new Set(members.map(m => m.name.toLowerCase())).size !== members.length) return false;
  const ids = new Set(members.map(m => m.id));
  const validParticipants = value => value === null || (Array.isArray(value) && value.length > 0 &&
    value.every(id => ids.has(id)) && new Set(value).size === value.length);
  return expenses.every(e => label(e.title, 100) && amount(e.cents) && ids.has(e.payer) &&
    (e.date === '' || (typeof e.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.date))) &&
    categories.includes(e.category) && (e.items ? Array.isArray(e.items) && e.items.length >= 1 && e.items.length <= 50 &&
      e.items.every(item => item && label(item.title, 100) && amount(item.cents) && validParticipants(item.participants)) &&
      e.items.reduce((sum, item) => sum + item.cents, 0) === e.cents : validParticipants(e.participants))) &&
    repayments.every(r => amount(r.cents) && ids.has(r.from) && ids.has(r.to) && r.from !== r.to);
}

export function orderedExpenses({ expenses, expenseOrder }) {
  if (!expenseOrder?.length) return expenses;
  const remaining = new Map(expenses.map(expense => [expense.id, expense]));
  const ordered = [];
  for (const id of expenseOrder) {
    if (remaining.has(id)) {
      ordered.push(remaining.get(id));
      remaining.delete(id);
    }
  }
  return ordered.concat([...remaining.values()]);
}

export function calculate(members, expenses, repayments = []) {
  const balances = members.map(({ id, name }) => ({ id, name, share: 0, paid: 0, repaid: 0, received: 0, net: 0 }));
  const byId = new Map(balances.map(person => [person.id, person]));
  let total = 0;
  for (const expense of expenses) {
    total += expense.cents;
    byId.get(expense.payer).paid += expense.cents;
    for (const { cents, participants } of expense.items ?? [expense]) {
      const included = participants ? participants.map(id => byId.get(id)) : balances;
      const share = Math.floor(cents / included.length);
      const remainder = cents % included.length;
      // Give leftover cents to people with the lowest accumulated shares first.
      const ranked = [...included].sort((a, b) => a.share - b.share);
      ranked.forEach((person, index) => { person.share += share + Number(index < remainder); });
    }
  }
  for (const { from, to, cents } of repayments) {
    byId.get(from).repaid += cents;
    byId.get(to).received += cents;
  }
  for (const person of balances) person.net = person.paid - person.share + person.repaid - person.received;
  const debtors = balances.filter(p => p.net < 0).map(p => ({ ...p, left: -p.net }));
  const creditors = balances.filter(p => p.net > 0).map(p => ({ ...p, left: p.net }));
  const transfers = [];
  let debtorIndex = 0;
  let creditorIndex = 0;
  while (debtorIndex < debtors.length && creditorIndex < creditors.length) {
    const debtor = debtors[debtorIndex];
    const creditor = creditors[creditorIndex];
    const cents = Math.min(debtor.left, creditor.left);
    transfers.push({ from: debtor.name, to: creditor.name, fromId: debtor.id, toId: creditor.id, cents });
    debtor.left -= cents;
    creditor.left -= cents;
    if (!debtor.left) debtorIndex++;
    if (!creditor.left) creditorIndex++;
  }
  return { total, balances, transfers };
}
