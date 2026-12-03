import { Request, Response } from 'express';
import prisma from '../utils/prisma';
import { HttpError, badRequest, notFound } from '../utils/http';
import {
  optionalBoolean,
  optionalNumber,
  optionalString,
  queryInt,
  queryString,
  requirePositiveNumber,
  requireString,
} from '../utils/validate';
import { refreshProductAggregates, resolveProductImageUrl } from '../services/productService';
import { checkActivePriceAlerts } from '../services/priceAlertMonitorService';
import { getSchedulerState } from '../jobs/priceAlertScheduler';
import { NotificationJobStatus } from '../generated/prisma';
import { isSafeHttpUrl, sanitizeRetailerUrl } from '../utils/urlSanitizer';
import { invalidateProductCaches } from './productController';

// -----------------------------------------------------------------------------
// 1. REPORTS & ANALYTICS
// -----------------------------------------------------------------------------

export const getAdminReports = async (_req: Request, res: Response): Promise<void> => {
  const [
    totalUsers,
    totalProducts,
    totalStores,
    totalListings,
    totalAlerts,
    activeAlerts,
    totalNotifications,
    notificationsByType,
    jobStats,
    recentUsers,
    recentNotifications,
    topTrackedProductsRaw,
    storesWithProducts,
  ] = await Promise.all([
    prisma.user.count(),
    prisma.product.count(),
    prisma.store.count(),
    prisma.productStore.count(),
    prisma.alert.count(),
    prisma.alert.count({ where: { isActive: true } }),
    prisma.notification.count(),
    prisma.notification.groupBy({
      by: ['type'],
      _count: { id: true },
    }),
    prisma.notificationJob.groupBy({
      by: ['status'],
      _count: { id: true },
    }),
    prisma.user.findMany({
      take: 5,
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, email: true, role: true, isBanned: true, createdAt: true },
    }),
    prisma.notification.findMany({
      take: 10,
      orderBy: { createdAt: 'desc' },
      include: {
        user: { select: { name: true, email: true } },
        product: { select: { id: true, name: true, brand: true, bestPrice: true } },
      },
    }),
    prisma.alert.groupBy({
      by: ['productId'],
      _count: { id: true },
      orderBy: { _count: { id: 'desc' } },
      take: 8,
    }),
    prisma.store.findMany({
      select: {
        id: true,
        name: true,
        slug: true,
        _count: { select: { products: true, bestProducts: true } },
      },
    }),
  ]);

  // Fetch product cards for top tracked products
  const topProductIds = topTrackedProductsRaw.map((t) => t.productId);
  const topProductsMap = new Map(
    (
      await prisma.product.findMany({
        where: { id: { in: topProductIds } },
        select: { id: true, name: true, brand: true, bestPrice: true, mrp: true, imageUrl: true },
      })
    ).map((p) => [p.id, p])
  );

  const topTracked = topTrackedProductsRaw.map((t) => ({
    product: topProductsMap.get(t.productId) || { id: t.productId, name: 'Unknown Device', brand: '' },
    alertsCount: t._count.id,
  }));

  const notificationCounts = Object.fromEntries(notificationsByType.map((n) => [n.type, n._count.id]));
  const jobsByStatus = Object.fromEntries(jobStats.map((j) => [j.status, j._count.id]));

  const scheduler = getSchedulerState();

  res.json({
    summary: {
      totalUsers,
      totalProducts,
      totalStores,
      totalListings,
      totalAlerts,
      activeAlerts,
      totalNotifications,
    },
    notifications: {
      priceDrops: notificationCounts['PRICE_DROP'] || 0,
      targetReached: notificationCounts['TARGET_REACHED'] || 0,
      backInStock: notificationCounts['BACK_IN_STOCK'] || 0,
      recommendations: notificationCounts['RECOMMENDATION'] || 0,
    },
    notificationJobs: {
      pending: jobsByStatus['PENDING'] || 0,
      processing: jobsByStatus['PROCESSING'] || 0,
      sent: jobsByStatus['SENT'] || 0,
      failed: jobsByStatus['FAILED'] || 0,
    },
    stores: storesWithProducts.map((s) => ({
      id: s.id,
      name: s.name,
      slug: s.slug,
      totalListings: s._count.products,
      bestPriceDeals: s._count.bestProducts,
    })),
    topTracked,
    recentUsers,
    recentNotifications: recentNotifications.map((n) => ({
      id: n.id,
      type: n.type,
      title: n.title,
      body: n.body,
      createdAt: n.createdAt.toISOString(),
      user: n.user,
      product: n.product,
    })),
    systemHealth: {
      monitorRunning: scheduler.isRunning,
      monitorIntervalMs: scheduler.intervalMs,
      cycleCount: scheduler.cycleCount,
      lastRunAt: scheduler.lastCycleFinishedAt?.toISOString() || null,
      serverTime: new Date().toISOString(),
    },
  });
};

