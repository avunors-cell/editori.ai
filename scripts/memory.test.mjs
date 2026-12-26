import test from "node:test";
import assert from "node:assert/strict";
import { MemoryBudget, availableMiB, ingestMiB } from "../server/memory.ts";

test("the host memory probe reports usable MiB", () => {
  const value = availableMiB();
  assert(Number.isSafeInteger(value) && value >= 0);
});

test("a burst cannot spend the same free memory four times", () => {
  let free = 543;
  const budget = new MemoryBudget(() => free, 160);
  assert.equal(budget.acquire(384), undefined);
  free = 928;
  const releases = Array.from({ length: 4 }, () => budget.acquire(384)).filter(
    Boolean,
  );
  assert.equal(releases.length, 2);
  releases[0]();
  releases[0]();
  assert(budget.acquire(384));
  assert.equal(budget.acquire(384), undefined);
});

test("imports and workers share headroom and recover after a memory dip", () => {
  let free = 700;
  const budget = new MemoryBudget(() => free, 160);
  const release = budget.acquire(ingestMiB);
  assert(release);
  assert.equal(budget.acquire(384), undefined);
  free = 400;
  release();
  assert.equal(budget.acquire(384), undefined);
  free = 544;
  assert(budget.acquire(384));
});
