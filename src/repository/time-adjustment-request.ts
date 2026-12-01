import { TimeAdjustmentRequest, TimeAdjustmentRequestCreate, TimeAdjustmentStatus } from "@pontalti/types/time-adjustment-request.types";
import prisma from "@pontalti/lib/prisma";

import { lockEmployee } from "../modules/v1/time-clock/service";

const createRequest = async (data: TimeAdjustmentRequestCreate): Promise<TimeAdjustmentRequest> => {
  return prisma.$transaction(async tx => {
    await lockEmployee(tx, data.employee_id);
    const workHourId = data.work_hour_id || null;
    const hour = workHourId ? await tx.workHours.findUnique({ where: { id: workHourId } }) : null;
    if (workHourId && hour?.employee_id !== data.employee_id) throw new Error("Período não encontrado para este funcionário.");
    if (workHourId && await tx.timeAdjustmentRequest.count({ where: { work_hour_id: workHourId, status: "PENDING" } })) {
      throw new Error("Já existe uma solicitação pendente para este período.");
    }
    return tx.timeAdjustmentRequest.create({
      data: {
        employee_id: data.employee_id, work_hour_id: workHourId, delete_period: data.delete_period,
        original_clock_in: hour?.clock_in ?? new Date(data.original_clock_in),
        original_clock_out: hour ? hour.clock_out : data.original_clock_out || null,
        proposed_clock_in: data.proposed_clock_in || null, proposed_clock_out: data.proposed_clock_out || null,
        reason: data.reason || null
      }, include: { employee: true, work_hour: true }
    });
  }) as unknown as Promise<TimeAdjustmentRequest>;
};

const getRequestById = async (id: number) => {
  return await prisma.timeAdjustmentRequest.findUnique({
    where: { id },
    include: {
      employee: true,
      work_hour: true
    }
  });
};

const getRequestsByEmployee = async (employeeId: number) => {
  return await prisma.timeAdjustmentRequest.findMany({
    where: { employee_id: employeeId },
    include: {
      employee: true,
      work_hour: true
    },
    orderBy: { created_at: "desc" }
  });
};

const getAllRequests = async (filters?: { status?: TimeAdjustmentStatus }) => {
  const whereClause = filters?.status ? { status: filters.status } : {};

  return await prisma.timeAdjustmentRequest.findMany({
    where: whereClause,
    include: {
      employee: true,
      work_hour: true
    },
    orderBy: { created_at: "desc" }
  });
};

const getPendingRequests = async () => {
  return await prisma.timeAdjustmentRequest.findMany({
    where: { status: TimeAdjustmentStatus.PENDING },
    include: {
      employee: true,
      work_hour: true
    },
    orderBy: { created_at: "desc" }
  });
};

const reviewRequest = async (
  id: number,
  status: TimeAdjustmentStatus,
  adminComment: string,
  reviewedBy?: number
) => {
  return prisma.$transaction(async tx => {
    const request = await tx.timeAdjustmentRequest.findUniqueOrThrow({ where: { id } });
    await lockEmployee(tx, request.employee_id);
    const changed = await tx.timeAdjustmentRequest.updateMany({
      where: { id, status: "PENDING" },
      data: { status, admin_comment: adminComment, reviewed_by: reviewedBy, reviewed_at: new Date() }
    });
    if (!changed.count) throw new Error("Esta solicitação já foi processada.");
    if (request.delete_period && status === TimeAdjustmentStatus.APPROVED) {
      const hourId = request.work_hour_id;
      if (!hourId) throw new Error("O período já foi removido.");
      const linked = { OR: [{ workHourId: hourId }, { affectedHourId: hourId }] };
      if (await tx.terminalPunch.count({ where: { ...linked, issue: { not: null } } })) {
        throw new Error("Revise a inconsistência do terminal antes de excluir este período.");
      }
      const removed = await tx.workHours.deleteMany({ where: {
        id: hourId, employee_id: request.employee_id,
        clock_in: request.original_clock_in, clock_out: request.original_clock_out
      } });
      if (!removed.count) throw new Error("O período mudou. Rejeite esta solicitação e confira os horários atuais.");
      await tx.terminalPunch.updateMany({ where: { workHourId: hourId }, data: { workHourId: null } });
      await tx.terminalPunch.updateMany({ where: { affectedHourId: hourId }, data: { affectedHourId: null } });
    }
    return tx.timeAdjustmentRequest.findUniqueOrThrow({ where: { id }, include: { employee: true, work_hour: true } });
  });
};

const deleteRequest = async (id: number, employeeId?: number) => {
  return await prisma.timeAdjustmentRequest.deleteMany({
    where: { id, employee_id: employeeId, status: "PENDING" }
  });
};

export default {
  createRequest,
  getRequestById,
  getRequestsByEmployee,
  getAllRequests,
  getPendingRequests,
  reviewRequest,
  deleteRequest
};