// -----------------------------------------------------------------------------
// 2. PRODUCT MANAGEMENT (CRUD)
// -----------------------------------------------------------------------------

export const getAdminProducts = async (req: Request, res: Response): Promise<void> => {
  const page = queryInt(req.query.page, 1, { min: 1 });
  const limit = queryInt(req.query.limit, 20, { min: 1, max: 100 });
  const q = queryString(req.query.q)?.trim();
  const brand = queryString(req.query.brand)?.trim();
  const stockFilter = queryString(req.query.stock); // 'IN_STOCK' | 'OUT_OF_STOCK'

  const where: any = {};
  if (q) {
    where.OR = [
      { name: { contains: q, mode: 'insensitive' } },
      { brand: { contains: q, mode: 'insensitive' } },
      { category: { contains: q, mode: 'insensitive' } },
    ];
  }
  if (brand && brand !== 'all') {
    where.brand = { equals: brand, mode: 'insensitive' };
  }
  if (stockFilter === 'IN_STOCK') {
    where.stores = { some: { stockStatus: 'IN_STOCK' } };
  } else if (stockFilter === 'OUT_OF_STOCK') {
    where.stores = { none: { stockStatus: 'IN_STOCK' } };
  }

  const [total, products] = await Promise.all([
    prisma.product.count({ where }),
    prisma.product.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        bestStore: true,
        stores: {
          include: { store: true },
          orderBy: { currentPrice: 'asc' },
        },
        _count: { select: { alerts: true, watchers: true } },
      },
    }),
  ]);

  res.json({
    products: products.map((p) => {
      const stores = p.stores || [];
      const inStock = stores.some((s) => s.stockStatus === 'IN_STOCK');
      return {
        id: p.id,
        name: p.name,
        brand: p.brand,
        category: p.category,
        imageUrl: resolveProductImageUrl(p.imageUrl, p.brand, 'card'),
        rawImageUrl: p.imageUrl,
        mrp: p.mrp,
        bestPrice: p.bestPrice,
        bestStore: p.bestStore?.name || null,
        stockStatus: inStock ? 'IN_STOCK' : 'OUT_OF_STOCK',
        specs: p.specs,
        techSpecs: p.techSpecs,
        listingsCount: stores.length,
        alertsCount: p._count.alerts,
        stores: stores.map((s) => ({
          id: s.id,
          storeId: s.storeId,
          storeName: s.store.name,
          currentPrice: s.currentPrice,
          mrp: s.mrp,
          stockStatus: s.stockStatus,
          productUrl: s.productUrl,
        })),
        createdAt: p.createdAt.toISOString(),
      };
    }),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
};

export const getAdminProductById = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const product = await prisma.product.findUnique({
    where: { id },
    include: {
      bestStore: true,
      stores: {
        include: { store: true },
        orderBy: { currentPrice: 'asc' },
      },
      _count: { select: { alerts: true, watchers: true, wishlistedBy: true } },
    },
  });
  if (!product) throw notFound('Product not found');
  res.json({
    ...product,
    imageUrl: resolveProductImageUrl(product.imageUrl, product.brand, 'card'),
    rawImageUrl: product.imageUrl,
  });
};

interface ValidatedStoreInput {
  storeName: string;
  storeSlug: string;
  currentPrice: number;
  mrp?: number;
  productUrl: string;
  stockStatus: 'IN_STOCK' | 'LIMITED' | 'OUT_OF_STOCK';
}

