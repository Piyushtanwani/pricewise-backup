import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCohortDirectionExplanation,
  computePercentageChange,
  computeRetailerCompetitiveness,
  formatSmallPercentLabel,
} from '../src/services/marketIntelligenceService';
import { validatePriceDrop } from '../src/services/dataProvenance';

const freshDate = new Date();

test('Market Intelligence (BUG-011): Dynamic cohort explanation handles empty, mixed, all-increase, all-decrease, and stable datasets', () => {
  const emptyMsg = buildCohortDirectionExplanation({
    cohortSize: 0,
    fallingCount: 0,
    risingCount: 0,
    stableCount: 0,
    fallingPercent: 0,
    risingPercent: 0,
    stablePercent: 0,
    fallingChanges: [],
    risingChanges: [],
    averageChangePercent: 0,
    medianChangePercent: 0,
  });
  assert.match(emptyMsg, /Insufficient historical price data/i);
  assert.equal(emptyMsg.includes('60.7%'), false);

  const mixedMsg = buildCohortDirectionExplanation({
    cohortSize: 10,
    fallingCount: 6,
    risingCount: 2,
    stableCount: 2,
    fallingPercent: 60.0,
    risingPercent: 20.0,
    stablePercent: 20.0,
    fallingChanges: [-5.0, -7.0],
    risingChanges: [10.0, 12.0],
    averageChangePercent: -1.4,
    medianChangePercent: -2.0,
  });
  assert.match(mixedMsg, /60\.0%/);
  assert.match(mixedMsg, /20\.0%/);
  assert.match(mixedMsg, /-1\.40%/);
  assert.equal(mixedMsg.includes('NaN'), false);

  const allIncreaseMsg = buildCohortDirectionExplanation({
    cohortSize: 4,
    fallingCount: 0,
    risingCount: 4,
    stableCount: 0,
    fallingPercent: 0,
    risingPercent: 100,
    stablePercent: 0,
    fallingChanges: [],
    risingChanges: [5, 10, 15, 10],
    averageChangePercent: 10,
    medianChangePercent: 10,
  });
  assert.match(allIncreaseMsg, /100\.0%.*price increases/i);
  assert.equal(allIncreaseMsg.includes('NaN'), false);

  const allDecreaseMsg = buildCohortDirectionExplanation({
    cohortSize: 3,
    fallingCount: 3,
    risingCount: 0,
    stableCount: 0,
    fallingPercent: 100,
    risingPercent: 0,
    stablePercent: 0,
    fallingChanges: [-4, -6, -8],
    risingChanges: [],
    averageChangePercent: -6,
    medianChangePercent: -6,
  });
  assert.match(allDecreaseMsg, /100\.0%.*price drops/i);

  const stableMsg = buildCohortDirectionExplanation({
    cohortSize: 5,
    fallingCount: 0,
    risingCount: 0,
    stableCount: 5,
    fallingPercent: 0,
    risingPercent: 0,
    stablePercent: 100,
    fallingChanges: [],
    risingChanges: [],
    averageChangePercent: 0,
    medianChangePercent: 0,
  });
  assert.match(stableMsg, /remained price-stable/i);
});

test('Market Intelligence (BUG-011): Percentage change preserves precision for small nonzero drops', () => {
  // ₹50 drop on ₹60,000 = 0.0833...%
  const smallDrop = computePercentageChange(60000, 59950);
  assert.ok(smallDrop > 0);
  assert.equal(smallDrop, 0.08);

  // ₹2 drop on ₹50,000 = 0.004% (must NOT round to 0!)
  const tinyDrop = computePercentageChange(50000, 49998);
  assert.ok(tinyDrop > 0, 'Tiny nonzero drop must remain strictly positive');
  assert.equal(tinyDrop, 0.004);
  assert.equal(formatSmallPercentLabel(tinyDrop), '<0.01%');

  // Zero change and invalid denominators
  assert.equal(computePercentageChange(50000, 50000), 0);
  assert.equal(computePercentageChange(0, 50000), 0);
  assert.equal(computePercentageChange(NaN, 50000), 0);
});

