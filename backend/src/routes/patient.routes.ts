import { Router } from 'express';
import {
  createPatient,
  getPatients,
  updatePatient,
  deletePatient,
  getClinicalRecordByPatientId,
  createClinicalConsultation,
  updateClinicalConsultation,
  getMyPatientPortal,
} from '../controllers/patient.controller.js';
import { verifyToken } from '../middlewares/auth.middleware.js';
import { checkRole } from '../middlewares/rbac.middleware.js';

const router = Router();

router.use(verifyToken);

// Portal de solo lectura exclusivo para el paciente autenticado (recetas y referencias, sin notas internas)
router.get('/me/portal', checkRole(['PATIENT']), getMyPatientPortal);

// Directorio básico de pacientes (ADMIN, DOCTOR, RECEPTIONIST)
router.post('/', checkRole(['ADMIN', 'DOCTOR', 'RECEPTIONIST']), createPatient);
router.get('/', checkRole(['ADMIN', 'DOCTOR', 'RECEPTIONIST']), getPatients);
router.put('/:id', checkRole(['ADMIN', 'DOCTOR', 'RECEPTIONIST']), updatePatient);
router.delete('/:id', checkRole(['ADMIN', 'DOCTOR', 'RECEPTIONIST']), deletePatient);

// Expediente clínico completo, notas internas, recetas y referencias (bloqueado para RECEPTIONIST y PATIENT)
router.get('/:id/record', checkRole(['ADMIN', 'DOCTOR']), getClinicalRecordByPatientId);
router.post('/:id/consultations', checkRole(['ADMIN', 'DOCTOR']), createClinicalConsultation);
router.put(
  '/:id/consultations/:consultationId',
  checkRole(['ADMIN', 'DOCTOR']),
  updateClinicalConsultation
);

export default router;