const parsePositiveFiniteNumber = (val: unknown, field: string): number => {
  if (typeof val === 'string' && val.trim() === '') {
    throw badRequest(`${field} must be a positive number`);
  }
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n) || n <= 0) {
    throw badRequest(`${field} must be a positive finite number`);
  }
  return n;
};

const validateAdminStores = (rawStores: unknown, productName: string, fallbackMrp?: number): ValidatedStoreInput[] => {
  if (rawStores === undefined) return [];
  if (!Array.isArray(rawStores)) {
    throw badRequest('stores must be an array');
  }

  const seenSlugs = new Set<string>();
  const validated: ValidatedStoreInput[] = [];

  for (let i = 0; i < rawStores.length; i++) {
    const st = rawStores[i];
    if (!st || typeof st !== 'object') {
      throw badRequest(`stores[${i}] must be an object`);
    }

    const rawName = String(st.storeName ?? st.store ?? '').trim();
    if (!rawName) {
      throw badRequest(`stores[${i}].storeName is required`);
    }

    const storeSlug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!storeSlug) {
      throw badRequest(`stores[${i}].storeName is invalid`);
    }
    if (seenSlugs.has(storeSlug)) {
      throw badRequest(`Duplicate store entry for "${rawName}"`);
    }
    seenSlugs.add(storeSlug);

    const currentPrice = parsePositiveFiniteNumber(st.currentPrice, `stores[${i}].currentPrice`);
    let storeMrp: number | undefined;
    if (st.mrp !== undefined && st.mrp !== null && st.mrp !== '') {
      storeMrp = parsePositiveFiniteNumber(st.mrp, `stores[${i}].mrp`);
    } else if (fallbackMrp && fallbackMrp > 0) {
      storeMrp = fallbackMrp;
    }

    let productUrl = `https://www.google.com/search?q=${encodeURIComponent(productName)}`;
    if (st.productUrl !== undefined && st.productUrl !== null && String(st.productUrl).trim() !== '') {
      const rawUrl = String(st.productUrl).trim();
      if (!isSafeHttpUrl(rawUrl)) {
        throw badRequest(`stores[${i}].productUrl must be a valid HTTP or HTTPS URL`);
      }
      const sanitized = sanitizeRetailerUrl(rawUrl, rawName);
      if (!sanitized) {
        throw badRequest(`stores[${i}].productUrl is invalid`);
      }
      productUrl = sanitized;
    }

    const rawStock = String(st.stockStatus || 'IN_STOCK').toUpperCase();
    if (!['IN_STOCK', 'LIMITED', 'OUT_OF_STOCK'].includes(rawStock)) {
      throw badRequest(`stores[${i}].stockStatus must be IN_STOCK, LIMITED, or OUT_OF_STOCK`);
    }

    validated.push({
      storeName: rawName,
      storeSlug,
      currentPrice,
      mrp: storeMrp,
      productUrl,
      stockStatus: rawStock as 'IN_STOCK' | 'LIMITED' | 'OUT_OF_STOCK',
    });
  }

  return validated;
};

