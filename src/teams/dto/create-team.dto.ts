import { IsNotEmpty, IsString, MaxLength } from 'class-validator';

/** POST /me/teams — criação EXPLÍCITA de time (multi-time, ENTERPRISE). */
export class CreateTeamDto {
  @IsString()
  @IsNotEmpty({ message: 'Informe o nome do time.' })
  @MaxLength(255)
  name: string;
}
