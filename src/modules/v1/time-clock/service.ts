import { Prisma, TerminalPunch } from "@prisma/client";
import prisma from "@pontalti/lib/prisma";
import createError from "http-errors";
import { TerminalRole } from "./config";

type Tx = Prisma.TransactionClient;
type Punch = { mac: string; serial: string; badge: string; occurredAt: Date; role: TerminalRole };

export async function lockEmployee(tx: Tx, id: number) {
  await tx.$queryRaw`SELECT id FROM "Employees" WHERE id = ${id} FOR UPDATE`;
}

async function apply(tx: Tx, punch: TerminalPunch, employeeId: number) {
  await lockEmployee(tx, employeeId);
  const at = punch.occurredAt;
  const employee = { employee_id: employeeId };
  const previous = await tx.workHours.findFirst({
    where: { ...employee, clock_in: { lte: at } }, orderBy: [{ clock_in: "desc" }, { id: "desc" }]
  });
  const next = await tx.workHours.findFirst({
    where: { ...employee, clock_in: { gt: at } }, orderBy: { clock_in: "asc" }
  });
  // Uma saída dedicada pode ter fechado o período antes de chegarem as batidas do almoço.
  // Só desfazer um par automático se as duas pontas ainda coincidirem com as originais.
  if (previous?.clock_out && previous.clock_in < at && at < previous.clock_out && punch.role !== "ambos") {
    const source = await tx.terminalPunch.findFirst({ where: { workHourId: previous.id, direction: "entrada", occurredAt: previous.clock_in } });
    const exit = await tx.terminalPunch.findFirst({ where: { workHourId: previous.id, role: "saida", occurredAt: previous.clock_out, reviewedAt: null } });
    const adjustments = await tx.timeAdjustmentRequest.count({ where: { work_hour_id: previous.id } });
    if (source && exit && !adjustments && !source.reviewedAt) {
      await tx.terminalPunch.update({ where: { id: exit.id }, data: { issue: "FALTA_ENTRADA", workHourId: null } });
      await tx.workHours.update({ where: { id: previous.id }, data: { clock_out: null } });
      previous.clock_out = null;
    }
  }
  const open = previous && !previous.clock_out;
  let direction = punch.role;
  let issue: string = null;
  let workHourId: number = null;
  let affectedHourId: number = null;
  if (direction === "ambos") {
    direction = open ? "saida" : "entrada";
    const unresolved = await tx.terminalPunch.findFirst({ where: {
      employeeId, issue: { in: ["FALTA_ENTRADA", "REVISAR_SEQUENCIA"] },
      occurredAt: { gte: previous?.clock_in ?? new Date(at.getTime() - 86400000), lte: at }
    }, select: { id: true } });
    if (next || unresolved || (open && at.getTime() - previous.clock_in.getTime() >= 86400000)) {
      issue = "REVISAR_SEQUENCIA";
      direction = null;
    }
  }
  if (previous && (previous.clock_in.getTime() === at.getTime() ||
      previous.clock_out && previous.clock_out >= at)) issue = "REVISAR_SEQUENCIA";

  if (!issue && direction === "entrada") {
    const hour = await tx.workHours.create({ data: { ...employee, clock_in: at } });
    workHourId = hour.id;
    if (open) {
      issue = "FALTA_SAIDA";
      affectedHourId = previous.id;
    }
    // Uma saída pode ter chegado antes da entrada por outro coletor.
    const orphan = await tx.terminalPunch.findFirst({
      where: { employeeId, issue: "FALTA_ENTRADA", occurredAt: { gt: at, lt: next?.clock_in } },
      orderBy: { occurredAt: "asc" }
    });
    if (orphan) {
      await tx.workHours.update({ where: { id: hour.id }, data: { clock_out: orphan.occurredAt } });
      await tx.terminalPunch.update({ where: { id: orphan.id }, data: { issue: null, workHourId } });
    } else if (next) {
      // Também pode haver uma entrada posterior, recebida antes desta.
      const later = await tx.terminalPunch.findFirst({ where: { workHourId: next.id, direction: "entrada", reviewedAt: null } });
      if (later && (!later.issue || later.issue === "FALTA_SAIDA")) {
        await tx.terminalPunch.update({ where: { id: later.id }, data: { issue: "FALTA_SAIDA", affectedHourId: hour.id } });
      } else if (!issue) {
        issue = "REVISAR_SEQUENCIA";
      }
    }
  } else if (!issue && direction === "saida") {
    if (open) {
      workHourId = previous.id;
      await tx.workHours.update({ where: { id: workHourId }, data: { clock_out: at } });
      await tx.terminalPunch.updateMany({
        where: { issue: "FALTA_SAIDA", affectedHourId: workHourId },
        data: { issue: null }
      });
    } else issue = "FALTA_ENTRADA";
  }
  return tx.terminalPunch.update({ where: { id: punch.id }, data: { employeeId, direction, issue, workHourId, affectedHourId } });
}

