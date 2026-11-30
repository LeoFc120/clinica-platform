import { Router } from 'express';
import { register, login, getStaffUsers, updateStaffUser } from '../controllers/auth.controller.js';
import {
  requestPatientOtp,
  verifyAndRegisterPatient,
} from '../controllers/patientAuth.controller.js';
import { verifyToken } from '../middlewares/auth.middleware.js';
import { checkRole } from '../middlewares/rbac.middleware.js';

const router = Router();

// Gestión de personal interno (solo ADMIN)
router.get('/users', verifyToken, checkRole(['ADMIN']), getStaffUsers);
router.put('/users/:id', verifyToken, checkRole(['ADMIN']), updateStaffUser);
router.post('/register', verifyToken, checkRole(['ADMIN']), register);

// Inicio de sesión unificado (ADMIN, DOCTOR, RECEPTIONIST, PATIENT)
router.post('/login', login);

// Registro verificado de pacientes vía código OTP en WhatsApp (TASK-027 / ADR-007)
router.post('/patient/request-otp', requestPatientOtp);
router.post('/patient/verify-register', verifyAndRegisterPatient);

export default router;
