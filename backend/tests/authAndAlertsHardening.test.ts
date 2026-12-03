import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcryptjs';
import prisma from '../src/utils/prisma';
import {
  changePassword,
  setPriceNotification,
  setStockNotification,
  testBackInStockEmail,
  testPriceAlertEmail,
} from '../src/controllers/userController';
import { setTransporterForTesting } from '../src/services/emailService';
import type { Request, Response } from 'express';

const makeMockRes = () => {
  let statusCode = 200;
  let body: any = null;
  let ended = false;
  const res: Partial<Response> = {
    status: (s: number) => {
      statusCode = s;
      return res as Response;
    },
    json: (b: any) => {
      body = b;
      return res as Response;
    },
    end: () => {
      ended = true;
      return res as Response;
    },
  };
  return {
    res: res as Response,
    getStatus: () => statusCode,
    getBody: () => body,
    isEnded: () => ended,
  };
};

// ---------------------------------------------------------------------------
// BUG-004: OAuth Users Initial Password Setup vs Change Password
// ---------------------------------------------------------------------------
test('BUG-004: OAuth-only user (hasPassword=false) can set initial password without currentPassword', async (t) => {
  const origFindUnique = prisma.user.findUnique;
  const origUpdate = prisma.user.update;

  let updatedData: any = null;
  t.after(() => {
    prisma.user.findUnique = origFindUnique;
    prisma.user.update = origUpdate;
  });

  prisma.user.findUnique = (async () => ({
    id: 'oauth-user-1',
    email: 'oauth@example.com',
    password: '$2a$10$randomunusablehashvalue',
    hasPassword: false,
  })) as any;

  prisma.user.update = (async ({ data }: any) => {
    updatedData = data;
    return { id: 'oauth-user-1', ...data };
  }) as any;

  const req = {
    user: { id: 'oauth-user-1', email: 'oauth@example.com' },
    body: { newPassword: 'MyNewStrongPassword123!' },
  } as unknown as Request;
  const mock = makeMockRes();

  await changePassword(req, mock.res);
  assert.equal(mock.getStatus(), 204);
  assert.equal(updatedData.hasPassword, true);
  assert.equal(await bcrypt.compare('MyNewStrongPassword123!', updatedData.password), true);
});

test('BUG-004: Existing password user (hasPassword=true) must provide correct currentPassword', async (t) => {
  const origFindUnique = prisma.user.findUnique;
  t.after(() => {
    prisma.user.findUnique = origFindUnique;
  });

  const currentHash = await bcrypt.hash('CorrectOldPass123!', 10);
  prisma.user.findUnique = (async () => ({
    id: 'local-user-1',
    email: 'local@example.com',
    password: currentHash,
    hasPassword: true,
  })) as any;

  const reqWrong = {
    user: { id: 'local-user-1', email: 'local@example.com' },
    body: { currentPassword: 'WrongPassword!', newPassword: 'NewPassword123!' },
  } as unknown as Request;

  await assert.rejects(() => changePassword(reqWrong, makeMockRes().res), /Current password is incorrect/);
});

// ---------------------------------------------------------------------------
// BUG-005 & BUG-006: Arbitrary Email Relay Prevention & Honest Delivery Status
// ---------------------------------------------------------------------------
test('BUG-005 & BUG-006: setPriceNotification rejects arbitrary email override and reports emailSent=false when SMTP fails', async (t) => {
  const origUserFind = prisma.user.findUnique;
  const origProductFind = prisma.product.findUnique;
  const origTx = prisma.$transaction;
  const origWatchlistUpsert = prisma.watchlist.upsert;

  t.after(() => {
    prisma.user.findUnique = origUserFind;
    prisma.product.findUnique = origProductFind;
    prisma.$transaction = origTx;
    prisma.watchlist.upsert = origWatchlistUpsert;
    setTransporterForTesting(null);
  });

  prisma.user.findUnique = (async () => ({
    id: 'u-email-1',
    email: 'owner@example.com',
    name: 'Owner',
    isBanned: false,
  })) as any;

  prisma.product.findUnique = (async () => ({
    id: 'prod-1',
    name: 'Test Phone',
    brand: 'TestBrand',
    bestPrice: 25000,
    mrp: 30000,
    bestStoreId: 'store-1',
    bestStore: { id: 'store-1', name: 'Amazon' },
    stores: [
      {
        storeId: 'store-1',
        stockStatus: 'IN_STOCK',
        productUrl: 'https://www.amazon.in/dp/B001',
        store: { id: 'store-1', name: 'Amazon' },
      },
    ],
  })) as any;

  prisma.$transaction = (async (fn: any) =>
    fn({
      alert: {
        findFirst: async () => null,
        create: async ({ data }: any) => ({ id: 'alert-1', ...data }),
      },
    })) as any;

  prisma.watchlist.upsert = (async () => ({ id: 'wl-1' })) as any;

  // 1. Arbitrary recipient override must be rejected with 403
  const spoofReq = {
    user: { id: 'u-email-1', email: 'owner@example.com' },
    body: { productId: 'prod-1', targetPrice: 22000, email: 'victim@attacker.com' },
  } as unknown as Request;
  await assert.rejects(() => setPriceNotification(spoofReq, makeMockRes().res), /own account email/);

  await assert.rejects(
    () =>
      testPriceAlertEmail(
        {
          user: { id: 'u-email-1', email: 'owner@example.com' },
          body: { productId: 'prod-1', email: 'victim@attacker.com' },
        } as unknown as Request,
        makeMockRes().res,
      ),
    /own account email/,
  );

  await assert.rejects(
    () =>
      testBackInStockEmail(
        {
          user: { id: 'u-email-1', email: 'owner@example.com' },
          body: { productId: 'prod-1', email: 'victim@attacker.com' },
        } as unknown as Request,
        makeMockRes().res,
      ),
    /own account email/,
  );

  // 2. When SMTP fails/throws, alert is still saved but response honestly returns emailSent: false
  setTransporterForTesting({
    sendMail: async () => {
      throw new Error('SMTP connection refused');
    },
  } as any);

  const validReq = {
    user: { id: 'u-email-1', email: 'owner@example.com' },
    body: { productId: 'prod-1', targetPrice: 22000 },
  } as unknown as Request;
  const mock = makeMockRes();
  await setPriceNotification(validReq, mock.res);

  assert.equal(mock.getStatus(), 200);
  assert.equal(mock.getBody().success, true);
  assert.equal(mock.getBody().emailSent, false);
  assert.match(mock.getBody().message, /could not be sent/i);
});

