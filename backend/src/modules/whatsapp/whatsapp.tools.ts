import { Type, type FunctionDeclaration } from '@google/genai';
import { Prisma } from '@prisma/client';
import { prisma } from '../../config/prisma.js';

const FALLBACK_WORK_HOURS = [9, 10, 11, 12, 13, 14, 15, 16]; // Respaldo si el médico aún no configura DoctorSchedule
const MEXICO_OFFSET_HOURS = 6; // America/Mexico_City (UTC-6 estándar)
const FRONTEND_BASE_URL = (
  process.env.FRONTEND_URL || 'https://clinica-platform-front.vercel.app'
).replace(/\/$/, '');

const SPANISH_WEEKDAYS = [
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
] as const;

const SPANISH_MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

const normalizePhoneDigits = (phone: string): string => {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('521') && digits.length === 13) {
    return `52${digits.slice(3)}`;
  }
  return digits;
};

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

const buildMexicoDateUtc = (
  dateStr: string,
  hourLocal: number,
  minuteLocal: number = 0
): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utcDate = new Date(
    Date.UTC(year, month, day, hourLocal + MEXICO_OFFSET_HOURS, minuteLocal, 0, 0)
  );
  return Number.isNaN(utcDate.getTime()) ? null : utcDate;
};

const formatMexicoDateTime = (utcDate: Date): string => {
  const localMs = utcDate.getTime() - MEXICO_OFFSET_HOURS * 60 * 60 * 1000;
  const local = new Date(localMs);
  const yyyy = local.getUTCFullYear();
  const mm = String(local.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(local.getUTCDate()).padStart(2, '0');
  const hh = String(local.getUTCHours()).padStart(2, '0');
  const min = String(local.getUTCMinutes()).padStart(2, '0');
  const dayName = SPANISH_WEEKDAYS[local.getUTCDay()] ?? '';
  return `${dayName} ${yyyy}-${mm}-${dd} ${hh}:${min}`;
};

const getMexicoDateDetails = (
  dateStr: string
): { dayOfWeek: number; diaSemana: string; fechaLegible: string } | null => {
  const noonUtc = buildMexicoDateUtc(dateStr, 12, 0);
  if (!noonUtc) return null;
  const dayOfWeek = noonUtc.getUTCDay();
  const diaSemana = SPANISH_WEEKDAYS[dayOfWeek] ?? '';
  const day = noonUtc.getUTCDate();
  const monthName = SPANISH_MONTHS[noonUtc.getUTCMonth()] ?? '';
  const year = noonUtc.getUTCFullYear();
  return {
    dayOfWeek,
    diaSemana,
    fechaLegible: `${diaSemana} ${day} de ${monthName} de ${year}`,
  };
};

const buildPortalLinkInfo = (hasWebAccount: boolean) => ({
  cuentaWebActiva: hasWebAccount,
  urlPortalWeb: hasWebAccount
    ? `${FRONTEND_BASE_URL}/login`
    : `${FRONTEND_BASE_URL}/registro-paciente`,
  instruccionPortal: hasWebAccount
    ? `El paciente ya tiene cuenta web activa. Usa únicamente ${FRONTEND_BASE_URL}/login si compartes enlace del portal.`
    : `Si el paciente desea ver sus citas o historial web, puede activar su cuenta en ${FRONTEND_BASE_URL}/registro-paciente con este mismo teléfono.`,
});

export const whatsappToolDeclarations: FunctionDeclaration[] = [
  {
    name: 'buscar_paciente',
    description:
      'Busca al paciente por el número de teléfono de WhatsApp actual y devuelve sus datos, estado de cuenta web y citas activas (PENDING).',
    parameters: {
      type: Type.OBJECT,
      properties: {},
    },
  },
  {
    name: 'listar_horarios_disponibles',
    description:
      'Lista los médicos disponibles, su especialidad y los horarios libres reales configurados por cada médico (hora de México) para una fecha YYYY-MM-DD. Siempre respeta exactamente los campos diaSemana y fechaLegible devueltos.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        fecha: {
          type: Type.STRING,
          description: 'Fecha a consultar en formato YYYY-MM-DD (ejemplo: 2026-12-03).',
        },
        medico: {
          type: Type.STRING,
          description: 'Nombre parcial, especialidad o ID opcional del médico a filtrar.',
        },
      },
      required: ['fecha'],
    },
  },
  {
    name: 'agendar_cita',
    description:
      'Agenda una cita médica validando disponibilidad real del médico en tiempo real. Si el paciente aún no está registrado, requiere nombreCompleto y fechaNacimiento.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        doctorId: {
          type: Type.STRING,
          description: 'UUID del médico elegido (obtenido de listar_horarios_disponibles).',
        },
        fecha: {
          type: Type.STRING,
          description: 'Fecha de la cita en formato YYYY-MM-DD.',
        },
        hora: {
          type: Type.STRING,
          description:
            'Hora exacta en formato HH:mm (24h, obtenida de horariosLibres, ejemplo: 10:00 o 10:30).',
        },
        motivo: {
          type: Type.STRING,
          description: 'Motivo breve de la consulta médica.',
        },
        nombreCompleto: {
          type: Type.STRING,
          description: 'Nombre y apellidos del paciente (obligatorio si el paciente no existe).',
        },
        fechaNacimiento: {
          type: Type.STRING,
          description:
            'Fecha de nacimiento en formato YYYY-MM-DD (obligatorio si el paciente no existe).',
        },
      },
      required: ['doctorId', 'fecha', 'hora', 'motivo'],
    },
  },
  {
    name: 'cancelar_cita',
    description:
      'Cancela una cita pendiente perteneciente al paciente actual cambiando su estado a CANCELLED.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        citaId: {
          type: Type.STRING,
          description: 'UUID de la cita a cancelar (obtenido de buscar_paciente).',
        },
      },
      required: ['citaId'],
    },
  },
];

