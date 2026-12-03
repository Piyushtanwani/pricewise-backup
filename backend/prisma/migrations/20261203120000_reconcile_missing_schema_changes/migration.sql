-- CreateEnum
CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');

-- CreateEnum
CREATE TYPE "NotificationJobStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED');

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'BACK_IN_STOCK';

-- AlterTable
ALTER TABLE "Alert" ADD COLUMN     "lastCheckedPrice" DOUBLE PRECISION,
ADD COLUMN     "lastNotifiedPrice" DOUBLE PRECISION,
ADD COLUMN     "lastStockStatus" "StockStatus",
ADD COLUMN     "notifyStock" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "stockNotifiedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "isBanned" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "role" "Role" NOT NULL DEFAULT 'USER';

-- CreateTable
CREATE TABLE "NotificationJob" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "jobType" "NotificationType" NOT NULL DEFAULT 'PRICE_DROP',
    "triggerPrice" DOUBLE PRECISION,
    "previousPrice" DOUBLE PRECISION,
    "targetPrice" DOUBLE PRECISION,
    "status" "NotificationJobStatus" NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "lastError" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lockedBy" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NotificationJob_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "NotificationJob_status_createdAt_idx" ON "NotificationJob"("status", "createdAt");

-- CreateIndex
CREATE INDEX "NotificationJob_alertId_idx" ON "NotificationJob"("alertId");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationJob_alertId_triggerPrice_jobType_key" ON "NotificationJob"("alertId", "triggerPrice", "jobType");

-- AddForeignKey
ALTER TABLE "NotificationJob" ADD CONSTRAINT "NotificationJob_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "Alert"("id") ON DELETE CASCADE ON UPDATE CASCADE;
