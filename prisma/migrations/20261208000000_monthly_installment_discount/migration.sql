-- Registra descontos sem modificar valores ou pagamentos antigos.
ALTER TABLE "Installment" ADD COLUMN "settledByDiscount" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "InstallmentDiscount" (
  "id" TEXT NOT NULL,
  "operationId" TEXT NOT NULL,
  "agreementId" TEXT NOT NULL,
  "installmentId" TEXT NOT NULL,
  "adminUserId" TEXT NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "InstallmentDiscount_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "InstallmentDiscount_operationId_installmentId_key" ON "InstallmentDiscount"("operationId", "installmentId");
CREATE INDEX "InstallmentDiscount_agreementId_createdAt_idx" ON "InstallmentDiscount"("agreementId", "createdAt");
ALTER TABLE "InstallmentDiscount" ADD CONSTRAINT "InstallmentDiscount_agreementId_fkey" FOREIGN KEY ("agreementId") REFERENCES "Agreement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "InstallmentDiscount" ADD CONSTRAINT "InstallmentDiscount_installmentId_fkey" FOREIGN KEY ("installmentId") REFERENCES "Installment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
