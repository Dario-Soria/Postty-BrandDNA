import path from 'path';
import dotenv from 'dotenv';
import Fastify from 'fastify';
import brandIntelligenceRoutes from './routes/brand-intelligence';
import instagramDnaRoutes from './routes/instagram-dna';
import { startBrandJobProcessor, stopBrandJobProcessor } from './modules/brandIntelligence/brandJobProcessor';
import { brandRoutes } from './routes/brand.routes';
dotenv.config();
dotenv.config({ path: path.resolve(process.cwd(), '.env') });
dotenv.config({ path: path.resolve(__dirname, '..', '.env') });

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = '0.0.0.0';
const BODY_LIMIT_BYTES = parseInt(process.env.POSTTY_BODY_LIMIT_BYTES || '31457280', 10);

const fastify = Fastify({
  logger: true,
  bodyLimit: BODY_LIMIT_BYTES,
  trustProxy: true,
});

async function start(): Promise<void> {
  startBrandJobProcessor();

  await fastify.register(brandIntelligenceRoutes);
  await fastify.register(instagramDnaRoutes);
  await fastify.register(brandRoutes);

  fastify.get('/health', async () => ({
    status: 'ok',
    timestamp: new Date().toISOString(),
  }));

  await fastify.listen({ port: PORT, host: HOST });
}

void start().catch((error) => {
  fastify.log.error(error);
  stopBrandJobProcessor();
  process.exit(1);
});

process.on('SIGINT', () => {
  stopBrandJobProcessor();
});

process.on('SIGTERM', () => {
  stopBrandJobProcessor();
});
