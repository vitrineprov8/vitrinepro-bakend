import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import helmet from 'helmet';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );

  // `FRONTEND_URL` entra na lista porque já é a variável que define de onde o
  // front fala com esta API (é ela que monta os links dos e-mails). Antes a
  // lista era só fixa, então subir o front em qualquer outra porta — um
  // segundo ambiente local, um preview de build — dava erro de CORS mesmo com
  // FRONTEND_URL apontando para lá. Duplicatas são removidas.
  const allowedOrigins = [
    ...new Set(
      [
        'http://localhost:3000',
        'http://localhost:4321',
        'https://www.fechavaga.com.br',
        'https://fechavaga.com.br',
        // Domínio antigo: manter enquanto o redirecionamento existir.
        'https://www.v8pro.com.br',
        'https://v8pro.com.br',
        process.env.FRONTEND_URL?.replace(/\/$/, ''),
      ].filter((o): o is string => !!o),
    ),
  ];
  app.useGlobalPipes(
    new ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: false }),
  );

  app.enableCors({
    origin: allowedOrigins,
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  await app.listen(process.env.PORT ?? 3000);
}
bootstrap();
