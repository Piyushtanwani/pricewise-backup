import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildBuyRedirectUrl, isSafeHttpUrl, normalizeApiBase } from '../src/utils/urlHelpers.ts';

test('normalizeApiBase handles local, relative, production, and trailing slash URLs', () => {
  assert.equal(normalizeApiBase(undefined), '/api');
  assert.equal(normalizeApiBase(''), '/api');
  assert.equal(normalizeApiBase('/api/'), '/api');
  assert.equal(normalizeApiBase('http://localhost:5000'), 'http://localhost:5000/api');
  assert.equal(normalizeApiBase('http://localhost:5000/api/'), 'http://localhost:5000/api');
  assert.equal(normalizeApiBase('https://api.pricewise.example.com/'), 'https://api.pricewise.example.com/api');
  assert.equal(normalizeApiBase('https://api.pricewise.example.com/api/'), 'https://api.pricewise.example.com/api');
});

test('buildBuyRedirectUrl encodes product IDs and store names across all environments', () => {
  assert.equal(
    buildBuyRedirectUrl('prod-123', 'Amazon India', 'http://localhost:5000'),
    'http://localhost:5000/api/products/prod-123/buy?store=Amazon%20India',
  );
  assert.equal(
    buildBuyRedirectUrl('prod-123', 'Vijay Sales & Co', '/api'),
    '/api/products/prod-123/buy?store=Vijay%20Sales%20%26%20Co',
  );
  assert.equal(
    buildBuyRedirectUrl('prod/123', 'Croma', 'https://api.pricewise.app/api/'),
    'https://api.pricewise.app/api/products/prod%2F123/buy?store=Croma',
  );
  assert.equal(
    buildBuyRedirectUrl('prod-123', undefined, 'https://api.pricewise.app/'),
    'https://api.pricewise.app/api/products/prod-123/buy',
  );
});

test('isSafeHttpUrl rejects javascript:, data:, file:, embedded credentials, and malformed URLs', () => {
  assert.equal(isSafeHttpUrl('https://www.amazon.in/dp/B001'), true);
  assert.equal(isSafeHttpUrl('http://flipkart.com/p/itm123'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
  assert.equal(isSafeHttpUrl('https://user:pass@amazon.in/dp/1'), false);
  assert.equal(isSafeHttpUrl('not a url'), false);
  assert.equal(isSafeHttpUrl(''), false);
});
