import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../auth/roles.decorator';
import { RolesGuard } from '../auth/roles.guard';
import { UserRole } from '../users/user.entity';
import {
  ListExternalVagasDto,
  UpdateExternalVagaDto,
  UpdateRegionDto,
} from './dto/external-vagas.dto';
import { ExternalVagasService } from './external-vagas.service';

type AdminRequest = { user: { id: string } };

@Controller('admin/external-vagas')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
export class AdminExternalVagasController {
  constructor(private readonly service: ExternalVagasService) {}

  @Get()
  list(@Query() query: ListExternalVagasDto) {
    return this.service.listAdmin(query);
  }

  @Get('regions')
  regions() {
    return this.service.listRegions();
  }

  @Post('disable-all')
  disableAll(@Request() req: AdminRequest) {
    return this.service.disableAll(req.user.id);
  }

  @Patch('regions/:key')
  updateRegion(
    @Param('key') key: string,
    @Body() dto: UpdateRegionDto,
    @Request() req: AdminRequest,
  ) {
    return this.service.updateRegion(key, dto, req.user.id);
  }

  @Post('regions/:key/sync')
  sync(@Param('key') key: string) {
    return this.service.syncRegion(key);
  }

  @Patch(':id')
  setHidden(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExternalVagaDto,
    @Request() req: AdminRequest,
  ) {
    return this.service.setHidden(id, dto.hidden, req.user.id);
  }
}
