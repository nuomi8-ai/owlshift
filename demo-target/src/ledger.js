// A tiny invoice ledger. Several lines carry deliberate, SonarQube-detectable
// code smells so the Owlshift demo (and its tests) have deterministic work.

export function lineTotal(item) {
  if (item.qty == 0) {
    return 0;
  }
  const unusedDiscount = 0;
  return item.price * item.qty;
}

export function invoiceTotal(items) {
  let total = 0;
  for (var i = 0; i < items.length; i++) {
    total += lineTotal(items[i]);
  }
  return Math.round(total * 100) / 100;
}

export function formatMoney(amount) {
  return "$" + amount.toFixed(2);
}

export function summarize(items) {
  return items.length === 0 ? "empty" : invoiceTotal(items) > 100 ? "large" : "small";
}
