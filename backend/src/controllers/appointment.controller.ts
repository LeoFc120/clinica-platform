import type { Response, NextFunction } from 'express';
import { prisma } from '../config/prisma.js';
import type { AuthRequest } from '../middlewares/auth.middleware.js';

const timeToMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

// Crear una nueva cita
export const createAppointment = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { date, reason, patientId, doctorId, status } = req.body;
    const role = req.user?.role;
    const userId = req.user?.userId;

    // La recepcionista no puede registrar notas clínicas / consultas completadas en expedientes
    if (role === 'RECEPTIONIST' && status === 'COMPLETED') {
      return res.status(403).json({
        status: 'error',
        message: 'Acceso denegado: Recepción no tiene permisos para registrar notas clínicas.',
      });
    }

    // Un doctor solo puede crear citas asignadas a sí mismo
    const assignedDoctorId = role === 'DOCTOR' && userId ? userId : doctorId;
    const appointmentDate = new Date(date);

    // Validar disponibilidad si el médico ya configuró horarios semanales
    const doctorTotalSchedules = await prisma.doctorSchedule.count({
      where: { doctorId: assignedDoctorId },
    });

    if (doctorTotalSchedules > 0) {
      const dayOfWeek = appointmentDate.getDay();
      const requestedMinutes = appointmentDate.getHours() * 60 + appointmentDate.getMinutes();

      const activeDayBlocks = await prisma.doctorSchedule.findMany({
        where: {
          doctorId: assignedDoctorId,
          dayOfWeek,
          isActive: true,
        },
      });

      const fitsInSchedule = activeDayBlocks.some((block) => {
        const start = timeToMinutes(block.startTime);
        const end = timeToMinutes(block.endTime);
        return requestedMinutes >= start && requestedMinutes < end;
      });

      if (!fitsInSchedule) {
        return res.status(400).json({
          status: 'error',
          message: 'El médico no tiene disponibilidad configurada en ese día u horario.',
        });
      }
    }

    // Evitar doble reserva exacta para el mismo médico
    const overlappingAppointment = await prisma.appointment.findFirst({
      where: {
        doctorId: assignedDoctorId,
        date: appointmentDate,
        status: { not: 'CANCELLED' },
      },
    });

    if (overlappingAppointment) {
      return res.status(409).json({
        status: 'error',
        message: 'El médico ya tiene una cita agendada en ese horario.',
      });
    }

    const newAppointment = await prisma.appointment.create({
      data: {
        date: appointmentDate,
        reason,
        patientId,
        doctorId: assignedDoctorId,
        status: status || 'PENDING',
      },
    });

    res.status(201).json({
      message: 'Cita creada exitosamente',
      data: newAppointment,
    });
  } catch (error) {
    next(error);
  }
};

// Obtener citas filtradas estrictamente por rol del JWT
export const getAppointments = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const role = req.user?.role;
    const userId = req.user?.userId;
    const queryDoctorId = typeof req.query.doctorId === 'string' ? req.query.doctorId : undefined;

    if (!role || !userId) {
      return res.status(401).json({ status: 'error', message: 'Usuario no autenticado' });
    }

    let whereClause: Record<string, unknown> = {};

    if (role === 'DOCTOR') {
      whereClause = { doctorId: userId };
    } else if (role === 'PATIENT') {
      whereClause = { patient: { userId } };
    } else if ((role === 'RECEPTIONIST' || role === 'ADMIN') && queryDoctorId) {
      whereClause = { doctorId: queryDoctorId };
    }

    const appointments = await prisma.appointment.findMany({
      where: whereClause,
      include: {
        patient: {
          select: { id: true, firstName: true, lastName: true, phone: true },
        },
        doctor: {
          select: { id: true, name: true, role: true, specialty: true },
        },
      },
      orderBy: {
        date: 'asc',
      },
    });

    res.status(200).json({
      data: appointments,
    });
  } catch (error) {
    next(error);
  }
};

// Obtener una cita por su ID validando pertenencia
export const getAppointmentById = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const role = req.user?.role;
    const userId = req.user?.userId;

    const appointment = await prisma.appointment.findUnique({
      where: { id: String(id) },
      include: {
        patient: {
          select: { id: true, firstName: true, lastName: true, phone: true, userId: true },
        },
        doctor: {
          select: { id: true, name: true, role: true, specialty: true },
        },
      },
    });

    if (!appointment) {
      return res.status(404).json({
        status: 'error',
        message: 'Cita no encontrada',
      });
    }

    if (role === 'DOCTOR' && appointment.doctorId !== userId) {
      return res.status(403).json({
        status: 'error',
        message: 'Acceso denegado: Esta cita pertenece a otro médico.',
      });
    }

    if (role === 'PATIENT' && appointment.patient.userId !== userId) {
      return res.status(403).json({
        status: 'error',
        message: 'Acceso denegado: No puedes consultar citas de otro paciente.',
      });
    }

    res.status(200).json({
      status: 'success',
      data: appointment,
    });
  } catch (error) {
    next(error);
  }
};

// Actualizar una cita existente
export const updateAppointment = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const { date, reason, patientId, doctorId, status } = req.body;
    const role = req.user?.role;
    const userId = req.user?.userId;

    const existingAppointment = await prisma.appointment.findUnique({
      where: { id: String(id) },
    });

    if (!existingAppointment) {
      return res.status(404).json({
        status: 'error',
        message: 'Cita no encontrada',
      });
    }

    if (role === 'DOCTOR') {
      if (existingAppointment.doctorId !== userId) {
        return res.status(403).json({
          status: 'error',
          message: 'Acceso denegado: Solo puedes gestionar tus propias citas.',
        });
      }
      if (doctorId && doctorId !== userId) {
        return res.status(403).json({
          status: 'error',
          message: 'Acceso denegado: No puedes reasignar la cita a otro médico.',
        });
      }
    }

    if (role === 'RECEPTIONIST') {
      if (status === 'COMPLETED' || existingAppointment.status === 'COMPLETED') {
        return res.status(403).json({
          status: 'error',
          message:
            'Acceso denegado: Recepción no tiene permisos para modificar expedientes o consultas completadas.',
        });
      }
    }

    const updatedAppointment = await prisma.appointment.update({
      where: { id: String(id) },
      data: {
        ...(date && { date: new Date(date) }),
        ...(reason && { reason }),
        ...(patientId && { patientId }),
        ...(doctorId && { doctorId }),
        ...(status && { status }),
      },
    });

    res.status(200).json({
      status: 'success',
      message: 'Cita actualizada exitosamente',
      data: updatedAppointment,
    });
  } catch (error) {
    next(error);
  }
};

// Eliminar una cita
export const deleteAppointment = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const { id } = req.params;
    const role = req.user?.role;

    const existingAppointment = await prisma.appointment.findUnique({
      where: { id: String(id) },
    });

    if (!existingAppointment) {
      return res.status(404).json({
        status: 'error',
        message: 'Cita no encontrada',
      });
    }

    if (role === 'RECEPTIONIST' && existingAppointment.status === 'COMPLETED') {
      return res.status(403).json({
        status: 'error',
        message: 'Acceso denegado: Recepción no puede eliminar registros clínicos completados.',
      });
    }

    await prisma.appointment.delete({
      where: { id: String(id) },
    });

    res.status(200).json({
      status: 'success',
      message: 'Cita eliminada exitosamente',
    });
  } catch (error) {
    next(error);
  }
};
