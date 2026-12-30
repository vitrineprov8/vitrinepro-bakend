import { Transform } from 'class-transformer';

/**
 * Em valores opcionais (salário, fee), 0 significa "não informado". Grava null
 * para a vaga aparecer como "a combinar" em vez de "R$ 0".
 */
export const ZeroToNull = () =>
  Transform(({ value }: { value: unknown }) => (value === 0 ? null : value));
