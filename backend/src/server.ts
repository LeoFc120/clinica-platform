import express from 'express';
import type { Request, Response } from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import apiRouter from './routes/index.js';
import whatsappRoutes from './modules/whatsapp/whatsapp.routes.js';
import { errorHandler } from './middlewares/errorHandler.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 4000;

// Necesario en Render/proxies inversos para leer correctamente req.ip en rate limiters
app.set('trust proxy', 1);

app.use(cors());
app.use(
  express.json({
    verify: (req, _res, buf) => {
      (req as Request & { rawBody?: Buffer }).rawBody = buf;
    },
  })
);

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ status: 'OK', message: 'Clinica Platform Backend is running' });
});

// Rutas base de la API v1 (TASK-005)
app.use('/api/v1', apiRouter);

// Módulo aislado de WhatsApp Cloud API (TASK-023)
app.use('/api/whatsapp', whatsappRoutes);

// Manejo de rutas inexistentes (404)
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    status: 'fail',
    message: 'Ruta no encontrada',
  });
});

// Middleware global de errores
app.use(errorHandler);

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
}

export { app };
export default app;
