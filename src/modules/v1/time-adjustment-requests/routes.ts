import { NextFunction, Request, Response, Router } from "express";
import createHttpError from "http-errors";
import service from "./time-adjustment-request-service";
import { CustomRequest } from "@pontalti/types/common.types";

import { requireAdmin } from "@pontalti/middlewares/require-admin";
import employeeRepository from "@pontalti/repository/employee";

const routes = Router();

// Employee: Create a new request
routes.post("/", async (req: CustomRequest, res: Response, next: NextFunction) => {
  const employeeId = req.body.employee_id;
  if (req.user.access_level !== "administrator") {
    try {
      const employee = await employeeRepository.getEmployeeByEmail(req.user.email);
      if (!employee || employee.id !== employeeId) return next(createHttpError(403, "Funcionário inválido."));
    } catch (error) { return next(error); }
  }

  if (!employeeId) {
    return next(createHttpError(400, "employee_id e obrigatorio"));
  }

  service.createRequest(employeeId, req.body)
    .then(result => {
      res.status(201).json(result);
    })
    .catch(e => {
      const httpError = createHttpError(400, e.message);
      next(httpError);
    });
});

// Employee: Get requests by employee ID
routes.get("/employee/me", async (req: CustomRequest, res, next) => {
  try {
    const employee = await employeeRepository.getEmployeeByEmail(req.user.email);
    res.json(employee ? await service.getMyRequests(employee.id) : []);
  } catch (error) { next(error); }
});

routes.get("/employee/:employeeId", (req: CustomRequest, res: Response, next: NextFunction) => {
  const employeeId = Number(req.params.employeeId);

  if (!employeeId) {
    return next(createHttpError(400, "employee_id é obrigatório"));
  }

  service.getMyRequests(employeeId)
    .then(result => {
      res.json(result);
    })
    .catch(e => {
      const httpError = createHttpError(e);
      next(httpError);
    });
});

// Admin: Get all requests (with optional status filter)
routes.get("/", (req: Request, res: Response, next: NextFunction) => {
  const status = req.query.status as string | undefined;

  service.getAllRequests(status)
    .then(result => {
      res.json(result);
    })
    .catch(e => {
      const httpError = createHttpError(e);
      next(httpError);
    });
});

// Admin: Get pending requests only
routes.get("/pending", (req: Request, res: Response, next: NextFunction) => {
  service.getPendingRequests()
    .then(result => {
      res.json(result);
    })
    .catch(e => {
      const httpError = createHttpError(e);
      next(httpError);
    });
});

// Get single request by ID
routes.get("/:id", (req: Request, res: Response, next: NextFunction) => {
  service.getRequestById(Number(req.params.id))
    .then(result => {
      if (!result) {
        return next(createHttpError(404, "Solicitação não encontrada"));
      }
      res.json(result);
    })
    .catch(e => {
      const httpError = createHttpError(e);
      next(httpError);
    });
});

// Admin: Review request (approve or reject)
routes.put("/:id/review", requireAdmin, (req: CustomRequest, res: Response, next: NextFunction) => {
  const { status, admin_comment } = req.body;

  if (!status) {
    return next(createHttpError(400, "status e obrigatorio"));
  }

  service.reviewRequest(Number(req.params.id), { status, admin_comment: admin_comment || "", reviewed_by: req.user.id })
    .then(result => {
      res.json(result);
    })
    .catch(e => {
      const httpError = createHttpError(400, e.message);
      next(httpError);
    });
});

// Employees may cancel their own pending requests.
routes.delete("/:id", async (req: CustomRequest, res, next) => {
  try {
    const employee = req.user.access_level === "administrator" ? null : await employeeRepository.getEmployeeByEmail(req.user.email);
    if (!employee && req.user.access_level !== "administrator") throw createHttpError(403);
    const result = await service.deleteRequest(Number(req.params.id), employee?.id);
    if (!result.count) throw createHttpError(409, "Solicitação indisponível para cancelamento.");
    res.json(result);
  } catch (error) { next(error); }
});

export default routes;
