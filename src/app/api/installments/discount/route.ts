import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { fail, requireSession } from "@/lib/api";
import { allocateDiscountCents, capitalizedInstallmentCents } from "@/lib/finance";

class DiscountConflict extends Error {}
const cents = (value: number) => Math.round(value * 100);

export async function POST(req: NextRequest) {
  const auth = await requireSession(req, "ADMIN");
  if (auth.error) return auth.error;
  const adminId = auth.session!.userId;
  if (adminId !== "admin_flauzino") return fail("Apenas o administrador Flauzino pode conceder descontos.", 403);
  const admin = await prisma.user.findUnique({ where: { id: adminId }, select: { name: true, role: true, active: true } });
  if (!admin || !admin.active || admin.role !== "ADMIN" || admin.name !== "Flauzino") return fail("Acesso negado.", 403);

  const body = await req.json();
  const clientId = typeof body.clientId === "string" ? body.clientId : "";
  const month = typeof body.month === "string" ? body.month : "";
  const operationId = typeof body.operationId === "string" ? body.operationId : "";
  const amount = Number(body.amount), amountCents = cents(amount);
  const expectedCents = Number(body.expectedOutstandingCents);
  if (!clientId || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail("Selecione um cliente e mês válidos.");
  if (!Number.isFinite(amount) || !Number.isSafeInteger(amountCents) || amountCents <= 0 || Math.abs(amount * 100 - amountCents) > 0.000001) return fail("Informe um desconto válido com até duas casas decimais.");
  if (!Number.isSafeInteger(expectedCents) || expectedCents <= 0) return fail("Atualize o relatório e tente novamente.");
  if (!/^[0-9a-f-]{36}$/i.test(operationId)) return fail("Identificador do desconto inválido.");

  try {
    const result = await prisma.$transaction(async tx => {
      if (await tx.installmentDiscount.findFirst({ where: { operationId }, select: { id: true } })) throw new DiscountConflict("Este desconto já foi registrado. Atualize o relatório.");
      const [year, monthNumber] = month.split("-").map(Number);
      const start = new Date(Date.UTC(year, monthNumber - 1, 1));
      const end = new Date(Date.UTC(year, monthNumber, 1));
      const agreements = await tx.agreement.findMany({
        where: { clientId, status: { in: ["OPEN", "LATE"] }, installments: { some: { dueDate: { gte: start, lt: end }, paid: false, rescheduledIntoId: null } } },
        include: { installments: true },
      });
      const now = new Date();
      const effectiveCents = new Map<string, number>();
      const selected = agreements.flatMap(agreement => {
        for (const [id, value] of capitalizedInstallmentCents(agreement, now)) effectiveCents.set(id, value);
        return agreement.installments.filter(item => !item.paid && !item.rescheduledIntoId && item.dueDate >= start && item.dueDate < end);
      }).sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime() || a.agreementId.localeCompare(b.agreementId) || a.id.localeCompare(b.id));
      const outstandingCents = selected.reduce((sum, item) => sum + (effectiveCents.get(item.id) || 0), 0);
      if (!selected.length || outstandingCents <= 0 || Math.abs(outstandingCents - expectedCents) > 1) throw new DiscountConflict("O saldo do mês mudou. Atualize o relatório antes de conceder o desconto.");
      if (amountCents > outstandingCents) throw new DiscountConflict("O desconto não pode exceder o saldo pendente do mês.");

      const allocations = allocateDiscountCents(selected.map(item => ({ id: item.id, balanceCents: effectiveCents.get(item.id) || 0 })), amountCents);

      for (const agreement of agreements) {
        if (!agreement.installments.some(item => allocations.has(item.id))) continue;
        let openCents = 0;
        for (const item of agreement.installments.filter(item => !item.paid && !item.rescheduledIntoId)) {
          const allocated = allocations.get(item.id) || 0;
          const balance = (effectiveCents.get(item.id) || 0) - allocated;
          openCents += balance;
          if (!allocated) continue;
          const settled = balance === 0;
          const previousBase = Number(item.dailyInterestBaseAmount ?? item.remainingAmount ?? item.amount);
          const carried = Number(item.dailyInterestCarried);
          await tx.installment.update({ where: { id: item.id }, data: {
            remainingAmount: balance / 100, paid: settled, settledByDiscount: settled,
            ...(item.dailyInterestActive ? {
              dailyInterestActive: !settled,
              dailyInterestPaused: !settled && item.dailyInterestPaused,
              dailyInterestBaseAmount: settled ? null : balance / 100,
              dailyInterestStartedAt: settled ? null : now,
              dailyInterestCarried: settled ? item.dailyInterestCarried : Math.max(0, carried + Math.max(0, (effectiveCents.get(item.id) || 0) / 100 - previousBase)),
            } : {}),
          } });
          await tx.installmentDiscount.create({ data: { operationId, agreementId: agreement.id, installmentId: item.id, adminUserId: adminId, amount: allocated / 100 } });
        }
        await tx.agreement.update({ where: { id: agreement.id }, data: {
          openAmount: openCents / 100,
          status: openCents === 0 ? "PAID" : agreement.status,
          ...(openCents === 0 ? { dailyInterestActive: false, dailyInterestBaseAmount: null, dailyInterestStartedAt: null } : {}),
        } });
      }
      return { ok: true, month, discounted: amountCents / 100 };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof DiscountConflict) return fail(error.message, 409);
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) return fail("O relatório mudou durante o desconto. Atualize e tente novamente.", 409);
    return fail("Não foi possível aplicar o desconto.", 500);
  }
}
