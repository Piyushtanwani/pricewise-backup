import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSafeHttpUrl, isSafeServerFetchUrl, sanitizeRetailerUrl } from '../src/utils/urlSanitizer';
import { createAdminProduct, deleteAdminProduct, updateAdminProduct } from '../src/controllers/adminController';
import { refreshStockAndPriceAsync } from '../src/controllers/productController';
import prisma from '../src/utils/prisma';
import type { Request, Response } from 'express';

const makeMockRes = () => {
  let statusCode = 200;
  let body: any = null;
  const res: Partial<Response> = {
    status: (s: number) => {
      statusCode = s;
      return res as Response;
    },
    json: (b: any) => {
      body = b;
      return res as Response;
    },
  };
  return { res: res as Response, getStatus: () => statusCode, getBody: () => body };
};

// ---------------------------------------------------------------------------
// BUG-014: Strict URL Sanitization & SSRF Protection
// ---------------------------------------------------------------------------
test('BUG-014: sanitizeRetailerUrl accepts valid retailer URLs and rejects unsafe/malformed schemes', () => {
  assert.equal(
    sanitizeRetailerUrl('https://www.amazon.in/Apple-iPhone-15/dp/B0CHX1W1XY?tag=evil&utm_source=x', 'Amazon'),
    'https://www.amazon.in/dp/B0CHX1W1XY',
  );
  assert.equal(
    sanitizeRetailerUrl('https://www.flipkart.com/apple-iphone-15/p/itm123456?pid=MOB123&affid=xyz', 'Flipkart'),
    'https://www.flipkart.com/apple-iphone-15/p/itm123456?pid=MOB123',
  );
  assert.equal(
    sanitizeRetailerUrl('https://www.croma.com/apple-iphone-15/p/300729?utm_medium=cpc', 'Croma'),
    'https://www.croma.com/apple-iphone-15/p/300729',
  );

  // Unsafe schemes & malformed URLs must return '' (NEVER raw input)
  assert.equal(sanitizeRetailerUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeRetailerUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitizeRetailerUrl('file:///etc/passwd'), '');
  assert.equal(sanitizeRetailerUrl('https://user:pass@www.amazon.in/dp/B0CHX1W1XY'), '');
  assert.equal(sanitizeRetailerUrl('not a valid url'), '');

  // SSRF check blocks private/loopback hosts
  assert.equal(isSafeHttpUrl('https://www.amazon.in/dp/B0CHX1W1XY'), true);
  assert.equal(isSafeServerFetchUrl('https://www.amazon.in/dp/B0CHX1W1XY'), true);
  assert.equal(isSafeServerFetchUrl('http://127.0.0.1:8080/admin'), false);
  assert.equal(isSafeServerFetchUrl('http://169.254.169.254/latest/meta-data/'), false);
  assert.equal(isSafeServerFetchUrl('http://10.0.0.1/internal'), false);
  assert.equal(isSafeServerFetchUrl('http://localhost:5000'), false);
});

// ---------------------------------------------------------------------------
// BUG-012: Admin Product CRUD Validation, Transactions & Zero Fabricated Metrics
// ---------------------------------------------------------------------------
test('BUG-012: createAdminProduct rejects unsafe URLs, invalid prices, duplicate stores, and defaults rating/reviews to 0', async (t) => {
  const origTx = prisma.$transaction;
  const origFindOrThrow = prisma.product.findUniqueOrThrow;
  const origFindUnique = prisma.product.findUnique;

  t.after(() => {
    prisma.$transaction = origTx;
    prisma.product.findUniqueOrThrow = origFindOrThrow;
    prisma.product.findUnique = origFindUnique;
  });

  // Reject unsafe productUrl
  await assert.rejects(
    () =>
      createAdminProduct(
        {
          body: {
            name: 'Test Phone',
            brand: 'Test',
            stores: [{ storeName: 'Amazon', currentPrice: 20000, productUrl: 'javascript:alert(1)' }],
          },
        } as unknown as Request,
        makeMockRes().res,
      ),
    /valid HTTP or HTTPS URL/,
  );

  // Reject negative/NaN price
  await assert.rejects(
    () =>
      createAdminProduct(
        {
          body: {
            name: 'Test Phone',
            brand: 'Test',
            stores: [{ storeName: 'Amazon', currentPrice: -500 }],
          },
        } as unknown as Request,
        makeMockRes().res,
      ),
    /positive finite number/,
  );

  // Reject duplicate stores
  await assert.rejects(
    () =>
      createAdminProduct(
        {
          body: {
            name: 'Test Phone',
            brand: 'Test',
            stores: [
              { storeName: 'Amazon', currentPrice: 20000 },
              { storeName: 'amazon', currentPrice: 21000 },
            ],
          },
        } as unknown as Request,
        makeMockRes().res,
      ),
    /Duplicate store entry/,
  );

  // Valid creation defaults rating=0, reviewCount=0 (not fabricated 4.5/50)
  let createdProductData: any = null;
  prisma.$transaction = (async (fn: any) =>
    fn({
      product: {
        create: async ({ data }: any) => {
          createdProductData = data;
          return { id: 'admin-prod-1', ...data };
        },
      },
      store: { upsert: async () => ({ id: 'st-1' }) },
      productStore: { create: async () => ({ id: 'ps-1' }) },
      priceHistory: { create: async () => ({ id: 'ph-1' }) },
    })) as any;

  // refreshProductAggregates calls prisma.product.findUnique
  prisma.product.findUnique = (async () => null) as any;
  prisma.product.findUniqueOrThrow = (async () => ({
    id: 'admin-prod-1',
    name: 'Valid Phone',
    rating: 0,
    reviewCount: 0,
    stores: [],
  })) as any;

  const mock = makeMockRes();
  await createAdminProduct(
    {
      body: {
        name: 'Valid Phone',
        brand: 'ValidBrand',
        stores: [{ storeName: 'Amazon', currentPrice: 25000, productUrl: 'https://www.amazon.in/dp/B0CHX1W1XY' }],
      },
    } as unknown as Request,
    mock.res,
  );
  assert.equal(mock.getStatus(), 201);
  assert.equal(createdProductData.rating, 0);
  assert.equal(createdProductData.reviewCount, 0);
});
