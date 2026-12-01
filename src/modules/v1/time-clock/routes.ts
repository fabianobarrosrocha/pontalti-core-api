import { Router } from "express";
import { createHash, timingSafeEqual } from "crypto";
import prisma from "@pontalti/lib/prisma";
import { requireAdmin } from "@pontalti/middlewares/require-admin";
import { CustomRequest } from "@pontalti/types/common.types";
import { ingest, resolvePunch } from "./service";
import { directionDevices, normalizeMac, Terminal, terminals } from "./config";

export const integration = Router();
integration.post("/events", async (req, res, next) => {
  try {
    const expected = process.env.TIME_CLOCK_TOKEN;
    const supplied = req.header("Authorization")?.match(/^Bearer (\S+)$/i)?.[1];
    const digest = (v: string) => createHash("sha256").update(v).digest();
    if (!expected || expected.length < 32 || !supplied || !timingSafeEqual(digest(expected), digest(supplied))) {
      return res.sendStatus(401);
    }
    const { mac, serial, badge, occurredAt, role } = req.body ?? {};
    if (!/^(?:[0-9a-f]{2}[:-]?){5}[0-9a-f]{2}$/i.test(mac) || typeof serial !== "string" ||
        !/^\d{1,20}$/.test(serial) || typeof badge !== "string" || !badge.trim() || badge.length > 64 ||
        typeof occurredAt !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/.test(occurredAt) || !Number.isFinite(Date.parse(occurredAt))) {
      return res.status(400).json({ message: "Dados de marcação inválidos." });
    }
    const devices = directionDevices(process.env);
    const authorized = devices.length ? devices.map(item => ({ ...item, useEmployeeId: process.env.TIME_CLOCK_USE_EMPLOYEE_ID === "true" }))
      : terminals<Terminal & { useEmployeeId?: boolean }>(process.env.TIME_CLOCK_TERMINALS);
    const terminal = authorized.find(item => item.mac === normalizeMac(mac));
    if (!terminal || role !== terminal.role) return res.sendStatus(403);
    const row = await ingest({ mac: terminal.mac, role: terminal.role, serial, badge, occurredAt: new Date(occurredAt) }, terminal.useEmployeeId === true);
    res.json({ id: row.id, issue: row.issue });
  } catch (error) { next(error); }
});

export const reviews = Router();
reviews.use(requireAdmin);
reviews.get("/", async (_req, res, next) => {
  try {
    const rows = await prisma.terminalPunch.findMany({ where: { issue: { not: null } }, orderBy: { occurredAt: "asc" } });
    const employees = await prisma.employees.findMany({ where: { id: { in: rows.map(r => r.employeeId).filter(Boolean) } }, select: { id: true, name: true } });
    const names = new Map(employees.map(e => [e.id, e.name]));
    const affected = await prisma.workHours.findMany({ where: { id: { in: rows.map(r => r.affectedHourId).filter(Boolean) } }, select: { id: true, clock_in: true } });
    const starts = new Map(affected.map(hour => [hour.id, hour.clock_in]));
    res.json(rows.map(r => ({ ...r, name: names.get(r.employeeId), previousEntry: starts.get(r.affectedHourId) })));
  } catch (error) { next(error); }
});
reviews.post("/:id/resolve", async (req: CustomRequest, res, next) => {
  try {
    await resolvePunch(Number(req.params.id), req.user.id, req.body);
    res.json({ resolved: true });
  } catch (error) { next(error); }
});