export const createAdminProduct = async (req: Request, res: Response): Promise<void> => {
  const name = requireString(req.body, 'name', { min: 2, max: 200 });
  const brand = requireString(req.body, 'brand', { min: 2, max: 80 });
  const category = optionalString(req.body, 'category') || 'Mobiles';
  const imageUrl = optionalString(req.body, 'imageUrl');
  if (imageUrl && !isSafeHttpUrl(imageUrl)) {
    throw badRequest('imageUrl must be a valid HTTP or HTTPS URL');
  }

  const mrpRaw = req.body?.mrp;
  let mrp: number | undefined;
  if (mrpRaw !== undefined && mrpRaw !== null && mrpRaw !== '') {
    mrp = parsePositiveFiniteNumber(mrpRaw, 'mrp');
  }

  const ratingRaw = optionalNumber(req.body, 'rating');
  if (ratingRaw !== undefined && (!Number.isFinite(ratingRaw) || ratingRaw < 0 || ratingRaw > 5)) {
    throw badRequest('rating must be between 0 and 5');
  }
  const reviewCountRaw = optionalNumber(req.body, 'reviewCount');
  if (reviewCountRaw !== undefined && (!Number.isInteger(reviewCountRaw) || reviewCountRaw < 0)) {
    throw badRequest('reviewCount must be a non-negative integer');
  }

  const specs = Array.isArray(req.body?.specs) ? req.body.specs.map(String) : [];
  const techSpecs = typeof req.body?.techSpecs === 'object' && req.body?.techSpecs !== null ? req.body.techSpecs : {};
  const description = optionalString(req.body, 'description');

  const validatedStores = validateAdminStores(req.body?.stores, name, mrp);

  const productId = await prisma.$transaction(async (tx) => {
    const product = await tx.product.create({
      data: {
        name,
        brand,
        category,
        imageUrl: imageUrl || null,
        mrp: mrp ?? null,
        specs,
        techSpecs,
        description: description || null,
        rating: ratingRaw ?? 0,
        reviewCount: reviewCountRaw ?? 0,
      },
    });

    for (const st of validatedStores) {
      const store = await tx.store.upsert({
        where: { slug: st.storeSlug },
        update: { name: st.storeName },
        create: { name: st.storeName, slug: st.storeSlug },
      });

      const storeListing = await tx.productStore.create({
        data: {
          productId: product.id,
          storeId: store.id,
          currentPrice: st.currentPrice,
          mrp: st.mrp ?? st.currentPrice,
          productUrl: st.productUrl,
          stockStatus: st.stockStatus,
        },
      });

      await tx.priceHistory.create({
        data: {
          productStoreId: storeListing.id,
          price: st.currentPrice,
        },
      });
    }

    return product.id;
  });

  await refreshProductAggregates(productId);
  await invalidateProductCaches(productId, name);

  const full = await prisma.product.findUniqueOrThrow({
    where: { id: productId },
    include: { bestStore: true, stores: { include: { store: true } } },
  });

  res.status(201).json({
    success: true,
    message: `Product "${full.name}" successfully created`,
    product: full,
  });
};

export const updateAdminProduct = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const existing = await prisma.product.findUnique({
    where: { id },
    include: { stores: true },
  });
  if (!existing) throw notFound('Product not found');

  const name = optionalString(req.body, 'name');
  const brand = optionalString(req.body, 'brand');
  const category = optionalString(req.body, 'category');
  const imageUrl = optionalString(req.body, 'imageUrl');
  if (imageUrl && !isSafeHttpUrl(imageUrl)) {
    throw badRequest('imageUrl must be a valid HTTP or HTTPS URL');
  }

  const mrpRaw = req.body?.mrp;
  let mrp: number | undefined;
  if (mrpRaw !== undefined && mrpRaw !== null && mrpRaw !== '') {
    mrp = parsePositiveFiniteNumber(mrpRaw, 'mrp');
  }

  const ratingRaw = optionalNumber(req.body, 'rating');
  if (ratingRaw !== undefined && (!Number.isFinite(ratingRaw) || ratingRaw < 0 || ratingRaw > 5)) {
    throw badRequest('rating must be between 0 and 5');
  }
  const reviewCountRaw = optionalNumber(req.body, 'reviewCount');
  if (reviewCountRaw !== undefined && (!Number.isInteger(reviewCountRaw) || reviewCountRaw < 0)) {
    throw badRequest('reviewCount must be a non-negative integer');
  }

  const specs = Array.isArray(req.body?.specs) ? req.body.specs.map(String) : undefined;
  const techSpecs = typeof req.body?.techSpecs === 'object' && req.body?.techSpecs !== null ? req.body.techSpecs : undefined;
  const description = optionalString(req.body, 'description');

  const validatedStores = validateAdminStores(req.body?.stores, name || existing.name, mrp ?? existing.mrp ?? undefined);

  await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id },
      data: {
        ...(name ? { name } : {}),
        ...(brand ? { brand } : {}),
        ...(category ? { category } : {}),
        ...(imageUrl !== undefined ? { imageUrl: imageUrl || null } : {}),
        ...(mrp !== undefined ? { mrp } : {}),
        ...(ratingRaw !== undefined ? { rating: ratingRaw } : {}),
        ...(reviewCountRaw !== undefined ? { reviewCount: reviewCountRaw } : {}),
        ...(specs !== undefined ? { specs } : {}),
        ...(techSpecs !== undefined ? { techSpecs } : {}),
        ...(description !== undefined ? { description } : {}),
      },
    });

    for (const st of validatedStores) {
      const store = await tx.store.upsert({
        where: { slug: st.storeSlug },
        update: { name: st.storeName },
        create: { name: st.storeName, slug: st.storeSlug },
      });

      const existingListing = existing.stores.find((s) => s.storeId === store.id);
      if (existingListing) {
        const priceChanged = existingListing.currentPrice !== st.currentPrice;
        await tx.productStore.update({
          where: { id: existingListing.id },
          data: {
            currentPrice: st.currentPrice,
            mrp: st.mrp ?? existingListing.mrp,
            productUrl: st.productUrl,
            stockStatus: st.stockStatus,
            lastCheckedAt: new Date(),
          },
        });

        if (priceChanged) {
          await tx.priceHistory.create({
            data: { productStoreId: existingListing.id, price: st.currentPrice },
          });
        }
      } else {
        const createdListing = await tx.productStore.create({
          data: {
            productId: id,
            storeId: store.id,
            currentPrice: st.currentPrice,
            mrp: st.mrp ?? st.currentPrice,
            productUrl: st.productUrl,
            stockStatus: st.stockStatus,
          },
        });
        await tx.priceHistory.create({
          data: { productStoreId: createdListing.id, price: st.currentPrice },
        });
      }
    }
  });

  await refreshProductAggregates(id);
  await invalidateProductCaches(id, name || existing.name);

  const updated = await prisma.product.findUniqueOrThrow({
    where: { id },
    include: { bestStore: true, stores: { include: { store: true } } },
  });

  res.json({
    success: true,
    message: `Product "${updated.name}" updated successfully`,
    product: updated,
  });
};

