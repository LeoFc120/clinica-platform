import express from 'express';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { describe, it, expect, beforeEach, jest } from '@jest/globals';

jest.mock('@prisma/client', () => ({
  Prisma: {
    TransactionIsolationLevel: {
      Serializable: 'Serializable',
    },
  },
}));

jest.mock('./config/prisma.js', () => ({
  prisma: {
    appointment: {
      findMany: jest.fn(),
      findUnique: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    patient: {
      findMany: jest.fn(),
      create: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
  },
}));

import { prisma } from './config/prisma.js';
import appointmentRoutes from './routes/appointment.routes.js';
import patientRoutes from './routes/patient.routes.js';

const JWT_SECRET = process.env.JWT_SECRET || 'secreto_super_seguro';

const signToken = (userId: string, role: string) =>
  jwt.sign({ userId, email: `${role.toLowerCase()}@clinica.com`, role }, JWT_SECRET, {
    expiresIn: '1h',
  });

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/appointments', appointmentRoutes);
  app.use('/api/v1/patients', patientRoutes);
  return app;
};

describe('Control de Acceso por Roles RBAC (TASK-025 / ADR-006)', () => {
  const app = createTestApp();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('DOCTOR: GET /appointments filtra estrictamente por su propio doctorId', async () => {
    const doctorId = '11111111-1111-4111-8111-111111111111';
    const token = signToken(doctorId, 'DOCTOR');
    const findManySpy = jest.spyOn(prisma.appointment, 'findMany').mockResolvedValue([]);

    const res = await request(app)
      .get('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { doctorId },
      })
    );
  });

  it('RECEPTIONIST: GET /appointments permite ver todas las citas o filtrar por doctorId', async () => {
    const token = signToken('22222222-2222-4222-8222-222222222222', 'RECEPTIONIST');
    const targetDoctorId = '11111111-1111-4111-8111-111111111111';
    const findManySpy = jest.spyOn(prisma.appointment, 'findMany').mockResolvedValue([]);

    const resAll = await request(app)
      .get('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`);
    expect(resAll.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledWith(expect.objectContaining({ where: {} }));

    const resFiltered = await request(app)
      .get(`/api/v1/appointments?doctorId=${targetDoctorId}`)
      .set('Authorization', `Bearer ${token}`);
    expect(resFiltered.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({ where: { doctorId: targetDoctorId } })
    );
  });

  it('RECEPTIONIST: bloquea con 403 crear una nota clínica (status COMPLETED)', async () => {
    const token = signToken('22222222-2222-4222-8222-222222222222', 'RECEPTIONIST');

    const res = await request(app)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`)
      .send({
        date: '2026-12-03T16:00:00.000Z',
        reason: 'Nota clínica de diagnóstico',
        patientId: '33333333-3333-4333-8333-333333333333',
        doctorId: '11111111-1111-4111-8111-111111111111',
        status: 'COMPLETED',
      });

    expect(res.status).toBe(403);
  });

  it('PATIENT: GET /appointments filtra por patient.userId y bloquea acceso al directorio /patients', async () => {
    const patientUserId = '44444444-4444-4444-8444-444444444444';
    const token = signToken(patientUserId, 'PATIENT');
    const findManySpy = jest.spyOn(prisma.appointment, 'findMany').mockResolvedValue([]);

    const resApts = await request(app)
      .get('/api/v1/appointments')
      .set('Authorization', `Bearer ${token}`);
    expect(resApts.status).toBe(200);
    expect(findManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { patient: { userId: patientUserId } },
      })
    );

    const resPatients = await request(app)
      .get('/api/v1/patients')
      .set('Authorization', `Bearer ${token}`);
    expect(resPatients.status).toBe(403);
  });
});
