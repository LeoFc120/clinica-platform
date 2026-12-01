import type { Request, Response, NextFunction } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/prisma.js';

interface AuthenticatedRequest extends Request {
  user?: {
    userId: string;
    email: string;
    role: string;
  };
}

const ALLOWED_SEX = ['MASCULINO', 'FEMENINO'] as const;

const normalizeSex = (rawSex: unknown): 'MASCULINO' | 'FEMENINO' | null => {
  if (typeof rawSex !== 'string') return null;
  const upper = rawSex.trim().toUpperCase();
  if (ALLOWED_SEX.includes(upper as 'MASCULINO' | 'FEMENINO')) {
    return upper as 'MASCULINO' | 'FEMENINO';
  }
  return null;
};

const sanitizeJsonOrNull = (val: unknown): Prisma.InputJsonValue | typeof Prisma.JsonNull => {
  if (val === null || val === undefined || val === '') {
    return Prisma.JsonNull;
  }
  return val as Prisma.InputJsonValue;
};

export const createPatient = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const {
      firstName,
      lastName,
      dateOfBirth,
      birthPlace,
      sex,
      phone,
      email,
      allergies,
      familyHistory,
      pathologicalHistory,
      gynecoObstetricHistory,
    } = req.body;

    const normalizedSex = normalizeSex(sex);

    const newPatient = await prisma.patient.create({
      data: {
        firstName: String(firstName).trim(),
        lastName: String(lastName).trim(),
        dateOfBirth: new Date(dateOfBirth),
        birthPlace: birthPlace ? String(birthPlace).trim() : null,
        sex: normalizedSex,
        phone: phone ? String(phone).trim() : null,
        email: email ? String(email).trim() : null,
        allergies: allergies ? String(allergies).trim() : null,
        ...(familyHistory !== undefined
          ? { familyHistory: sanitizeJsonOrNull(familyHistory) }
          : {}),
        ...(pathologicalHistory !== undefined
          ? { pathologicalHistory: sanitizeJsonOrNull(pathologicalHistory) }
          : {}),
        // Regla clínica: nulabilidad estricta en backend cuando el paciente no es femenino
        gynecoObstetricHistory:
          normalizedSex === 'FEMENINO'
            ? sanitizeJsonOrNull(gynecoObstetricHistory)
            : Prisma.JsonNull,
      },
    });

    res.status(201).json({ status: 'success', data: newPatient });
  } catch (error) {
    next(error);
  }
};

export const getPatients = async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const patients = await prisma.patient.findMany({
      orderBy: { createdAt: 'desc' },
    });
    res.status(200).json({ status: 'success', data: patients });
  } catch (error) {
    next(error);
  }
};

export const updatePatient = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id ?? '').trim();
    const {
      firstName,
      lastName,
      dateOfBirth,
      birthPlace,
      sex,
      phone,
      email,
      allergies,
      familyHistory,
      pathologicalHistory,
      gynecoObstetricHistory,
    } = req.body;

    const current = await prisma.patient.findUnique({ where: { id } });
    if (!current) {
      res.status(404).json({ status: 'fail', message: 'Paciente no encontrado' });
      return;
    }

    let parsedDateOfBirth: Date | undefined;
    if (dateOfBirth !== undefined && String(dateOfBirth).trim() !== '') {
      parsedDateOfBirth = new Date(dateOfBirth);
      if (Number.isNaN(parsedDateOfBirth.getTime())) {
        res.status(400).json({ status: 'fail', message: 'Fecha de nacimiento inválida' });
        return;
      }
    }

    const effectiveSex = sex !== undefined ? normalizeSex(sex) : normalizeSex(current.sex);

    const updatedPatient = await prisma.patient.update({
      where: { id },
      data: {
        ...(firstName !== undefined && String(firstName).trim()
          ? { firstName: String(firstName).trim() }
          : {}),
        ...(lastName !== undefined && String(lastName).trim()
          ? { lastName: String(lastName).trim() }
          : {}),
        ...(parsedDateOfBirth !== undefined ? { dateOfBirth: parsedDateOfBirth } : {}),
        ...(birthPlace !== undefined
          ? { birthPlace: birthPlace ? String(birthPlace).trim() : null }
          : {}),
        ...(sex !== undefined ? { sex: effectiveSex } : {}),
        ...(phone !== undefined ? { phone: phone ? String(phone).trim() : null } : {}),
        ...(email !== undefined ? { email: email ? String(email).trim() : null } : {}),
        ...(allergies !== undefined
          ? { allergies: allergies ? String(allergies).trim() : null }
          : {}),
        ...(familyHistory !== undefined
          ? { familyHistory: sanitizeJsonOrNull(familyHistory) }
          : {}),
        ...(pathologicalHistory !== undefined
          ? { pathologicalHistory: sanitizeJsonOrNull(pathologicalHistory) }
          : {}),
        // Si el sexo no es FEMENINO, siempre forzamos nulabilidad en antecedentes gineco-obstétricos
        ...(effectiveSex !== 'FEMENINO'
          ? { gynecoObstetricHistory: Prisma.JsonNull }
          : gynecoObstetricHistory !== undefined
            ? { gynecoObstetricHistory: sanitizeJsonOrNull(gynecoObstetricHistory) }
            : {}),
      },
    });

    res.status(200).json({
      status: 'success',
      data: updatedPatient,
    });
  } catch (error) {
    next(error);
  }
};

