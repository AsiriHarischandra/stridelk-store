-- Migration A (additive): SwiftDrop's full status vocabulary.
-- Enum values are added in their own migration so that migration B can use them.
-- AlterEnum
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'AT_HUB';
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'DELIVERY_ATTEMPT_FAILED';
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'RETURNING';
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'RETURNED';
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
ALTER TYPE "DeliveryStatus" ADD VALUE IF NOT EXISTS 'UNKNOWN';

-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'RETURNED';
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'CANCELLED';
