import { VagaSegment, VagaType, VagaWorkMode } from '../vagas/vaga.entity';

export const GUPY_SOURCE = 'GUPY';

export interface RegionDefinition {
  key: string;
  label: string;
  /** Sem `city`, vale o estado inteiro. */
  city?: string;
  state: string;
}

export const REGIONS: RegionDefinition[] = [
  { key: 'curitiba', label: 'Curitiba', city: 'Curitiba', state: 'Paraná' },
  {
    key: 'sao-paulo',
    label: 'São Paulo',
    city: 'São Paulo',
    state: 'São Paulo',
  },
  { key: 'minas-gerais', label: 'Minas Gerais', state: 'Minas Gerais' },
  { key: 'ceara', label: 'Ceará', state: 'Ceará' },
  { key: 'para', label: 'Pará', state: 'Pará' },
  {
    key: 'rio-de-janeiro',
    label: 'Rio de Janeiro',
    city: 'Rio de Janeiro',
    state: 'Rio de Janeiro',
  },
];

/** Termos variados para a lista não ficar com um segmento só. */
export const SEARCH_TERMS = [
  'vendedor',
  'administrativo',
  'logística',
  'atendente',
  'financeiro',
  'enfermeiro',
  'desenvolvedor',
  'marketing',
  'auxiliar',
];

export interface ExternalJob {
  externalId: string;
  title: string;
  companyName: string;
  city: string;
  state: string;
  segment: VagaSegment;
  type: VagaType | null;
  workMode: VagaWorkMode | null;
  url: string;
  publishedAt: Date;
  deadline: Date | null;
}

const normalize = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();

const TYPE_MAP: Record<string, VagaType> = {
  vacancy_type_effective: VagaType.CLT,
  vacancy_type_temporary: VagaType.CLT,
  vacancy_type_apprentice: VagaType.CLT,
  vacancy_legal_entity: VagaType.PJ,
  vacancy_type_freelancer: VagaType.FREELA,
  vacancy_type_internship: VagaType.ESTAGIO,
};

const WORK_MODE_MAP: Record<string, VagaWorkMode> = {
  'on-site': VagaWorkMode.ONSITE,
  hybrid: VagaWorkMode.HYBRID,
  remote: VagaWorkMode.REMOTE,
};

/** A ordem importa: a primeira regra que casar com o título vence. */
const SEGMENT_RULES: [RegExp, VagaSegment][] = [
  [
    /enferm|farmac|medic|saude|fisioterap|nutricion|odonto|hospital/,
    VagaSegment.SAUDE,
  ],
  [
    /desenvolvedor|software|\bti\b|dados|devops|programador|sistemas|suporte tecnico|infraestrutura de t/,
    VagaSegment.TECNOLOGIA,
  ],
  [/advogad|juridic/, VagaSegment.JURIDICO],
  [/recursos humanos|\brh\b|departamento pessoal|recrutamento/, VagaSegment.RH],
  [/professor|pedagog|educa|instrutor/, VagaSegment.EDUCACAO],
  [/marketing|social media|design|publicidade/, VagaSegment.MARKETING],
  [
    /financeir|contab|fiscal|tesour|credito|cobranca/,
    VagaSegment.FINANCAS_CONTABILIDADE,
  ],
  [
    /logistic|estoque|motorista|almoxarif|expedicao|armazem|deposito|entregador/,
    VagaSegment.LOGISTICA_TRANSPORTE,
  ],
  [
    /vend|comercia|loja|caixa|consultor de neg|balconista|promotor/,
    VagaSegment.COMERCIO_VENDAS,
  ],
  [/administra|escritorio|recepcion|secretari/, VagaSegment.ADMINISTRATIVO],
];

export function classifySegment(title: string): VagaSegment {
  const t = normalize(title);
  return SEGMENT_RULES.find(([re]) => re.test(t))?.[1] ?? VagaSegment.OUTROS;
}

