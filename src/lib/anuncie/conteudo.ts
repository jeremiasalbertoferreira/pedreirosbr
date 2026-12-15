/**
 * Conteúdo da página "Anuncie / Seja parceiro" (fase 18). FONTE ÚNICA, pensada para a futura fase do
 * marketplace de anúncios reutilizar (autoatendimento em /anuncie/...). Texto curto e honesto, voltado a
 * lojas de material de construção, marcas e distribuidores. Nada é vendido aqui nesta fase: só apresenta os
 * formatos em preparação e o canal de contato. NÃO coleta dado pessoal.
 *
 * Regra: não usar número que fica velho. Se um dia um número for necessário, leia-o de uma fonte do próprio
 * site no build e diga a data — ver AnuncieConteudo (hoje não usamos nenhum número).
 */

export type AnuncieItem = { titulo: string; texto: string };

export type AnuncieConteudo = {
  titulo: string;
  descricao: string;
  h1: string;
  intro: string;
  /** quem usa o site, em termos qualitativos (sem números que envelhecem) */
  publico: string;
  /** formatos de anúncio em preparação */
  formatos: AnuncieItem[];
  /** regras que protegem quem usa o site */
  protecoes: string[];
  /** nota do autoatendimento futuro */
  emBreve: string;
  cta: { texto: string; rotulo: string; email: string };
};

export const ANUNCIE: AnuncieConteudo = {
  titulo: "Anuncie no PedreirosBR — para lojas, marcas e distribuidores",
  descricao: "Apresente sua loja de material de construção ou sua marca a quem está calculando material e pedindo orçamento de obra no Brasil. Anúncio sempre identificado, sem dado pessoal de cliente.",
  h1: "Anuncie no PedreirosBR",
  intro: "O PedreirosBR ajuda pessoas a calcular material e a pedir orçamento de obra. Se você tem uma loja de material de construção, uma marca ou é distribuidor, pode aparecer para esse público — sempre de forma identificada e sem nunca receber dado pessoal de cliente.",
  publico: "Quem usa o site está calculando quantidade de material e preço de obra e pedindo orçamento a profissionais, em cidades de todo o Brasil. É gente no momento da decisão de compra de material de construção.",
  formatos: [
    { titulo: "Patrocínio identificado nos kits e listas", texto: "Presença da sua loja ou marca, marcada como “Patrocinado”, nos kits de materiais e nas listas de materiais da cidade ou do serviço. Nunca se confunde com o conteúdo." },
    { titulo: "Loja parceira para cotação de materiais", texto: "Sua loja como opção para cotar a lista de materiais que a pessoa acabou de calcular." },
    { titulo: "Marca nos kits", texto: "Sua marca de cimento, tinta, telha ou ferramenta apresentada no kit do serviço correspondente." },
  ],
  protecoes: [
    "Todo anúncio é identificado como tal (“Patrocinado” ou “Publicidade”). Nunca disfarçamos anúncio de recomendação.",
    "Anúncio nunca muda a ordem nem o preço dos pedidos enviados aos profissionais, nem o resultado das calculadoras.",
    "O anunciante nunca recebe dado pessoal de cliente. Telefone e pedido de cliente seguem as regras de privacidade do site.",
  ],
  emBreve: "Em breve: autoatendimento — a empresa vai poder contratar e administrar o próprio espaço sozinha.",
  cta: {
    texto: "Quer conversar sobre formatos e disponibilidade? Fale com a gente.",
    rotulo: "Fale com a gente",
    email: "contato@jeafex.com.br",
  },
};
