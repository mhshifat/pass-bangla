ALTER TABLE "AuditLog" ADD COLUMN "country" TEXT, ADD COLUMN "city" TEXT, ADD COLUMN "source" TEXT, ADD COLUMN "deviceId" TEXT;
CREATE INDEX "AuditLog_companyId_deviceId_idx" ON "AuditLog"("companyId", "deviceId");

CREATE TABLE "KnownDevice" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "deviceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "lastIp" TEXT,
    "lastCountry" TEXT,
    "lastCity" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    CONSTRAINT "KnownDevice_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "KnownDevice_companyId_userId_deviceId_key" ON "KnownDevice"("companyId", "userId", "deviceId");
CREATE INDEX "KnownDevice_companyId_lastSeenAt_idx" ON "KnownDevice"("companyId", "lastSeenAt");

CREATE TABLE "AccessBlock" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccessBlock_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AccessBlock_companyId_type_value_key" ON "AccessBlock"("companyId", "type", "value");
