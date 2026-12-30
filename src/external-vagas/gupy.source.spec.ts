import { VagaSegment, VagaType, VagaWorkMode } from '../vagas/vaga.entity';
import {
  classifySegment,
  ExternalJob,
  parseSearchPage,
  pickBalanced,
  REGIONS,
  safeGupyUrl,
  toExternalJob,
} from './gupy.source';

const curitiba = REGIONS.find((r) => r.key === 'curitiba')!;
const para = REGIONS.find((r) => r.key === 'para')!;
const now = new Date('2026-12-30T12:00:00Z');
const raw = {
  id: 1,
  name: 'Vendedor  Interno',
  careerPageName: 'Loja X',
  city: 'Curitiba',
  state: 'Paraná',
  type: 'vacancy_type_effective',
  workplaceType: 'on-site',
  jobUrl: 'https://lojax.gupy.io/job/abc?jobBoardSource=gupy_portal',
  publishedDate: '2026-12-21T19:29:53.475Z',
  applicationDeadline: '2027-02-21T00:00:00.000Z',
};
const job = (id: string, over: Partial<ExternalJob> = {}) =>
  ({
    externalId: id,
    title: `Cargo ${id}`,
    companyName: 'X',
    city: 'C',
    ...over,
  }) as ExternalJob;

describe('gupy.source', () => {
  it('converte uma vaga válida', () => {
    expect(toExternalJob(raw, curitiba, now)).toMatchObject({
      externalId: '1',
      title: 'Vendedor Interno',
      type: VagaType.CLT,
      workMode: VagaWorkMode.ONSITE,
      segment: VagaSegment.COMERCIO_VENDAS,
    });
  });

  it('descarta vaga de outro lugar, vencida ou incompleta', () => {
    expect(toExternalJob(raw, para, now)).toBeNull();
    expect(
      toExternalJob({ ...raw, city: 'Londrina' }, curitiba, now),
    ).toBeNull();
    expect(
      toExternalJob(
        { ...raw, applicationDeadline: '2026-12-01T00:00:00Z' },
        curitiba,
        now,
      ),
    ).toBeNull();
    expect(toExternalJob({ ...raw, name: '' }, curitiba, now)).toBeNull();
  });

  it.each([
    'javascript:alert(1)',
    'http://lojax.gupy.io/job/1',
    'https://gupy.io.evil.com/job/1',
    'https://evilgupy.io/job/1',
    'https://user:pw@lojax.gupy.io/job/1',
    null,
  ])('recusa o link %s', (url) => {
    expect(safeGupyUrl(url)).toBeNull();
    expect(toExternalJob({ ...raw, jobUrl: url }, curitiba, now)).toBeNull();
  });

  it('classifica pelo título', () => {
    expect(classifySegment('Auxiliar de Logística')).toBe(
      VagaSegment.LOGISTICA_TRANSPORTE,
    );
    expect(classifySegment('Enfermeiro UTI')).toBe(VagaSegment.SAUDE);
    expect(classifySegment('Astronauta')).toBe(VagaSegment.OUTROS);
  });

  it('avisa quando a página muda de formato', () => {
    expect(() => parseSearchPage('<html></html>')).toThrow();
    expect(() =>
      parseSearchPage(
        '<script id="__NEXT_DATA__" type="application/json">{}</script>',
      ),
    ).toThrow();
  });

  it('intercala os termos, respeita o máximo e pula repetidas e ocultas', () => {
    const a = [job('1'), job('2'), job('3')];
    const b = [job('1'), job('4'), job('5', { title: 'Cargo 2' })];
    expect(pickBalanced([a, b], 10).map((j) => j.externalId)).toEqual([
      '1',
      '2',
      '4',
      '3',
    ]);
    expect(pickBalanced([a, b], 2)).toHaveLength(2);
    expect(pickBalanced([a, b], 10, new Set(), 2)).toHaveLength(2);
    expect(
      pickBalanced([a, b], 10, new Set(['2'])).map((j) => j.externalId),
    ).not.toContain('2');
  });
});
