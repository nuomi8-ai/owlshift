import test from "node:test";
import assert from "node:assert/strict";
import { formatMoney, invoiceTotal, lineTotal, summarize } from "../src/ledger.js";

test("lineTotal multiplies price by quantity", () => {
  assert.equal(lineTotal({ price: 2.5, qty: 4 }), 10);
});

test("lineTotal returns 0 for a zero quantity", () => {
  assert.equal(lineTotal({ price: 9.99, qty: 0 }), 0);
});

test("invoiceTotal rounds to cents", () => {
  const total = invoiceTotal([{ price: 0.1, qty: 1 }, { price: 0.2, qty: 1 }]);
  assert.equal(total, 0.3);
});

test("formatMoney formats dollars", () => {
  assert.equal(formatMoney(3.5), "$3.50");
});

test("summarize classifies invoices", () => {
  assert.equal(summarize([]), "empty");
  assert.equal(summarize([{ price: 200, qty: 1 }]), "large");
  assert.equal(summarize([{ price: 5, qty: 1 }]), "small");
});
