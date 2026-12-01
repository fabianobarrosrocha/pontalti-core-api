import { TimeAdjustmentRequestCreate, TimeAdjustmentStatus, TimeAdjustmentRequestReview } from "@pontalti/types/time-adjustment-request.types";
import repository from "@pontalti/repository/time-adjustment-request";

const createRequest = async (employeeId: number, data: Omit<TimeAdjustmentRequestCreate, "employee_id">) => {
  if (data.delete_period === true) {
    if (!Number.isInteger(data.work_hour_id) || data.work_hour_id <= 0 || data.proposed_clock_in || data.proposed_clock_out) {
      throw new Error("Selecione o período que deseja excluir.");
    }
  } else if (!data.proposed_clock_in && !data.proposed_clock_out) {
    throw new Error("Informe pelo menos uma alteração (entrada ou saída).");
  }
  return repository.createRequest({ ...data, employee_id: employeeId, delete_period: data.delete_period === true });

};

const getMyRequests = async (employeeId: number) => {
  return await repository.getRequestsByEmployee(employeeId);
};

const getAllRequests = async (status?: string) => {
  const filters = status ? { status: status as TimeAdjustmentStatus } : undefined;
  return await repository.getAllRequests(filters);
};

const getPendingRequests = async () => {
  return await repository.getPendingRequests();
};

const getRequestById = async (id: number) => {
  return await repository.getRequestById(id);
};

const reviewRequest = async (id: number, reviewData: TimeAdjustmentRequestReview) => {
  // Validate status
  if (reviewData.status !== TimeAdjustmentStatus.APPROVED && reviewData.status !== TimeAdjustmentStatus.REJECTED) {
    throw new Error("Status invalido.");
  }

  // Check if request exists and is pending
  const request = await repository.getRequestById(id);
  if (!request) {
    throw new Error("Solicitação não encontrada.");
  }
  if (request.status !== TimeAdjustmentStatus.PENDING) {
    throw new Error("Esta solicitação já foi processada.");
  }

  return await repository.reviewRequest(
    id,
    reviewData.status,
    reviewData.admin_comment,
    reviewData.reviewed_by
  );
};

const deleteRequest = async (id: number, employeeId?: number) => {
  return await repository.deleteRequest(id, employeeId);
};

export default {
  createRequest,
  getMyRequests,
  getAllRequests,
  getPendingRequests,
  getRequestById,
  reviewRequest,
  deleteRequest
};
