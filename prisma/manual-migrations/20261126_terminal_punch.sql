BEGIN;
-- CreateTable
CREATE TABLE "TerminalPunch" (
    "id" SERIAL NOT NULL,
    "mac" TEXT NOT NULL,
    "serial" TEXT NOT NULL,
    "badge" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "employeeId" INTEGER,
    "direction" TEXT,
    "workHourId" INTEGER,
    "issue" TEXT,
    "affectedHourId" INTEGER,
    "reviewedBy" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "correctedTime" TIMESTAMP(3),

    CONSTRAINT "TerminalPunch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TerminalBadge" (
    "mac" TEXT NOT NULL,
    "badge" TEXT NOT NULL,
    "employeeId" INTEGER NOT NULL,

    CONSTRAINT "TerminalBadge_pkey" PRIMARY KEY ("mac","badge")
);

-- CreateIndex
CREATE INDEX "TerminalPunch_employeeId_occurredAt_idx" ON "TerminalPunch"("employeeId", "occurredAt");

-- CreateIndex
CREATE INDEX "TerminalPunch_issue_idx" ON "TerminalPunch"("issue");

-- CreateIndex
CREATE UNIQUE INDEX "TerminalPunch_mac_serial_key" ON "TerminalPunch"("mac", "serial");

-- AddForeignKey
ALTER TABLE "TerminalBadge" ADD CONSTRAINT "TerminalBadge_employeeId_fkey" FOREIGN KEY ("employeeId") REFERENCES "Employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