const findPatientBySenderPhone = async (senderPhone: string) => {
  const normalized = normalizePhoneDigits(senderPhone);
  const last10 = normalized.slice(-10);

  return prisma.patient.findFirst({
    where: {
      OR: [
        { phone: senderPhone },
        { phone: normalized },
        ...(last10.length === 10 ? [{ phone: { endsWith: last10 } }] : []),
      ],
    },
    include: {
      appointments: {
        where: { status: 'PENDING' },
        include: { doctor: { select: { id: true, name: true, specialty: true } } },
        orderBy: { date: 'asc' },
      },
    },
  });
};

export const executeWhatsappTool = async (
  toolName: string,
  args: Record<string, unknown>,
  senderPhone: string
): Promise<Record<string, unknown>> => {
  if (toolName === 'buscar_paciente') {
    const patient = await findPatientBySenderPhone(senderPhone);
    if (!patient) {
      return {
        encontrado: false,
        mensaje:
          'No existe un paciente registrado con este teléfono. Pide su nombre completo y fecha de nacimiento antes de agendar.',
        ...buildPortalLinkInfo(false),
      };
    }

    return {
      encontrado: true,
      paciente: {
        id: patient.id,
        nombre: `${patient.firstName} ${patient.lastName}`.trim(),
        telefono: patient.phone,
      },
      ...buildPortalLinkInfo(Boolean(patient.userId)),
      citasPendientes: patient.appointments.map((apt) => ({
        citaId: apt.id,
        fechaHoraMexico: formatMexicoDateTime(apt.date),
        medico: apt.doctor.name,
        especialidad: apt.doctor.specialty || 'Medicina General',
        motivo: apt.reason,
        estado: apt.status,
      })),
    };
  }

  if (toolName === 'listar_horarios_disponibles') {
    const fecha = String(args.fecha ?? '').trim();
    const medicoFiltro = args.medico ? String(args.medico).trim().toLowerCase() : '';

    const dateInfo = getMexicoDateDetails(fecha);
    if (!dateInfo) {
      return { error: 'Formato de fecha inválido. Usa YYYY-MM-DD.' };
    }

    const { dayOfWeek, diaSemana, fechaLegible } = dateInfo;
    const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

    const doctorsRaw = await prisma.user.findMany({
      where: {
        role: 'DOCTOR',
        ...(medicoFiltro
          ? {
              OR: [
                { id: medicoFiltro },
                { name: { contains: medicoFiltro, mode: 'insensitive' } },
                { specialty: { contains: medicoFiltro, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      select: {
        id: true,
        name: true,
        specialty: true,
        schedules: {
          orderBy: [{ dayOfWeek: 'asc' }, { startTime: 'asc' }],
        },
      },
      orderBy: { name: 'asc' },
    });

    const doctors = Array.isArray(doctorsRaw) ? doctorsRaw : [];

    if (doctors.length === 0) {
      if (isWeekend) {
        return {
          fecha,
          diaSemana,
          fechaLegible,
          disponible: false,
          mensaje: 'La clínica atiende únicamente de Lunes a Viernes de 09:00 a 17:00.',
        };
      }
      return {
        fecha,
        diaSemana,
        fechaLegible,
        disponible: false,
        mensaje: 'No se encontraron médicos registrados con ese criterio.',
      };
    }

    const dayStartUtc = buildMexicoDateUtc(fecha, 0, 0)!;
    const dayEndUtc = buildMexicoDateUtc(fecha, 24, 0)!;

    const existingAppointmentsRaw = await prisma.appointment.findMany({
      where: {
        doctorId: { in: doctors.map((d) => d.id) },
        status: { not: 'CANCELLED' },
        date: { gte: dayStartUtc, lt: dayEndUtc },
      },
      select: { doctorId: true, date: true },
    });

    const existingAppointments = Array.isArray(existingAppointmentsRaw)
      ? existingAppointmentsRaw
      : [];

    const nowMs = Date.now();

    const agendaPorMedico = doctors.map((doc) => {
      const busyMinutes = new Set(
        existingAppointments
          .filter((a) => a.doctorId === doc.id)
          .map((a) => {
            const localMs = a.date.getTime() - MEXICO_OFFSET_HOURS * 60 * 60 * 1000;
            const localDate = new Date(localMs);
            return localDate.getUTCHours() * 60 + localDate.getUTCMinutes();
          })
      );

      const schedules = Array.isArray(doc.schedules) ? doc.schedules : [];
      const hasConfiguredSchedules = schedules.length > 0;
      const horariosLibres: string[] = [];

      if (hasConfiguredSchedules) {
        const activeDayBlocks = schedules.filter((s) => s.dayOfWeek === dayOfWeek && s.isActive);

        for (const block of activeDayBlocks) {
          const startMin = timeToMinutes(block.startTime);
          const endMin = timeToMinutes(block.endTime);
          const step = block.slotDuration && block.slotDuration >= 10 ? block.slotDuration : 30;

          for (let current = startMin; current + step <= endMin; current += step) {
            if (busyMinutes.has(current)) continue;
            const hourLocal = Math.floor(current / 60);
            const minuteLocal = current % 60;
            const slotUtc = buildMexicoDateUtc(fecha, hourLocal, minuteLocal);
            if (slotUtc && slotUtc.getTime() > nowMs) {
              const formatted = minutesToTime(current);
              if (!horariosLibres.includes(formatted)) {
                horariosLibres.push(formatted);
              }
            }
          }
        }
      } else if (!isWeekend) {
        for (const hour of FALLBACK_WORK_HOURS) {
          const currentMin = hour * 60;
          if (busyMinutes.has(currentMin)) continue;
          const slotUtc = buildMexicoDateUtc(fecha, hour, 0);
          if (slotUtc && slotUtc.getTime() > nowMs) {
            horariosLibres.push(`${String(hour).padStart(2, '0')}:00`);
          }
        }
      }

      const diasAtencion = hasConfiguredSchedules
        ? Array.from(
            new Set(
              schedules
                .filter((s) => s.isActive)
                .map((s) => SPANISH_WEEKDAYS[s.dayOfWeek] ?? '')
                .filter(Boolean)
            )
          )
        : ['lunes', 'martes', 'miércoles', 'jueves', 'viernes'];

      return {
        doctorId: doc.id,
        medico: doc.name,
        especialidad: doc.specialty || 'Medicina General',
        diasQueAtiende: diasAtencion,
        disponibleEseDia: horariosLibres.length > 0,
        horariosLibres,
      };
    });

    const anyAvailable = agendaPorMedico.some((d) => d.horariosLibres.length > 0);
    const anyCustomSchedule = doctors.some(
      (d) => Array.isArray(d.schedules) && d.schedules.length > 0
    );

    if (isWeekend && !anyCustomSchedule && !anyAvailable) {
      return {
        fecha,
        diaSemana,
        fechaLegible,
        disponible: false,
        mensaje: 'La clínica atiende únicamente de Lunes a Viernes de 09:00 a 17:00.',
      };
    }

    return {
      fecha,
      diaSemana,
      fechaLegible,
      zonaHoraria: 'America/Mexico_City',
      hayDisponibilidad: anyAvailable,
      notaCalendario: `La fecha ${fecha} corresponde exactamente al día ${fechaLegible}. No cambies el nombre del día.`,
      medicos: agendaPorMedico,
    };
  }

  if (toolName === 'agendar_cita') {
    const doctorId = String(args.doctorId ?? '').trim();
    const fecha = String(args.fecha ?? '').trim();
    const horaRaw = String(args.hora ?? '').trim();
    const motivo = String(args.motivo ?? 'Consulta general').trim();
    const nombreCompleto = args.nombreCompleto ? String(args.nombreCompleto).trim() : '';
    const fechaNacimientoRaw = args.fechaNacimiento ? String(args.fechaNacimiento).trim() : '';

    const timeMatch = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(horaRaw);
    const hourLocal = timeMatch ? Number(timeMatch[1]) : -1;
    const minuteLocal = timeMatch ? Number(timeMatch[2]) : -1;
    const requestedMinutes = hourLocal * 60 + minuteLocal;

    const dateInfo = getMexicoDateDetails(fecha);

    if (!doctorId || !dateInfo || hourLocal < 0) {
      return {
        exito: false,
        error: 'Parámetros inválidos. Verifica doctorId, fecha (YYYY-MM-DD) y hora (HH:mm).',
      };
    }

    const { dayOfWeek, fechaLegible } = dateInfo;

    const slotStartUtc = buildMexicoDateUtc(fecha, hourLocal, minuteLocal)!;
    if (slotStartUtc.getTime() <= Date.now()) {
      return { exito: false, error: 'No se pueden agendar citas en fechas u horas pasadas.' };
    }

    try {
      const result = await prisma.$transaction(
        async (tx) => {
          const doctor = await tx.user.findFirst({
            where: { id: doctorId, role: 'DOCTOR' },
            select: {
              id: true,
              name: true,
              specialty: true,
              schedules: true,
            },
          });
          if (!doctor) {
            throw new Error('DOCTOR_NOT_FOUND');
          }

          const schedules = Array.isArray(doctor.schedules) ? doctor.schedules : [];
          let slotDurationMinutes = 30;

          if (schedules.length > 0) {
            const matchingBlock = schedules.find((block) => {
              if (block.dayOfWeek !== dayOfWeek || !block.isActive) return false;
              const start = timeToMinutes(block.startTime);
              const end = timeToMinutes(block.endTime);
              const step = block.slotDuration || 30;
              return (
                requestedMinutes >= start &&
                requestedMinutes + step <= end &&
                (requestedMinutes - start) % step === 0
              );
            });

            if (!matchingBlock) {
              throw new Error('OUT_OF_SCHEDULE');
            }
            slotDurationMinutes = matchingBlock.slotDuration || 30;
          } else {
            if (
              dayOfWeek < 1 ||
              dayOfWeek > 5 ||
              !FALLBACK_WORK_HOURS.includes(hourLocal) ||
              minuteLocal !== 0
            ) {
              throw new Error('OUT_OF_SCHEDULE');
            }
            slotDurationMinutes = 60;
          }

          const slotEndUtc = new Date(slotStartUtc.getTime() + slotDurationMinutes * 60 * 1000);

          const conflict = await tx.appointment.findFirst({
            where: {
              doctorId,
              status: { not: 'CANCELLED' },
              date: { gte: slotStartUtc, lt: slotEndUtc },
            },
          });

          if (conflict) {
            throw new Error('SLOT_TAKEN');
          }

          const normalizedPhone = normalizePhoneDigits(senderPhone);
          const last10 = normalizedPhone.slice(-10);

          let patient = await tx.patient.findFirst({
            where: {
              OR: [
                { phone: senderPhone },
                { phone: normalizedPhone },
                ...(last10.length === 10 ? [{ phone: { endsWith: last10 } }] : []),
              ],
            },
          });

          if (!patient) {
            if (!nombreCompleto || !/^\d{4}-\d{2}-\d{2}$/.test(fechaNacimientoRaw)) {
              throw new Error('MISSING_PATIENT_DATA');
            }

            const parts = nombreCompleto.split(/\s+/);
            const firstName = parts[0] ?? nombreCompleto;
            const lastName = parts.slice(1).join(' ') || 'Sin Apellido';
            const dob = new Date(`${fechaNacimientoRaw}T00:00:00.000Z`);

            if (Number.isNaN(dob.getTime())) {
              throw new Error('INVALID_DOB');
            }

            patient = await tx.patient.create({
              data: {
                firstName,
                lastName,
                dateOfBirth: dob,
                phone: normalizedPhone,
              },
            });
          }

          const appointment = await tx.appointment.create({
            data: {
              date: slotStartUtc,
              reason: motivo,
              status: 'PENDING',
              patientId: patient.id,
              doctorId: doctor.id,
            },
          });

          return { appointment, patient, doctor };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );

      if (!result || !result.appointment) {
        return {
          exito: false,
          error:
            'El médico no atiende en ese día u horario. Consulta listar_horarios_disponibles para ofrecer sus horarios reales.',
        };
      }

      return {
        exito: true,
        citaId: result.appointment.id,
        paciente: `${result.patient.firstName} ${result.patient.lastName}`.trim(),
        medico: result.doctor.name,
        especialidad: result.doctor.specialty || 'Medicina General',
        fechaLegible,
        fechaHoraMexico: formatMexicoDateTime(result.appointment.date),
        motivo: result.appointment.reason,
        estado: result.appointment.status,
        ...buildPortalLinkInfo(Boolean(result.patient.userId)),
      };
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'OUT_OF_SCHEDULE') {
        return {
          exito: false,
          error:
            'El médico no atiende en ese día u horario. Consulta listar_horarios_disponibles para ofrecer sus horarios reales.',
        };
      }
      if (code === 'SLOT_TAKEN') {
        return {
          exito: false,
          error:
            'Ese horario acaba de ser ocupado por otro paciente. Consulta de nuevo los horarios disponibles y ofrece otra opción.',
        };
      }
      if (code === 'MISSING_PATIENT_DATA' || code === 'INVALID_DOB') {
        return {
          exito: false,
          error:
            'El paciente es nuevo. Solicita su nombre completo y fecha de nacimiento (YYYY-MM-DD) antes de confirmar la cita.',
        };
      }
      if (code === 'DOCTOR_NOT_FOUND') {
        return { exito: false, error: 'El médico seleccionado no existe.' };
      }
      throw error;
    }
  }

  if (toolName === 'cancelar_cita') {
    const citaId = String(args.citaId ?? '').trim();
    if (!citaId) {
      return { exito: false, error: 'Se requiere el citaId para cancelar.' };
    }

    const patient = await findPatientBySenderPhone(senderPhone);
    if (!patient) {
      return { exito: false, error: 'No se encontró un paciente asociado a este teléfono.' };
    }

    const appointment = await prisma.appointment.findFirst({
      where: { id: citaId, patientId: patient.id },
      include: { doctor: { select: { name: true, specialty: true } } },
    });

    if (!appointment) {
      return {
        exito: false,
        error: 'No se encontró esa cita asociada a tu número de teléfono.',
      };
    }

    if (appointment.status === 'CANCELLED') {
      return { exito: false, error: 'Esa cita ya se encuentra cancelada.' };
    }

    if (appointment.status === 'COMPLETED') {
      return { exito: false, error: 'No es posible cancelar una cita ya completada.' };
    }

    await prisma.appointment.update({
      where: { id: appointment.id },
      data: { status: 'CANCELLED' },
    });

    return {
      exito: true,
      citaId: appointment.id,
      medico: appointment.doctor.name,
      especialidad: appointment.doctor.specialty || 'Medicina General',
      fechaHoraMexico: formatMexicoDateTime(appointment.date),
      estado: 'CANCELLED',
      ...buildPortalLinkInfo(Boolean(patient.userId)),
    };
  }

  return { error: `Herramienta desconocida: ${toolName}` };
};
