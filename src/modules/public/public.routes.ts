// src/modules/public/public.routes.ts

import { Router, type Request, type Response, type NextFunction } from "express";
import * as PublicController from "./public.controller";
import { clinicIdParamSchema } from "./public.validation";
import { runWithClinic } from "../../config/tenant-context";
import {
  publicWriteLimiter,
  waitingScreenLimiter,
} from "../../middleware/rateLimiter.middleware";

const router = Router();

// Public routes have no login: the clinic in the URL is the whole scope of the
// request, and the database limits every query to it. An invalid id gets no
// scope and is rejected by the controller's validation as before.
function publicClinicScope(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  const params = clinicIdParamSchema.safeParse(req.params);
  if (!params.success) {
    next();
    return;
  }
  runWithClinic(params.data.clinicId, () => next());
}

// ---------------------------------------------------------------------------
// No auth middleware — all routes in this module are public
// ---------------------------------------------------------------------------

// GET /public/clinics/:clinicId/waiting-screen?doctorId=...  (polled by the TV)
router.get(
  "/clinics/:clinicId/waiting-screen",
  waitingScreenLimiter,
  publicClinicScope,
  PublicController.getWaitingScreen
);

// GET /public/clinics/:clinicId/doctors
router.get(
  "/clinics/:clinicId/doctors",
  publicClinicScope,
  PublicController.listDoctors
);

// GET /public/clinics/:clinicId/availability?doctorId=...&date=YYYY-MM-DD
router.get(
  "/clinics/:clinicId/availability",
  publicClinicScope,
  PublicController.getAvailability
);

// POST /public/clinics/:clinicId/patients/lookup
router.post(
  "/clinics/:clinicId/patients/lookup",
  publicWriteLimiter,
  publicClinicScope,
  PublicController.lookupPatient
);

// POST /public/clinics/:clinicId/patients/register
router.post(
  "/clinics/:clinicId/patients/register",
  publicWriteLimiter,
  publicClinicScope,
  PublicController.registerPatient
);

// POST /public/clinics/:clinicId/appointments
router.post(
  "/clinics/:clinicId/appointments",
  publicWriteLimiter,
  publicClinicScope,
  PublicController.bookAppointment
);

export default router;
