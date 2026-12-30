import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AdminExternalVagasController } from './admin-external-vagas.controller';
import { ExternalVagaRegion } from './external-vaga-region.entity';
import { ExternalVaga } from './external-vaga.entity';
import { ExternalVagasService } from './external-vagas.service';

@Module({
  imports: [TypeOrmModule.forFeature([ExternalVaga, ExternalVagaRegion])],
  providers: [ExternalVagasService],
  controllers: [AdminExternalVagasController],
  exports: [ExternalVagasService],
})
export class ExternalVagasModule {}
