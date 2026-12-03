import './setup';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transporter } from 'nodemailer';
import prisma from '../src/utils/prisma';
import { requireIsolatedTestDatabase, verifyConnectedTestDatabaseIdentity } from './testDbGuard';
import { checkActivePriceAlerts } from '../src/services/priceAlertMonitorService';
import { setTransporterForTesting } from '../src/services/emailService';

test('Sentinel Catalog Isolation: unrelated catalog records remain untouched across alert monitoring and fixture cleanup', async () => {
  requireIsolatedTestDatabase();
  const identity = await verifyConnectedTestDatabaseIdentity(prisma);
  assert.ok(identity.dbName.endsWith('_test'));

  const uid = `sentinel-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const mockTransporter = {
    sendMail: async () => ({ messageId: `mock-sentinel-${Date.now()}` }),
  };
  setTransporterForTesting(mockTransporter as unknown as Transporter);

  const sentinelStore = await prisma.store.create({
    data: { name: `Sentinel Store ${uid}`, slug: `sentinel-store-${uid}` },
  });
  const sentinelProduct = await prisma.product.create({
    data: {
      name: `Sentinel Unrelated Phone ${uid}`,
      brand: 'SentinelBrand',
      category: 'Mobiles',
      bestPrice: 54999,
      mrp: 59999,
      bestStoreId: sentinelStore.id,
      stores: {
        create: {
          storeId: sentinelStore.id,
          currentPrice: 54999,
          mrp: 59999,
          productUrl: `https://example.com/sentinel/${uid}`,
          stockStatus: 'IN_STOCK',
          lastCheckedAt: new Date(),
        },
      },
    },
    include: { stores: true },
  });

  // Separate synthetic alert fixture
  const testStore = await prisma.store.create({
    data: { name: `Fixture Store ${uid}`, slug: `fixture-store-${uid}` },
  });
  const testProduct = await prisma.product.create({
    data: {
      name: `Fixture Phone ${uid}`,
      brand: 'FixtureBrand',
      category: 'Mobiles',
      bestPrice: 19999,
      mrp: 24999,
      bestStoreId: testStore.id,
      stores: {
        create: {
          storeId: testStore.id,
          currentPrice: 19999,
          mrp: 24999,
          productUrl: `https://example.com/fixture/${uid}`,
          stockStatus: 'IN_STOCK',
          lastCheckedAt: new Date(),
        },
      },
    },
  });
  const testUser = await prisma.user.create({
    data: {
      email: `sentinel-fixture-${uid}@example.com`,
      name: 'Sentinel Fixture User',
      password: 'password123',
    },
  });
  const testAlert = await prisma.alert.create({
    data: {
      userId: testUser.id,
      productId: testProduct.id,
      targetPrice: 21000,
      notifyEmail: true,
      notifyInApp: true,
      notifyPrice: true,
      isActive: true,
    },
  });

  try {
    await checkActivePriceAlerts();

    const reloadedProduct = await prisma.product.findUnique({
      where: { id: sentinelProduct.id },
      include: { stores: true },
    });
    assert.ok(reloadedProduct, 'Sentinel product must still exist');
    assert.equal(reloadedProduct.name, sentinelProduct.name);
    assert.equal(reloadedProduct.bestPrice, 54999);
    assert.equal(reloadedProduct.mrp, 59999);
    assert.equal(reloadedProduct.bestStoreId, sentinelStore.id);
    assert.equal(reloadedProduct.stores.length, 1);
    assert.equal(reloadedProduct.stores[0].currentPrice, 54999);
    assert.equal(reloadedProduct.stores[0].stockStatus, 'IN_STOCK');
  } finally {
    setTransporterForTesting(null);
    await prisma.notificationJob.deleteMany({ where: { alertId: testAlert.id } });
    await prisma.notification.deleteMany({ where: { userId: testUser.id } });
    await prisma.alert.deleteMany({ where: { id: testAlert.id } });
    await prisma.productStore.deleteMany({
      where: { productId: { in: [testProduct.id, sentinelProduct.id] } },
    });
    await prisma.product.deleteMany({
      where: { id: { in: [testProduct.id, sentinelProduct.id] } },
    });
    await prisma.store.deleteMany({
      where: { id: { in: [testStore.id, sentinelStore.id] } },
    });
    await prisma.user.deleteMany({ where: { id: testUser.id } });
  }
});
