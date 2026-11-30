import { Router } from 'express';
import {
  createPatient,
  getPatients,
  updatePatient,
  deletePatient,
} from '../controllers/patient.controller.js';
import { verifyToken } from '../middlewares/auth.middleware.js';
import { checkRole } from '../middlewares/rbac.middleware.js';

const router = Router();

// Solo el personal clínico y administrativo accede al directorio global de pacientes
router.use(verifyToken, checkRole(['ADMIN', 'DOCTOR', 'RECEPTIONIST']));

router.post('/', createPatient);
router.get('/', getPatients);
router.put('/:id', updatePatient);
router.delete('/:id', deletePatient);

export default router;
