import type { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { prisma } from '../config/prisma.js';

const JWT_SECRET = process.env.JWT_SECRET || 'secreto_super_seguro';
const ALLOWED_STAFF_ROLES = ['ADMIN', 'DOCTOR', 'RECEPTIONIST'] as const;

export const getStaffUsers = async (_req: Request, res: Response): Promise<void> => {
  try {
    const users = await prisma.user.findMany({
      where: {
        role: { in: ['ADMIN', 'DOCTOR', 'RECEPTIONIST'] },
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        specialty: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    res.status(200).json({ data: users });
  } catch (error) {
    console.error('Error en getStaffUsers:', error);
    res.status(500).json({ error: 'Error interno al obtener el personal clínico' });
  }
};

export const updateStaffUser = async (req: Request, res: Response): Promise<void> => {
  try {
    const id = String(req.params.id ?? '').trim();
    const { name, email, role, specialty, password } = req.body;

    if (!id) {
      res.status(400).json({ error: 'ID de usuario inválido' });
      return;
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing || existing.role === 'PATIENT') {
      res.status(404).json({ error: 'Miembro del personal no encontrado' });
      return;
    }

    if (role !== undefined && !ALLOWED_STAFF_ROLES.includes(role)) {
      res.status(400).json({
        error: 'Rol inválido. Solo se permite ADMIN, DOCTOR o RECEPTIONIST.',
      });
      return;
    }

    if (password !== undefined && String(password).trim() !== '' && String(password).length < 6) {
      res.status(400).json({ error: 'La nueva contraseña debe tener al menos 6 caracteres' });
      return;
    }

    let normalizedEmail: string | undefined;
    if (email !== undefined) {
      normalizedEmail = String(email).trim().toLowerCase();
      if (!normalizedEmail) {
        res.status(400).json({ error: 'El correo electrónico no puede estar vacío' });
        return;
      }
      const duplicate = await prisma.user.findFirst({
        where: {
          email: normalizedEmail,
          id: { not: id },
        },
      });
      if (duplicate) {
        res.status(400).json({ error: 'Ese correo electrónico ya está en uso por otro usuario' });
        return;
      }
    }

    let hashedPassword: string | undefined;
    if (password !== undefined && String(password).trim() !== '') {
      const salt = await bcrypt.genSalt(10);
      hashedPassword = await bcrypt.hash(String(password), salt);
    }

    const effectiveRole = role !== undefined ? role : existing.role;
    let resolvedSpecialty: string | null | undefined;
    if (effectiveRole !== 'DOCTOR') {
      resolvedSpecialty = null;
    } else if (specialty !== undefined) {
      resolvedSpecialty = String(specialty).trim() || 'Medicina General';
    } else if (!existing.specialty) {
      resolvedSpecialty = 'Medicina General';
    }

    const updated = await prisma.user.update({
      where: { id },
      data: {
        ...(name !== undefined && String(name).trim() ? { name: String(name).trim() } : {}),
        ...(normalizedEmail ? { email: normalizedEmail } : {}),
        ...(role !== undefined ? { role } : {}),
        ...(resolvedSpecialty !== undefined ? { specialty: resolvedSpecialty } : {}),
        ...(hashedPassword ? { password: hashedPassword } : {}),
      },
      select: {
        id: true,
        name: true,
        email: true,
        role: true,
        specialty: true,
        createdAt: true,
      },
    });

    res.status(200).json({
      message: 'Datos del personal actualizados correctamente',
      user: updated,
    });
  } catch (error) {
    console.error('Error en updateStaffUser:', error);
    res.status(500).json({ error: 'Error interno al actualizar el personal' });
  }
};

export const register = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password, name, role, specialty } = req.body;

    if (!email || !password || !name) {
      res.status(400).json({ error: 'Faltan campos obligatorios (email, password, name)' });
      return;
    }

    if (String(password).length < 6) {
      res.status(400).json({ error: 'La contraseña debe tener al menos 6 caracteres' });
      return;
    }

    const assignedRole = role || 'RECEPTIONIST';
    if (!ALLOWED_STAFF_ROLES.includes(assignedRole)) {
      res.status(400).json({
        error: 'Rol inválido. Solo se permite registrar ADMIN, DOCTOR o RECEPTIONIST.',
      });
      return;
    }

    const normalizedEmail = String(email).trim().toLowerCase();
    const existingUser = await prisma.user.findUnique({ where: { email: normalizedEmail } });
    if (existingUser) {
      res.status(400).json({ error: 'El correo electrónico ya está registrado' });
      return;
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(String(password), salt);

    const assignedSpecialty =
      assignedRole === 'DOCTOR' ? String(specialty ?? '').trim() || 'Medicina General' : null;

    const newUser = await prisma.user.create({
      data: {
        email: normalizedEmail,
        password: hashedPassword,
        name: String(name).trim(),
        role: assignedRole,
        specialty: assignedSpecialty,
      },
    });

    const { password: _, ...userWithoutPassword } = newUser;

    res.status(201).json({
      message: 'Usuario registrado exitosamente',
      user: userWithoutPassword,
    });
  } catch (error) {
    console.error('Error en register:', error);
    res.status(500).json({ error: 'Error interno del servidor al registrar el usuario' });
  }
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      res.status(400).json({ error: 'Por favor, proporciona email y password' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { email: String(email).trim().toLowerCase() },
    });
    if (!user) {
      res.status(401).json({ error: 'Credenciales inválidas' });
      return;
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      res.status(401).json({ error: 'Credenciales inválidas' });
      return;
    }

    const token = jwt.sign({ userId: user.id, email: user.email, role: user.role }, JWT_SECRET, {
      expiresIn: '8h',
    });

    res.status(200).json({
      message: 'Login exitoso',
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        specialty: user.specialty,
      },
    });
  } catch (error) {
    console.error('Error en login:', error);
    res.status(500).json({ error: 'Error interno del servidor al iniciar sesión' });
  }
};
