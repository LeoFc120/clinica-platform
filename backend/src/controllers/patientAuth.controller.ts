import type { Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/prisma.js';
import { sendMessage } from '../modules/whatsapp/whatsapp.provider.js';

const JWT_SECRET = process.env.JWT_SECRET || 'secreto_super_seguro';
const OTP_TTL_MS = 10 * 60 * 1000; // 10 minutos
const MAX_OTP_ATTEMPTS = 5;
const RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minutos
const MAX_REQUESTS_PER_PHONE = 3;
const MAX_REQUESTS_PER_IP = 10;

const ipBuckets = new Map<string, number[]>();

export const normalizeMexicanPhone = (rawPhone: string): string => {
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length === 10) {
    return `52${digits}`;
  }
  if (digits.startsWith('521') && digits.length === 13) {
    return `52${digits.slice(3)}`;
  }
  return digits;
};

const hashOtp = (phone: string, code: string): string =>
  crypto.createHash('sha256').update(`${phone}:${code}`).digest('hex');

const isIpRateLimited = (ip: string): boolean => {
  const now = Date.now();
  const timestamps = (ipBuckets.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
  if (timestamps.length >= MAX_REQUESTS_PER_IP) {
    ipBuckets.set(ip, timestamps);
    return true;
  }
  timestamps.push(now);
  ipBuckets.set(ip, timestamps);
  return false;
};

export const resetOtpRateLimits = (): void => {
  ipBuckets.clear();
};

const findPatientByNormalizedPhone = async (normalizedPhone: string) => {
  const last10 = normalizedPhone.slice(-10);
  return prisma.patient.findFirst({
    where: {
      OR: [
        { phone: normalizedPhone },
        { phone: `521${last10}` },
        ...(last10.length === 10 ? [{ phone: { endsWith: last10 } }] : []),
      ],
    },
  });
};

// POST /api/v1/auth/patient/request-otp
export const requestPatientOtp = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawPhone = String(req.body?.phone ?? '').trim();
    const normalizedPhone = normalizeMexicanPhone(rawPhone);

    if (!/^52\d{10}$/.test(normalizedPhone)) {
      return res.status(400).json({
        status: 'error',
        message: 'Ingresa un número de teléfono mexicano válido de 10 dígitos.',
      });
    }

    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    if (isIpRateLimited(clientIp)) {
      return res.status(429).json({
        status: 'error',
        message: 'Demasiadas solicitudes desde esta red. Intenta de nuevo en 15 minutos.',
      });
    }

    const windowStart = new Date(Date.now() - RATE_WINDOW_MS);
    const recentCount = await prisma.verificationCode.count({
      where: {
        phone: normalizedPhone,
        createdAt: { gte: windowStart },
      },
    });

    if (recentCount >= MAX_REQUESTS_PER_PHONE) {
      return res.status(429).json({
        status: 'error',
        message: 'Has solicitado varios códigos seguidos. Espera 15 minutos antes de pedir otro.',
      });
    }

    const existingPatient = await findPatientByNormalizedPhone(normalizedPhone);
    if (existingPatient?.userId) {
      return res.status(409).json({
        status: 'error',
        message: 'Este teléfono ya tiene una cuenta web activa. Inicia sesión con tu correo.',
      });
    }

    const code = String(crypto.randomInt(100000, 999999));
    const codeHash = hashOtp(normalizedPhone, code);
    const expiresAt = new Date(Date.now() + OTP_TTL_MS);

    const record = await prisma.verificationCode.create({
      data: {
        phone: normalizedPhone,
        codeHash,
        expiresAt,
      },
    });

    const clinicBotPhone = process.env.WHATSAPP_DISPLAY_PHONE || '5212761336151';
    const whatsappLink = `https://wa.me/${clinicBotPhone}?text=${encodeURIComponent(
      'Hola, quiero activar mi cuenta en Clínica Platform'
    )}`;

    try {
      await sendMessage(
        normalizedPhone,
        [
          `🔐 *Código de verificación — Clínica Platform*`,
          '',
          `Tu código de un solo uso es: *${code}*`,
          `Válido por 10 minutos. No lo compartas con nadie.`,
        ].join('\n')
      );
    } catch (sendError) {
      await prisma.verificationCode.delete({ where: { id: record.id } }).catch(() => {});
      const errMsg = sendError instanceof Error ? sendError.message : '';
      const isOutside24h =
        errMsg.includes('131047') || errMsg.includes('131026') || errMsg.includes('470');

      return res.status(422).json({
        status: 'error',
        code: isOutside24h ? 'WHATSAPP_WINDOW_CLOSED' : 'WHATSAPP_DELIVERY_FAILED',
        message:
          'Para recibir tu código por WhatsApp, envía primero un saludo al chat de la clínica y vuelve a presionar "Enviar código".',
        whatsappLink,
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Código de verificación enviado a tu WhatsApp.',
      patientExists: Boolean(existingPatient),
      patientPreview: existingPatient
        ? {
            firstName: existingPatient.firstName,
            lastName: existingPatient.lastName,
          }
        : null,
      whatsappLink,
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/v1/auth/patient/verify-register
export const verifyAndRegisterPatient = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const rawPhone = String(req.body?.phone ?? '').trim();
    const code = String(req.body?.code ?? '').trim();
    const email = String(req.body?.email ?? '')
      .trim()
      .toLowerCase();
    const password = String(req.body?.password ?? '');
    const firstName = String(req.body?.firstName ?? '').trim();
    const lastName = String(req.body?.lastName ?? '').trim();
    const dateOfBirthRaw = String(req.body?.dateOfBirth ?? '').trim();

    const normalizedPhone = normalizeMexicanPhone(rawPhone);

    if (!/^52\d{10}$/.test(normalizedPhone) || !/^\d{6}$/.test(code)) {
      return res.status(400).json({
        status: 'error',
        message: 'Teléfono o código de 6 dígitos con formato inválido.',
      });
    }

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({
        status: 'error',
        message: 'Proporciona un correo electrónico válido.',
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        status: 'error',
        message: 'La contraseña debe tener al menos 6 caracteres.',
      });
    }

    const latestOtp = await prisma.verificationCode.findFirst({
      where: {
        phone: normalizedPhone,
        usedAt: null,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!latestOtp) {
      return res.status(400).json({
        status: 'error',
        message: 'No hay un código activo para este teléfono. Solicita uno nuevo.',
      });
    }

    if (latestOtp.expiresAt.getTime() <= Date.now()) {
      return res.status(400).json({
        status: 'error',
        message: 'El código ha expirado. Solicita un nuevo código por WhatsApp.',
      });
    }

    if (latestOtp.attempts >= MAX_OTP_ATTEMPTS) {
      return res.status(429).json({
        status: 'error',
        message: 'Demasiados intentos fallidos. Solicita un nuevo código.',
      });
    }

    const incomingHash = hashOtp(normalizedPhone, code);
    if (incomingHash !== latestOtp.codeHash) {
      await prisma.verificationCode.update({
        where: { id: latestOtp.id },
        data: { attempts: { increment: 1 } },
      });
      return res.status(400).json({
        status: 'error',
        message: 'Código incorrecto. Verifica el mensaje en tu WhatsApp.',
      });
    }

    const existingUserByEmail = await prisma.user.findUnique({ where: { email } });
    if (existingUserByEmail) {
      return res.status(409).json({
        status: 'error',
        message: 'Este correo electrónico ya está registrado en el sistema.',
      });
    }

    const existingPatient = await findPatientByNormalizedPhone(normalizedPhone);
    if (existingPatient?.userId) {
      return res.status(409).json({
        status: 'error',
        message: 'Este paciente ya tiene una cuenta vinculada. Inicia sesión con tu correo.',
      });
    }

    if (!existingPatient) {
      if (!firstName || !lastName || !/^\d{4}-\d{2}-\d{2}$/.test(dateOfBirthRaw)) {
        return res.status(400).json({
          status: 'error',
          message:
            'Completa tu nombre, apellidos y fecha de nacimiento (YYYY-MM-DD) para crear tu ficha.',
        });
      }
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    const { user, patient } = await prisma.$transaction(async (tx) => {
      await tx.verificationCode.update({
        where: { id: latestOtp.id },
        data: { usedAt: new Date() },
      });

      const fullName = existingPatient
        ? `${existingPatient.firstName} ${existingPatient.lastName}`.trim()
        : `${firstName} ${lastName}`.trim();

      const createdUser = await tx.user.create({
        data: {
          name: fullName,
          email,
          password: hashedPassword,
          role: 'PATIENT',
        },
      });

      let linkedPatient;
      if (existingPatient) {
        linkedPatient = await tx.patient.update({
          where: { id: existingPatient.id },
          data: {
            userId: createdUser.id,
            phone: normalizedPhone,
            ...(existingPatient.email ? {} : { email }),
          },
        });
      } else {
        linkedPatient = await tx.patient.create({
          data: {
            firstName,
            lastName,
            dateOfBirth: new Date(`${dateOfBirthRaw}T00:00:00.000Z`),
            phone: normalizedPhone,
            email,
            userId: createdUser.id,
          },
        });
      }

      return { user: createdUser, patient: linkedPatient };
    });

    const token = jwt.sign({ userId: user.id, email: user.email, role: user.role }, JWT_SECRET, {
      expiresIn: '8h',
    });

    return res.status(201).json({
      status: 'success',
      message: 'Cuenta verificada y activada exitosamente.',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        patientId: patient.id,
      },
    });
  } catch (error) {
    next(error);
  }
};
