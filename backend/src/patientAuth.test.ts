import express from 'express';
import request from 'supertest';
import crypto from 'crypto';
import { describe, it, expect, beforeEach, jest } from '@jest/globals';

jest.mock('@prisma/client', () => ({
  Prisma: {
    TransactionIsolationLevel: {
      Serializable: 'Serializable',
    },
  },
}));

const mockSendMessage = jest.fn<() => Promise<void>>();
jest.mock('./modules/whatsapp/whatsapp.provider.js', () => ({
  sendMessage: (...args: unknown[]) => mockSendMessage(...(args as [])),
}));

jest.mock('./config/prisma.js', () => ({
  prisma: {
    verificationCode: {
      count: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    patient: {
      findFirst: jest.fn(),
      update: jest.fn(),
      create: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
      create: jest.fn(),
    },
    $transaction: jest.fn(),
  },
}));

import { prisma } from './config/prisma.js';
import authRoutes from './routes/auth.routes.js';
import { resetOtpRateLimits } from './controllers/patientAuth.controller.js';

const createTestApp = () => {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/auth', authRoutes);
  return app;
};

describe('Registro Verificado de Pacientes con OTP WhatsApp (TASK-027 / ADR-007)', () => {
  const app = createTestApp();

  beforeEach(() => {
    jest.clearAllMocks();
    resetOtpRateLimits();
  });

  it('POST /request-otp normaliza teléfono mexicano y envía código de 6 dígitos por WhatsApp', async () => {
    jest.spyOn(prisma.verificationCode, 'count').mockResolvedValue(0);
    jest.spyOn(prisma.patient, 'findFirst').mockResolvedValue({
      id: 'pat-1',
      firstName: 'María',
      lastName: 'López',
      dateOfBirth: new Date('1995-05-10'),
      phone: '522761001122',
      email: null,
      userId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    jest.spyOn(prisma.verificationCode, 'create').mockResolvedValue({
      id: 'otp-1',
      phone: '522761001122',
      codeHash: 'hash',
      attempts: 0,
      expiresAt: new Date(Date.now() + 600000),
      usedAt: null,
      createdAt: new Date(),
    });
    mockSendMessage.mockResolvedValue(undefined);

    const res = await request(app)
      .post('/api/v1/auth/patient/request-otp')
      .send({ phone: '2761001122' });

    expect(res.status).toBe(200);
    expect(res.body.patientExists).toBe(true);
    expect(res.body.patientPreview).toEqual({ firstName: 'María', lastName: 'López' });
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
  });

  it('POST /verify-register vincula paciente existente sin duplicarlo cuando el OTP es válido', async () => {
    const normalizedPhone = '522761001122';
    const rawCode = '482910';
    const validHash = crypto
      .createHash('sha256')
      .update(`${normalizedPhone}:${rawCode}`)
      .digest('hex');

    jest.spyOn(prisma.verificationCode, 'findFirst').mockResolvedValue({
      id: 'otp-1',
      phone: normalizedPhone,
      codeHash: validHash,
      attempts: 0,
      expiresAt: new Date(Date.now() + 600000),
      usedAt: null,
      createdAt: new Date(),
    });
    jest.spyOn(prisma.user, 'findUnique').mockResolvedValue(null);
    jest.spyOn(prisma.patient, 'findFirst').mockResolvedValue({
      id: 'pat-1',
      firstName: 'María',
      lastName: 'López',
      dateOfBirth: new Date('1995-05-10'),
      phone: normalizedPhone,
      email: null,
      userId: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const mockUpdatePatient = jest.fn<() => Promise<unknown>>().mockResolvedValue({
      id: 'pat-1',
      firstName: 'María',
      lastName: 'López',
      userId: 'user-pat-1',
    });
    const mockCreatePatient = jest.fn();

    jest.spyOn(prisma, '$transaction').mockImplementation((async (cb: (tx: unknown) => unknown) =>
      cb({
        verificationCode: { update: jest.fn() },
        user: {
          create: jest.fn<() => Promise<unknown>>().mockResolvedValue({
            id: 'user-pat-1',
            name: 'María López',
            email: 'maria@correo.com',
            role: 'PATIENT',
          }),
        },
        patient: {
          update: mockUpdatePatient,
          create: mockCreatePatient,
        },
      })) as never);

    const res = await request(app).post('/api/v1/auth/patient/verify-register').send({
      phone: '276 100 1122',
      code: rawCode,
      email: 'maria@correo.com',
      password: 'Password123',
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeDefined();
    expect(res.body.user.role).toBe('PATIENT');
    expect(mockUpdatePatient).toHaveBeenCalledTimes(1);
    expect(mockCreatePatient).not.toHaveBeenCalled();
  });

  it('POST /verify-register rechaza código incorrecto e incrementa intentos', async () => {
    jest.spyOn(prisma.verificationCode, 'findFirst').mockResolvedValue({
      id: 'otp-1',
      phone: '522761001122',
      codeHash: 'hash-distinto',
      attempts: 1,
      expiresAt: new Date(Date.now() + 600000),
      usedAt: null,
      createdAt: new Date(),
    });
    const updateOtpSpy = jest
      .spyOn(prisma.verificationCode, 'update')
      .mockResolvedValue({} as never);

    const res = await request(app).post('/api/v1/auth/patient/verify-register').send({
      phone: '2761001122',
      code: '000000',
      email: 'maria@correo.com',
      password: 'Password123',
    });

    expect(res.status).toBe(400);
    expect(updateOtpSpy).toHaveBeenCalledWith({
      where: { id: 'otp-1' },
      data: { attempts: { increment: 1 } },
    });
  });
});