export const deleteAdminProduct = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const existing = await prisma.product.findUnique({
    where: { id },
    select: { id: true, name: true },
  });
  if (!existing) throw notFound('Product not found');

  await prisma.$transaction(async (tx) => {
    await tx.notificationJob.deleteMany({ where: { productId: id } });
    await tx.notification.deleteMany({ where: { productId: id } });
    await tx.alert.deleteMany({ where: { productId: id } });
    await tx.watchlist.deleteMany({ where: { productId: id } });
    await tx.wishlist.deleteMany({ where: { productId: id } });
    await tx.priceHistory.deleteMany({ where: { productStore: { productId: id } } });
    await tx.productStore.deleteMany({ where: { productId: id } });
    await tx.product.delete({ where: { id } });
  });

  await invalidateProductCaches(id, existing.name);

  res.json({
    success: true,
    message: `Product "${existing.name}" and associated records successfully deleted`,
  });
};

// -----------------------------------------------------------------------------
// 3. USER MANAGEMENT
// -----------------------------------------------------------------------------

export const getAdminUsers = async (req: Request, res: Response): Promise<void> => {
  const page = queryInt(req.query.page, 1, { min: 1 });
  const limit = queryInt(req.query.limit, 20, { min: 1, max: 100 });
  const q = queryString(req.query.q)?.trim();
  const roleFilter = queryString(req.query.role); // 'USER' | 'ADMIN'

  const where: any = {};
  if (q) {
    where.OR = [
      { name: { contains: q, mode: 'insensitive' } },
      { email: { contains: q, mode: 'insensitive' } },
    ];
  }
  if (roleFilter && (roleFilter === 'USER' || roleFilter === 'ADMIN')) {
    where.role = roleFilter;
  }

  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        role: true,
        isBanned: true,
        createdAt: true,
        _count: {
          select: { alerts: true, watchlist: true, wishlist: true },
        },
      },
    }),
  ]);

  res.json({
    users: users.map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      phone: u.phone,
      role: u.role,
      isBanned: u.isBanned,
      alertsCount: u._count.alerts,
      watchlistCount: u._count.watchlist,
      wishlistCount: u._count.wishlist,
      createdAt: u.createdAt.toISOString(),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
};

export const updateAdminUserRole = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const role = requireString(req.body, 'role') as 'USER' | 'ADMIN';
  if (role !== 'USER' && role !== 'ADMIN') throw badRequest('Role must be USER or ADMIN');

  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw notFound('User not found');

  // Prevent accidental self-demotion
  if (req.user?.id === user.id && role === 'USER') {
    throw badRequest('You cannot demote your own account');
  }

  const updated = await prisma.user.update({
    where: { id },
    data: { role },
    select: { id: true, name: true, email: true, role: true },
  });

  res.json({
    success: true,
    message: `Role for ${updated.name} updated to ${updated.role}`,
    user: updated,
  });
};

