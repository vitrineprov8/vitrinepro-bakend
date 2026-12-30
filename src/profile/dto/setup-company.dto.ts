import { Transform } from 'class-transformer';
import { IsNotEmpty, IsOptional, IsString, MaxLength } from 'class-validator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Dados da empresa pedidos depois do cadastro por Google/LinkedIn. */
export class SetupCompanyDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({
    message: 'O nome da empresa é obrigatório para contas empresariais.',
  })
  @MaxLength(255)
  companyName: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  companyIndustry?: string;
}