/** O link vira um botão no nosso site: só aceitamos https em gupy.io. */
export function safeGupyUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  try {
    const url = new URL(raw);
    const isGupy = url.hostname.endsWith('.gupy.io');
    if (url.protocol !== 'https:' || !isGupy || url.username || url.password) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function parseDate(raw: unknown): Date | null {
  if (typeof raw !== 'string') return null;
  const d = new Date(raw);
  return Number.isNaN(d.getTime()) ? null : d;
}

const text = (raw: unknown, max: number) =>
  typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, max) : '';

/** Converte um item da Gupy, ou devolve null se faltar algo ou for de outro lugar. */
export function toExternalJob(
  raw: Record<string, unknown>,
  region: RegionDefinition,
  now = new Date(),
): ExternalJob | null {
  const id = raw.id;
  if (typeof id !== 'number' && typeof id !== 'string') return null;
  const title = text(raw.name, 255);
  const companyName = text(raw.careerPageName, 255);
  const city = text(raw.city, 120);
  const state = text(raw.state, 60);
  const url = safeGupyUrl(raw.jobUrl);
  const publishedAt = parseDate(raw.publishedDate);
  const deadline = parseDate(raw.applicationDeadline);
  if (!title || !companyName || !city || !url || !publishedAt) return null;
  if (normalize(state) !== normalize(region.state)) return null;
  if (region.city && normalize(city) !== normalize(region.city)) return null;
  if (deadline && deadline <= now) return null;

  return {
    externalId: String(id).slice(0, 64),
    title,
    companyName,
    city,
    state,
    segment: classifySegment(title),
    type: TYPE_MAP[String(raw.type)] ?? null,
    workMode: WORK_MODE_MAP[String(raw.workplaceType)] ?? null,
    url,
    publishedAt,
    deadline,
  };
}

/** Lê os dados que a página pública de busca da Gupy traz embutidos. */
export function parseSearchPage(html: string): Record<string, unknown>[] {
  const match = html.match(
    /<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/,
  );
  if (!match) throw new Error('Página da Gupy sem os dados esperados');
  const json = JSON.parse(match[1]) as {
    props?: { pageProps?: { initialJobList?: { data?: unknown } } };
  };
  const data = json.props?.pageProps?.initialJobList?.data;
  if (!Array.isArray(data)) {
    throw new Error('Página da Gupy mudou de formato');
  }
  return data as Record<string, unknown>[];
}

export async function fetchGupyPage(
  region: RegionDefinition,
  term: string,
  page: number,
): Promise<ExternalJob[]> {
  const place = region.city
    ? `city=${encodeURIComponent(region.city)}`
    : `state=${encodeURIComponent(region.state)}`;
  const res = await fetch(
    `https://portal.gupy.io/job-search/term=${encodeURIComponent(term)}&${place}&page=${page}`,
    { signal: AbortSignal.timeout(15_000) },
  );
  if (!res.ok) throw new Error(`Gupy respondeu ${res.status}`);
  return parseSearchPage(await res.text())
    .map((raw) => toExternalJob(raw, region))
    .filter((job): job is ExternalJob => job !== null);
}

/**
 * Intercala os termos (1º de cada, 2º de cada...) para variar os segmentos e
 * descarta anúncios repetidos: mesmo id, ou mesmo cargo na mesma empresa e cidade.
 * `maxPerCompany` evita que uma rede com muitos anúncios domine a lista.
 */
export function pickBalanced(
  lists: ExternalJob[][],
  max: number,
  excludedIds: ReadonlySet<string> = new Set(),
  maxPerCompany = Infinity,
): ExternalJob[] {
  const picked: ExternalJob[] = [];
  const ids = new Set(excludedIds);
  const ads = new Set<string>();
  const perCompany = new Map<string, number>();
  const longest = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < longest; i++) {
    for (const list of lists) {
      if (picked.length >= max) return picked;
      const job = list[i];
      if (!job) continue;
      const ad = normalize(`${job.title}|${job.companyName}|${job.city}`);
      if (ids.has(job.externalId) || ads.has(ad)) continue;
      const company = normalize(job.companyName);
      const used = perCompany.get(company) ?? 0;
      if (used >= maxPerCompany) continue;
      perCompany.set(company, used + 1);
      ids.add(job.externalId);
      ads.add(ad);
      picked.push(job);
    }
  }
  return picked;
}