export async function ingest(data: Punch, useEmployeeId = false) {
  return prisma.$transaction(async tx => {
    // Serializa também a primeira entrega de uma matrícula ainda desconhecida.
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${data.mac}), hashtext(${data.badge}))`;
    const key = { mac: data.mac, serial: data.serial };
    const existing = await tx.terminalPunch.findUnique({ where: { mac_serial: key } });
    if (existing) {
      if (existing.badge !== data.badge || +existing.occurredAt !== +data.occurredAt) throw createError(409, "Identificador reutilizado pelo terminal.");
      return existing;
    }
    const mapping = await tx.terminalBadge.findUnique({ where: { mac_badge: { mac: data.mac, badge: data.badge } } });
    const numeric = useEmployeeId && /^[1-9]\d{0,9}$/.test(data.badge) ? Number(data.badge) : 0;
    const employeeId = mapping?.employeeId ?? (numeric && numeric <= 2147483647
      ? (await tx.employees.findUnique({ where: { id: numeric }, select: { id: true } }))?.id : null);
    const punch = await tx.terminalPunch.create({ data: { ...data, issue: "SEM_VINCULO" } });
    return employeeId ? apply(tx, punch, employeeId) : punch;
  });
}

export async function resolvePunch(id: number, userId: number, body: { note?: string; time?: string; employeeId?: number }) {
  return prisma.$transaction(async tx => {
    const original = await tx.terminalPunch.findUnique({ where: { id } });
    if (!original) throw createError(404, "Ocorrência não encontrada.");
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext(${original.mac}), hashtext(${original.badge}))`;
    const employeeId = original.employeeId ?? body.employeeId;
    if (!Number.isInteger(employeeId) || !await tx.employees.findUnique({ where: { id: employeeId }, select: { id: true } })) {
      throw createError(400, "Selecione um funcionário válido.");
    }
    await lockEmployee(tx, employeeId);
    const punch = await tx.terminalPunch.findUnique({ where: { id } });
    if (!punch.issue) throw createError(409, "Ocorrência já resolvida.");
    if (punch.issue === "SEM_VINCULO") {
      await tx.terminalBadge.create({ data: { mac: punch.mac, badge: punch.badge, employeeId } });
      const pending = await tx.terminalPunch.findMany({ where: { mac: punch.mac, badge: punch.badge, issue: punch.issue }, orderBy: [{ occurredAt: "asc" }, { id: "asc" }] });
      for (const item of pending) await apply(tx, item, employeeId);
      return;
    }
    if (typeof body.note !== "string" || !body.note.trim() || body.note.length > 500) throw createError(400, "Informe a justificativa (até 500 caracteres).");
    let correctedTime: Date = null;
    let workHourId = punch.workHourId;
    if (punch.issue !== "REVISAR_SEQUENCIA") {
      correctedTime = new Date(body.time);
      if (typeof body.time !== "string" || !Number.isFinite(+correctedTime) || correctedTime >= punch.occurredAt) throw createError(400, "O horário informado deve anteceder a batida.");
      if (punch.issue === "FALTA_SAIDA") {
        const hour = await tx.workHours.findUnique({ where: { id: punch.affectedHourId } });
        if (!hour || (hour.clock_out && +hour.clock_out !== +correctedTime) || correctedTime <= hour.clock_in) throw createError(409, "Confira o período de trabalho antes do ajuste.");
        await tx.workHours.update({ where: { id: hour.id }, data: { clock_out: correctedTime } });
      } else {
        const overlap = await tx.workHours.count({ where: { employee_id: employeeId, clock_in: { lt: punch.occurredAt },
          OR: [{ clock_out: null }, { clock_out: { gt: correctedTime } }] } });
        if (overlap) throw createError(409, "O ajuste encontra outro período de trabalho.");
        workHourId = (await tx.workHours.create({ data: { employee_id: employeeId, clock_in: correctedTime, clock_out: punch.occurredAt } })).id;
      }
    }
    await tx.terminalPunch.update({ where: { id }, data: {
      issue: null, workHourId, reviewedBy: userId, reviewedAt: new Date(), reviewNote: body.note.trim(), correctedTime
    } });
  });
}
