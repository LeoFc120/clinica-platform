import { Router } from 'express';
import {
  getDoctors,
  getDoctorSchedules,
  upsertDoctorSchedules,
  getDoctorAvailableSlots,
} from '../controllers/doctor.controller.js';
import { verifyToken } from '../middlewares/auth.middleware.js';

const router = Router();

router.get('/', verifyToken, getDoctors);
router.get('/:id/schedules', verifyToken, getDoctorSchedules);
router.put('/:id/schedules', verifyToken, upsertDoctorSchedules);
router.get('/:id/available-slots', verifyToken, getDoctorAvailableSlots);

export default router;
