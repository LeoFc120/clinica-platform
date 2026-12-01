import type { Request, Response, NextFunction } from 'express';
import { prisma } from '../config/prisma.js';
import type { AuthRequest } from '../middlewares/auth.middleware.js';

const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

const timeToMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};

const minutesToTime = (totalMinutes: number): string => {
  const h = Math.floor(totalMinutes / 60)
    .toString()
    .padStart(2, '0');
  const m = (totalMinutes % 60).toString().padStart(2, '0');
  return `${h}:${m}`;
};

export const getDoctors = async (
  _req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const doctors = await prisma.user.findMany({
      where: { role: 'DOCTOR' },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        specialty: true,
        createdAt: true,
        schedules: {
          where: { isActive: true },
          orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
        },
      },
      orderBy: { name: 'asc' },
    });

    res.status(200).json({
      status: 'success',
      data: doctors,
    });
  } catch (error) {
    next(error);
  }
};

export const getDoctorSchedules = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const doctorId = String(req.params.id);

    const doctor = await prisma.user.findUnique({
      where: { id: doctorId },
      select: { id: true, name: true, role: true, specialty: true },
    });

    if (!doctor || doctor.role !== 'DOCTOR') {
      res.status(404).json({
        status: 'error',
        message: 'Médico no encontrado',
      });
      return;
    }

    const schedules = await prisma.doctorSchedule.findMany({
      where: { doctorId },
      orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
    });

    res.status(200).json({
      status: 'success',
      data: {
        doctor,
        schedules,
      },
    });
  } catch (error) {
    next(error);
  }
};

export const upsertDoctorSchedules = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const doctorId = String(req.params.id);
    const role = req.user?.role;
    const userId = req.user?.userId;
    const { schedules } = req.body as {
      schedules?: Array<{
        dayOfWeek: number;
        startTime: string;
        endTime: string;
        slotDuration?: number;
        isActive?: boolean;
      }>;
    };

    if (role === 'DOCTOR' && userId !== doctorId) {
      res.status(403).json({
        status: 'error',
        message: 'Acceso denegado: Solo puedes configurar tus propios horarios.',
      });
      return;
    }

    if (role !== 'DOCTOR' && role !== 'ADMIN') {
      res.status(403).json({
        status: 'error',
        message: 'Acceso denegado: No tienes permisos para modificar horarios médicos.',
      });
      return;
    }

    if (!Array.isArray(schedules)) {
      res.status(400).json({
        status: 'error',
        message: 'El campo schedules debe ser un arreglo de bloques horarios.',
      });
      return;
    }

    const doctor = await prisma.user.findUnique({
      where: { id: doctorId },
      select: { id: true, role: true },
    });

    if (!doctor || doctor.role !== 'DOCTOR') {
      res.status(404).json({
        status: 'error',
        message: 'Médico no encontrado',
      });
      return;
    }

    for (const item of schedules) {
      if (
        typeof item.dayOfWeek !== 'number' ||
        item.dayOfWeek < 0 ||
        item.dayOfWeek > 6 ||
        !TIME_REGEX.test(item.startTime) ||
        !TIME_REGEX.test(item.endTime)
      ) {
        res.status(400).json({
          status: 'error',
          message: 'Formato de día (0-6) o rango horario (HH:mm) inválido.',
        });
        return;
      }

      if (timeToMinutes(item.endTime) <= timeToMinutes(item.startTime)) {
        res.status(400).json({
          status: 'error',
          message: `La hora de fin (${item.endTime}) debe ser mayor a la hora de inicio (${item.startTime}).`,
        });
        return;
      }
    }

    const savedSchedules = await prisma.$transaction(async (tx) => {
      await tx.doctorSchedule.deleteMany({
        where: { doctorId },
      });

      if (schedules.length > 0) {
        await tx.doctorSchedule.createMany({
          data: schedules.map((item) => ({
            doctorId,
            dayOfWeek: item.dayOfWeek,
            startTime: item.startTime,
            endTime: item.endTime,
            slotDuration: item.slotDuration && item.slotDuration >= 10 ? item.slotDuration : 30,
            isActive: item.isActive !== undefined ? item.isActive : true,
          })),
        });
      }

      return tx.doctorSchedule.findMany({
        where: { doctorId },
        orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
      });
    });

    res.status(200).json({
      status: 'success',
      message: 'Horarios de disponibilidad guardados exitosamente',
      data: savedSchedules,
    });
  } catch (error) {
    next(error);
  }
};

export const getDoctorAvailableSlots = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const doctorId = String(req.params.id);
    const dateParam = typeof req.query.date === 'string' ? req.query.date : '';

    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
      res.status(400).json({
        status: 'error',
        message: 'Debes proporcionar una fecha válida en formato YYYY-MM-DD.',
      });
      return;
    }

    const [year, month, day] = dateParam.split('-').map(Number);
    const targetDate = new Date(year, month - 1, day);
    const dayOfWeek = targetDate.getDay();

    const daySchedules = await prisma.doctorSchedule.findMany({
      where: {
        doctorId,
        dayOfWeek,
        isActive: true,
      },
      orderBy: { startTime: 'asc' },
    });

    if (daySchedules.length === 0) {
      res.status(200).json({
        status: 'success',
        data: {
          date: dateParam,
          dayOfWeek,
          hasSchedule: false,
          availableSlots: [],
        },
      });
      return;
    }

    const startOfDay = new Date(year, month - 1, day, 0, 0, 0, 0);
    const endOfDay = new Date(year, month - 1, day, 23, 59, 59, 999);

    const existingAppointments = await prisma.appointment.findMany({
      where: {
        doctorId,
        status: { not: 'CANCELLED' },
        date: {
          gte: startOfDay,
          lte: endOfDay,
        },
      },
      select: { date: true },
    });

    const occupiedMinutes = new Set(
      existingAppointments.map((apt) => apt.date.getHours() * 60 + apt.date.getMinutes())
    );

    const availableSlots: string[] = [];

    for (const block of daySchedules) {
      const start = timeToMinutes(block.startTime);
      const end = timeToMinutes(block.endTime);
      const step = block.slotDuration || 30;

      for (let current = start; current + step <= end; current += step) {
        if (!occupiedMinutes.has(current)) {
          const slot = minutesToTime(current);
          if (!availableSlots.includes(slot)) {
            availableSlots.push(slot);
          }
        }
      }
    }

    res.status(200).json({
      status: 'success',
      data: {
        date: dateParam,
        dayOfWeek,
        hasSchedule: true,
        availableSlots,
      },
    });
  } catch (error) {
    next(error);
  }
};