export const toggleAdminUserBan = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw notFound('User not found');

  if (req.user?.id === user.id) {
    throw badRequest('You cannot suspend your own account');
  }

  const newBanState = !user.isBanned;
  const updated = await prisma.user.update({
    where: { id },
    data: { isBanned: newBanState },
    select: { id: true, name: true, email: true, isBanned: true },
  });

  res.json({
    success: true,
    message: `User ${updated.name} has been ${newBanState ? 'suspended' : 'reactivated'}`,
    user: updated,
  });
};

export const deleteAdminUser = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const user = await prisma.user.findUnique({ where: { id } });
  if (!user) throw notFound('User not found');

  if (req.user?.id === user.id) {
    throw badRequest('You cannot delete your own account');
  }

  await prisma.user.delete({ where: { id } });
  res.json({ success: true, message: `Account for ${user.email} was deleted` });
};

// -----------------------------------------------------------------------------
// 4. NOTIFICATION QUEUE & MONITOR ACTIONS
// -----------------------------------------------------------------------------

export const getAdminNotificationQueue = async (req: Request, res: Response): Promise<void> => {
  const page = queryInt(req.query.page, 1, { min: 1 });
  const limit = queryInt(req.query.limit, 25, { min: 1, max: 100 });
  const statusFilter = queryString(req.query.status); // PENDING, PROCESSING, SENT, FAILED

  const where: any = {};
  if (statusFilter && ['PENDING', 'PROCESSING', 'SENT', 'FAILED'].includes(statusFilter)) {
    where.status = statusFilter;
  }

  const [total, jobs] = await Promise.all([
    prisma.notificationJob.count({ where }),
    prisma.notificationJob.findMany({
      where,
      skip: (page - 1) * limit,
      take: limit,
      orderBy: { createdAt: 'desc' },
      include: {
        alert: {
          include: {
            user: { select: { name: true, email: true } },
            product: { select: { id: true, name: true, brand: true, bestPrice: true } },
          },
        },
      },
    }),
  ]);

  res.json({
    jobs: jobs.map((j) => ({
      id: j.id,
      jobType: j.jobType,
      status: j.status,
      triggerPrice: j.triggerPrice,
      previousPrice: j.previousPrice,
      targetPrice: j.targetPrice,
      attempts: j.attempts,
      maxAttempts: j.maxAttempts,
      error: j.lastError,
      user: j.alert?.user || null,
      product: j.alert?.product || null,
      createdAt: j.createdAt.toISOString(),
      updatedAt: j.updatedAt.toISOString(),
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
    },
  });
};

export const retryAdminNotificationJob = async (req: Request, res: Response): Promise<void> => {
  const id = String(req.params.id);
  const job = await prisma.notificationJob.findUnique({ where: { id } });
  if (!job) throw notFound('Notification job not found');

  const updated = await prisma.notificationJob.update({
    where: { id },
    data: {
      status: NotificationJobStatus.PENDING,
      attempts: 0,
      lastError: null,
      lockedAt: null,
      lockedBy: null,
    },
  });

  res.json({
    success: true,
    message: `Job ${id} reset to PENDING for next monitoring cycle dispatch`,
    job: updated,
  });
};

export const triggerAdminMonitorCycle = async (_req: Request, res: Response): Promise<void> => {
  const result = await checkActivePriceAlerts();
  res.json({
    success: true,
    message: 'Price and restock alert cycle executed manually',
    result,
  });
};
