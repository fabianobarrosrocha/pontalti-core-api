import prisma from "@pontalti/lib/prisma";
import { lockEmployee } from "../../time-clock/service";
import { startAndEndOfDate } from "@pontalti/utils/helper";
import repository from "@pontalti/repository/work-hour";
import employeeRepository from "@pontalti/repository/employee"
import { WorkHourFilters } from "@pontalti/types/work-hour.types";
import { User } from "@pontalti/types/user.types";

const workDay = (time: Date) => time.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });

const calculateHoursWorked = (registros: { clock_in: Date; clock_out: Date }[], pendingDays: Set<string>) => {
  const groupedByDate = registros.reduce((acc, curr) => {
    const dateKey = workDay(curr.clock_in);
    if (!acc[dateKey]) {
      acc[dateKey] = [];
    }
    acc[dateKey].push(curr);
    return acc;
  }, {} as Record<string, { clock_in: Date; clock_out: Date }[]>);

  const resultado = Object.keys(groupedByDate).map(date => {
    const dayWorkHours = groupedByDate[date];
    const firstClockIn = dayWorkHours[0].clock_in;
    const lastClockOut = dayWorkHours[dayWorkHours.length - 1].clock_out;

    if (pendingDays.has(date) || dayWorkHours.some(period => !period.clock_out)) {
      return {
        primeiroPonto: firstClockIn,
        ultimoPonto: lastClockOut ?? "Sem ponto de saída",
        totalHoras: pendingDays.has(date) ? "Pendente de ajuste" : "Não é possível calcular",
      };
    }

    const totalHoursWorkedMs = dayWorkHours.reduce((acc, curr) => {
      return acc + (curr.clock_out.getTime() - curr.clock_in.getTime());
    }, 0);

    const totalHours = Math.floor(totalHoursWorkedMs / (1000 * 60 * 60));
    const totalMinutes = Math.floor((totalHoursWorkedMs % (1000 * 60 * 60)) / (1000 * 60));
    const totalHoras = `${totalHours}:${totalMinutes.toString().padStart(2, '0')}`;

    return {
      primeiroPonto: firstClockIn,
      ultimoPonto: lastClockOut,
      totalHoras: totalHoras,
    };
  });

  return resultado;
};

const createWorkHour = async (user: Omit<User, "password">, datetime?: Date) => {
  const time = datetime ? new Date(datetime) : new Date();
  const employee = await employeeRepository.getEmployeeByEmail(user.email);
  if (!employee) throw new Error("Funcionário não encontrado.");
  return prisma.$transaction(async tx => {
    await lockEmployee(tx, employee.id);
    const { startOfDay, endOfDay } = startAndEndOfDate(time);
    const last = await tx.workHours.findFirst({ where: { employee_id: employee.id, clock_in: { gte: startOfDay, lte: endOfDay } },
      orderBy: [{ clock_in: "desc" }, { id: "desc" }] });
    if (last && !last.clock_out) {
      if (time < last.clock_in) throw new Error("Saída anterior à entrada.");
      return tx.workHours.update({ where: { id: last.id }, data: { clock_out: time } });
    }
    return tx.workHours.create({ data: { employee_id: employee.id, clock_in: time }, include: { employee: true } });
  });
};

const getWorkHours = async (filters: WorkHourFilters) => {
  const [hours, pending] = await Promise.all([
    repository.getEmployeesWorkHours(filters),
    prisma.terminalPunch.findMany({ where: {
      employeeId: filters.employee_id, issue: { not: null },
      occurredAt: { gte: startAndEndOfDate(filters.startDate).startOfDay, lte: startAndEndOfDate(filters.endDate).endOfDay }
    }, select: { occurredAt: true } })
  ]);
  return calculateHoursWorked(hours, new Set(pending.map(p => workDay(p.occurredAt))));
};

const getEmployeeWorkHourById = async (id: number) => {
  return await repository.getEmployeeWorkHour(id);
};

const getEmployeeWorkHourByDay = async (day: Date, employee_id: number) => {
  return await repository.getEmployeesWorkHours({ employee_id, startDate: day, endDate: day })
}

const getAllWorkHoursToday = async () => {
  const workHours = await repository.getTodayWorkHour()

  const groupedByEmployee = workHours.reduce((acc, workHour) => {
    const employeeId = workHour.employee_id;
    if (!acc[employeeId]) {
      acc[employeeId] = {
        employe_id: workHour.employee_id,
        workHours: [],
      };
    }
    acc[employeeId].workHours.push(workHour);
    return acc;
  }, {});

  return workHours;

}

const updatePartialEmployeeWorkHour = async (id: number, data: unknown) => {
  return await repository.updatePartialEmployeeWorkHour(id, data);
};

const deleteEmployeeWorkHour = async (id: number) => {
  return await repository.deleteEmployeeWorkHour(id);
};

const getWorkHoursReport = async (startDate: Date, endDate: Date, employeeId?: number) => {
  return await repository.getWorkHoursReport(startDate, endDate, employeeId);
};

export default {
  createWorkHour,
  getWorkHours,
  getEmployeeWorkHourById,
  getEmployeeWorkHourByDay,
  getAllWorkHoursToday,
  updatePartialEmployeeWorkHour,
  deleteEmployeeWorkHour,
  getWorkHoursReport
};

