/**
 * Medição de origem do tráfego e de cliques, SEM cookie e SEM identificador do visitante.
 * `calculo` = uma calculadora foi usada (só o slug e a página, sem as medidas digitadas).
 * Guardamos só: tipo do evento, página (sem query), origem/meio/campanha (utm_*), domínio de quem
 * indicou (referrer), parceiro e item do link de afiliado. Não guardamos IP, user agent, telefone,
 * nem nada que ligue um evento ao outro. Só chega aqui depois do aceite do visitante (ver docs/MONETIZACAO.md).
 */
import { getOficioAtivo } from "../../oficios";
import { QUANTIDADES } from "../quantidades";

export const TIPOS_TRAFEGO = ["visita", "clique_afiliado", "anuncio_exibido", "calculo"] as const;
export type TipoTrafego = (typeof TIPOS_TRAFEGO)[number];
export const PARCEIROS = ["mercadolivre", "amazon"] as const;

export type EventoTrafego = {
  tipo: TipoTrafego;
  pagina: string;
  origem: string | null;
  meio: string | null;
  campanha: string | null;
  referrerHost: string | null;
  parceiro: string | null;
  item: string | null;
  calculadora: string | null;
};

const DONOS = new Set(["pedreirosbr.com.br", "www.pedreirosbr.com.br"]);

/** Etiqueta curta (utm_source etc.): minúsculas, letras, números e . _ - espaço. */
function etiqueta(v: unknown, max = 60): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  return /^[a-z0-9._\- ]+$/.test(s) && s.length <= max ? s : null;
}

function paginaLimpa(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.split(/[?#]/)[0];
  if (!/^\/[a-z0-9\-_/.]*$/i.test(s) || s.length > 120) return null;
  // A página /lista/[codigo] carrega um token secreto no caminho: nunca o guardamos na medição.
  // Colapsamos qualquer /lista/<token> em "/lista", mesmo que o navegador tenha enviado o caminho real.
  return /^\/lista\/.+/.test(s) ? "/lista" : s;
}

function hostLimpo(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().toLowerCase();
  if (!/^[a-z0-9.-]{3,100}$/.test(s) || !s.includes(".")) return null;
  return DONOS.has(s) ? null : s;
}

/** Valida e normaliza o corpo recebido. Qualquer campo fora do formato vira null; tipo ou página inválidos recusam o evento. */
export function sanitizarEventoTrafego(corpo: unknown): EventoTrafego | null {
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return null;
  const b = corpo as Record<string, unknown>;
  const tipo = (TIPOS_TRAFEGO as readonly string[]).includes(b.tipo as string) ? (b.tipo as TipoTrafego) : null;
  const pagina = paginaLimpa(b.pagina);
  if (!tipo || !pagina) return null;
  const slugsConhecidos = new Set([...getOficioAtivo().servicos, ...QUANTIDADES].map((s) => s.slug));
  const parceiro = (PARCEIROS as readonly string[]).includes(b.parceiro as string) ? (b.parceiro as string) : null;
  return {
    tipo,
    pagina,
    origem: etiqueta(b.origem),
    meio: etiqueta(b.meio),
    campanha: etiqueta(b.campanha),
    referrerHost: hostLimpo(b.referrerHost),
    parceiro: tipo === "clique_afiliado" ? parceiro : null,
    item: tipo === "clique_afiliado" ? etiqueta(b.item, 80) : null,
    calculadora: typeof b.calculadora === "string" && slugsConhecidos.has(b.calculadora) ? b.calculadora : null,
  };
}