// ---------------------------------------------------------------------------
// BUG-007: Stock Notification Toggle Preserves Price Alert State
// ---------------------------------------------------------------------------
test('BUG-007: setStockNotification preserves existing targetPrice, notifyPrice, triggeredAt, and creates stock-only alerts cleanly', async (t) => {
  const origUserFind = prisma.user.findUnique;
  const origProductFind = prisma.product.findUnique;
  const origTx = prisma.$transaction;
  const origWatchlistUpsert = prisma.watchlist.upsert;

  t.after(() => {
    prisma.user.findUnique = origUserFind;
    prisma.product.findUnique = origProductFind;
    prisma.$transaction = origTx;
    prisma.watchlist.upsert = origWatchlistUpsert;
  });

  prisma.user.findUnique = (async () => ({
    id: 'u-stock-1',
    email: 'stock@example.com',
    isBanned: false,
  })) as any;

  prisma.product.findUnique = (async () => ({
    id: 'prod-stock-1',
    name: 'OnePlus 13',
    brand: 'OnePlus',
    bestPrice: 54999,
    stores: [{ stockStatus: 'OUT_OF_STOCK' }],
  })) as any;

  prisma.watchlist.upsert = (async () => ({ id: 'wl-stock' })) as any;

  // Case A: Existing price alert with targetPrice=48000 and triggeredAt set
  let updatePayload: any = null;
  const triggeredDate = new Date('2026-10-01T00:00:00Z');
  prisma.$transaction = (async (fn: any) =>
    fn({
      alert: {
        findFirst: async () => ({
          id: 'existing-alert-1',
          userId: 'u-stock-1',
          productId: 'prod-stock-1',
          targetPrice: 48000,
          notifyPrice: true,
          triggeredAt: triggeredDate,
          lastNotifiedPrice: 47500,
          lastStockStatus: 'OUT_OF_STOCK',
          notifyStock: false,
        }),
        update: async ({ data }: any) => {
          updatePayload = data;
          return { id: 'existing-alert-1', targetPrice: 48000, notifyPrice: true, triggeredAt: triggeredDate, ...data };
        },
      },
    })) as any;

  const mockToggleOn = makeMockRes();
  await setStockNotification(
    {
      user: { id: 'u-stock-1', email: 'stock@example.com' },
      body: { productId: 'prod-stock-1', notifyStock: true },
    } as unknown as Request,
    mockToggleOn.res,
  );
  assert.equal(mockToggleOn.getStatus(), 200);
  assert.equal(updatePayload.notifyStock, true);
  assert.equal(updatePayload.targetPrice, undefined);
  assert.equal(updatePayload.triggeredAt, undefined);
  assert.equal(updatePayload.notifyPrice, undefined);

  // Case B: New stock-only alert must NOT activate price notifications
  let createdPayload: any = null;
  prisma.$transaction = (async (fn: any) =>
    fn({
      alert: {
        findFirst: async () => null,
        create: async ({ data }: any) => {
          createdPayload = data;
          return { id: 'new-stock-alert', ...data };
        },
      },
    })) as any;

  const mockCreateStock = makeMockRes();
  await setStockNotification(
    {
      user: { id: 'u-stock-1', email: 'stock@example.com' },
      body: { productId: 'prod-stock-1', notifyStock: true },
    } as unknown as Request,
    mockCreateStock.res,
  );
  assert.equal(mockCreateStock.getStatus(), 200);
  assert.equal(createdPayload.notifyPrice, false);
  assert.equal(createdPayload.notifyStock, true);
  assert.equal(createdPayload.targetPrice, 0);
});