export const deletePatient = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const id = String(req.params.id ?? '').trim();

    await prisma.patient.delete({
      where: { id },
    });

    res.status(200).json({
      status: 'success',
      message: 'Paciente eliminado correctamente',
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/v1/patients/:id/record (Solo DOCTOR y ADMIN)
export const getClinicalRecordByPatientId = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const id = String(req.params.id ?? '').trim();

    const patient = await prisma.patient.findUnique({
      where: { id },
      include: {
        appointments: {
          include: {
            doctor: { select: { id: true, name: true } },
          },
          orderBy: { date: 'desc' },
        },
        clinicalConsultations: {
          include: {
            doctor: { select: { id: true, name: true } },
            appointment: { select: { id: true, date: true, reason: true, status: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!patient) {
      res.status(404).json({ status: 'fail', message: 'Expediente del paciente no encontrado' });
      return;
    }

    res.status(200).json({
      status: 'success',
      data: patient,
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/v1/patients/:id/consultations (Solo DOCTOR y ADMIN)
export const createClinicalConsultation = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const patientId = String(req.params.id ?? '').trim();
    const doctorId = req.user?.userId;

    if (!doctorId) {
      res.status(401).json({ status: 'fail', message: 'Usuario no autenticado' });
      return;
    }

    const patient = await prisma.patient.findUnique({ where: { id: patientId } });
    if (!patient) {
      res.status(404).json({ status: 'fail', message: 'Paciente no encontrado' });
      return;
    }

    const { internalNotes, diagnosis, prescriptions, referral, returnDate, appointmentId } =
      req.body;

    if (!internalNotes || !String(internalNotes).trim()) {
      res.status(400).json({
        status: 'fail',
        message: 'Las notas clínicas internas de evolución son obligatorias.',
      });
      return;
    }

    const parsedReturnDate = returnDate ? new Date(returnDate) : null;
    if (parsedReturnDate && Number.isNaN(parsedReturnDate.getTime())) {
      res.status(400).json({ status: 'fail', message: 'Fecha de retorno inválida.' });
      return;
    }

    const cleanAppointmentId = appointmentId ? String(appointmentId).trim() : null;
    if (cleanAppointmentId) {
      const existingForApt = await prisma.clinicalConsultation.findUnique({
        where: { appointmentId: cleanAppointmentId },
      });
      if (existingForApt) {
        res.status(409).json({
          status: 'fail',
          message: 'Esta cita ya tiene una nota de evolución registrada.',
        });
        return;
      }
    }

    const consultation = await prisma.$transaction(async (tx) => {
      const created = await tx.clinicalConsultation.create({
        data: {
          patientId,
          doctorId,
          appointmentId: cleanAppointmentId,
          internalNotes: String(internalNotes).trim(),
          diagnosis: diagnosis ? String(diagnosis).trim() : null,
          prescriptions:
            prescriptions !== undefined ? sanitizeJsonOrNull(prescriptions) : Prisma.JsonNull,
          referral: referral !== undefined ? sanitizeJsonOrNull(referral) : Prisma.JsonNull,
          returnDate: parsedReturnDate,
        },
        include: {
          doctor: { select: { id: true, name: true } },
          appointment: { select: { id: true, date: true, reason: true, status: true } },
        },
      });

      if (cleanAppointmentId) {
        await tx.appointment
          .update({
            where: { id: cleanAppointmentId },
            data: { status: 'COMPLETED' },
          })
          .catch(() => {});
      }

      return created;
    });

    res.status(201).json({
      status: 'success',
      data: consultation,
    });
  } catch (error) {
    next(error);
  }
};

// PUT /api/v1/patients/:id/consultations/:consultationId (Solo DOCTOR y ADMIN)
export const updateClinicalConsultation = async (
  req: Request,
  res: Response,
  next: NextFunction
) => {
  try {
    const patientId = String(req.params.id ?? '').trim();
    const consultationId = String(req.params.consultationId ?? '').trim();

    const existing = await prisma.clinicalConsultation.findFirst({
      where: { id: consultationId, patientId },
    });

    if (!existing) {
      res.status(404).json({ status: 'fail', message: 'Nota de consulta no encontrada' });
      return;
    }

    const { internalNotes, diagnosis, prescriptions, referral, returnDate } = req.body;

    const parsedReturnDate =
      returnDate === undefined ? undefined : returnDate ? new Date(returnDate) : null;

    if (parsedReturnDate && Number.isNaN(parsedReturnDate.getTime())) {
      res.status(400).json({ status: 'fail', message: 'Fecha de retorno inválida.' });
      return;
    }

    const updated = await prisma.clinicalConsultation.update({
      where: { id: consultationId },
      data: {
        ...(internalNotes !== undefined && String(internalNotes).trim()
          ? { internalNotes: String(internalNotes).trim() }
          : {}),
        ...(diagnosis !== undefined
          ? { diagnosis: diagnosis ? String(diagnosis).trim() : null }
          : {}),
        ...(prescriptions !== undefined
          ? { prescriptions: sanitizeJsonOrNull(prescriptions) }
          : {}),
        ...(referral !== undefined ? { referral: sanitizeJsonOrNull(referral) } : {}),
        ...(parsedReturnDate !== undefined ? { returnDate: parsedReturnDate } : {}),
      },
      include: {
        doctor: { select: { id: true, name: true } },
        appointment: { select: { id: true, date: true, reason: true, status: true } },
      },
    });

    res.status(200).json({
      status: 'success',
      data: updated,
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/v1/patients/me/portal (Exclusivo rol PATIENT: omite internalNotes e historia técnica)
export const getMyPatientPortal = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      res.status(401).json({ status: 'fail', message: 'Usuario no autenticado' });
      return;
    }

    const patient = await prisma.patient.findUnique({
      where: { userId },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        dateOfBirth: true,
        birthPlace: true,
        sex: true,
        phone: true,
        email: true,
        allergies: true,
        appointments: {
          select: {
            id: true,
            date: true,
            reason: true,
            status: true,
            doctor: { select: { id: true, name: true } },
          },
          orderBy: { date: 'desc' },
        },
        // Seguridad RBAC: NO seleccionamos internalNotes ni antecedentes internos
        clinicalConsultations: {
          select: {
            id: true,
            createdAt: true,
            diagnosis: true,
            prescriptions: true,
            referral: true,
            returnDate: true,
            doctor: { select: { id: true, name: true } },
          },
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!patient) {
      res.status(404).json({
        status: 'fail',
        message: 'No se encontró una ficha clínica vinculada a tu cuenta.',
      });
      return;
    }

    res.status(200).json({
      status: 'success',
      data: patient,
    });
  } catch (error) {
    next(error);
  }
};