test('Market Intelligence (BUG-011): Deterministic retailer competitiveness handles ties, exclusive wins, missing offers, and empty datasets', () => {
  // Empty dataset
  assert.deepEqual(computeRetailerCompetitiveness([]), []);

  // Deterministic multi-retailer fixture:
  // Product 1: Amazon (20000) strictly beats Flipkart (21000) -> Amazon exclusiveWin
  // Product 2: Amazon (30000) ties Croma (30000) -> both get tiedWin
  // Product 3: Only Flipkart (15000) -> not a shared listing
  // Product 4: Flipkart OUT_OF_STOCK + Croma invalid price (0) -> ignored
  const fixture = [
    {
      stores: [
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 20000, store: { name: 'Amazon', slug: 'amazon' } },
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 21000, store: { name: 'Flipkart', slug: 'flipkart' } },
      ],
    },
    {
      stores: [
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 30000, store: { name: 'Amazon', slug: 'amazon' } },
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 30000, store: { name: 'Croma', slug: 'croma' } },
      ],
    },
    {
      stores: [
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 15000, store: { name: 'Flipkart', slug: 'flipkart' } },
      ],
    },
    {
      stores: [
        { stockStatus: 'OUT_OF_STOCK', lastCheckedAt: freshDate, currentPrice: 10000, store: { name: 'Flipkart', slug: 'flipkart' } },
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 0, store: { name: 'Croma', slug: 'croma' } },
      ],
    },
  ];

  const results = computeRetailerCompetitiveness(fixture);
  const amazon = results.find((r) => r.storeSlug === 'amazon')!;
  const croma = results.find((r) => r.storeSlug === 'croma')!;
  const flipkart = results.find((r) => r.storeSlug === 'flipkart')!;

  assert.equal(amazon.activeListingsCount, 2);
  assert.equal(amazon.sharedListingsCount, 2);
  assert.equal(amazon.exclusiveWins, 1);
  assert.equal(amazon.tiedWins, 1);
  assert.equal(amazon.lowestPriceWins, 2);
  assert.equal(amazon.winRatePercent, 100);

  assert.equal(croma.sharedListingsCount, 1);
  assert.equal(croma.tiedWins, 1);
  assert.equal(croma.exclusiveWins, 0);
  assert.equal(croma.winRatePercent, 100);

  assert.equal(flipkart.activeListingsCount, 2);
  assert.equal(flipkart.sharedListingsCount, 1);
  assert.equal(flipkart.lowestPriceWins, 0);
  assert.equal(flipkart.winRatePercent, 0);

  // Fixture with NO ties
  const noTieResults = computeRetailerCompetitiveness([
    {
      stores: [
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 10000, store: { name: 'Amazon', slug: 'amazon' } },
        { stockStatus: 'IN_STOCK', lastCheckedAt: freshDate, currentPrice: 12000, store: { name: 'Flipkart', slug: 'flipkart' } },
      ],
    },
  ]);
  assert.equal(noTieResults.reduce((s, r) => s + r.tiedWins, 0), 0);
});

test('Market Intelligence: Price drop validation rejects bad scrapes, identical prices, and invalid numbers', () => {
  const noDropSamePrice = validatePriceDrop(50000, 50000);
  assert.equal(noDropSamePrice.isDrop, false);
  assert.equal(noDropSamePrice.savings, 0);

  const priceIncrease = validatePriceDrop(40000, 45000);
  assert.equal(priceIncrease.isDrop, false);
  assert.equal(priceIncrease.savings, 0);

  assert.equal(validatePriceDrop(50000, 0).isDrop, false);
  assert.equal(validatePriceDrop(50000, -1000).isDrop, false);
  assert.equal(validatePriceDrop(-50000, 40000).isDrop, false);
  assert.equal(validatePriceDrop(NaN, 40000).isDrop, false);
  assert.equal(validatePriceDrop(50000, NaN).isDrop, false);
  assert.equal(validatePriceDrop(undefined, 40000).isDrop, false);
  assert.equal(validatePriceDrop(null, 40000).isDrop, false);

  const validDrop = validatePriceDrop(119900, 99900);
  assert.equal(validDrop.isDrop, true);
  assert.equal(validDrop.savings, 20000);
  assert.equal(validDrop.savingsPercent, 17);
});
